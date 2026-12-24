"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { seal, parsePublic, MAX_RECORD } = require("./crypto");
const { ArchiverError, classifyError } = require("./errors");
const ROTATION_BYTES = 50 * 1024 * 1024;
const ARCHIVE_NAMES = { history: "archive", bookmarks: "bookmarks", sessions: "sessions", clips: "clips" };

function paths(directory) {
  return {
    publicKeys: path.join(directory, "public-keys.json"),
    privateKeys: path.join(directory, "private-keys.json"),
    archive: path.join(directory, "archive.jsonl"),
    lock: path.join(directory, "archive.lock"),
    bookmarks: path.join(directory, "bookmarks.jsonl"),
    bookmarksLock: path.join(directory, "bookmarks.lock"),
    sessions: path.join(directory, "sessions.jsonl"),
    sessionsLock: path.join(directory, "sessions.lock"),
    clips: path.join(directory, "clips.jsonl"),
    clipsLock: path.join(directory, "clips.lock")
  };
}

function archiveId(stat) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function listArchives(directory, kind = "history", strict = true) {
  const name = ARCHIVE_NAMES[kind];
  if (!name) throw new Error("Invalid archive kind");
  let entries;
  try {
    entries = fs.readdirSync(directory);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return [];
  }
  const pattern = new RegExp(`^${name}(?:\\.(\\d{6}))?\\.jsonl$`);
  const files = entries.flatMap((entry) => {
    const match = pattern.exec(entry);
    if (!match) return [];
    const index = match[1] === undefined ? 0 : Number(match[1]);
    if (match[1] !== undefined && index === 0) throw new ArchiverError("archiveSegmentMissing");
    const archivePath = path.join(directory, entry);
    const stat = fs.statSync(archivePath, { bigint: true });
    if (!stat.isFile()) throw new ArchiverError("archivePathInvalid");
    return [{ archivePath, index, archiveId: archiveId(stat) }];
  }).sort((a, b) => a.index - b.index);
  if (strict && files.some((file, index) => file.index !== index)) throw new ArchiverError("archiveSegmentMissing");
  return files;
}

function archiveStatus(directory, kind = "history") {
  const files = listArchives(directory, kind, false);
  const latest = files.at(-1);
  return {
    archivePath: latest?.archivePath ?? path.join(directory, `${ARCHIVE_NAMES[kind]}.jsonl`),
    archiveExists: files.length !== 0,
    archiveId: latest?.archiveId ?? null,
    archiveIds: files.map((file) => file.archiveId),
    archiveGap: files.some((file, index) => file.index !== index)
  };
}

function checkArchiveTail(fd) {
  const size = fs.fstatSync(fd).size;
  if (size > 0) {
    const lastByte = Buffer.alloc(1);
    if (fs.readSync(fd, lastByte, 0, 1, size - 1) !== 1 || lastByte[0] !== 10) {
      throw new ArchiverError("archiveIncomplete");
    }
  }
  return size;
}

function readPublicKeys(directory) {
  let contents;
  try {
    contents = fs.readFileSync(paths(directory).publicKeys, "utf8");
  } catch (error) {
    throw classifyError(error, error.code === "ENOENT" ? "publicKeysMissing" : "archiveFailed");
  }
  try {
    const publicKeys = JSON.parse(contents);
    parsePublic(publicKeys);
    return publicKeys;
  } catch (error) {
    throw new ArchiverError("publicKeysInvalid", error);
  }
}

function validateVisit(message) {
  const visit = message?.visit;
  if ((message?.type !== "visit" && message?.type !== "visit-private-timestamps") ||
      !visit || typeof visit.url !== "string" ||
      typeof visit.timestamp !== "string" || !Number.isFinite(Date.parse(visit.timestamp)) ||
      typeof visit.transitionType !== "string" || visit.transitionType.length > 100 ||
      Buffer.byteLength(visit.url, "utf8") > 256 * 1024) {
    throw new ArchiverError("visitInvalid");
  }
  try {
    new URL(visit.url);
  } catch {
    throw new ArchiverError("visitInvalid");
  }
  return { timestamp: visit.timestamp, url: visit.url, transitionType: visit.transitionType };
}

async function appendVisit(directory, message) {
  const visit = validateVisit(message);
  return appendRecord(directory, visit, message.type === "visit-private-timestamps", "history");
}

function validateBookmark(message) {
  const bookmark = message?.bookmark;
  if ((message?.type !== "bookmark" && message?.type !== "bookmark-private-timestamps") ||
      !bookmark || typeof bookmark.timestamp !== "string" || !Number.isFinite(Date.parse(bookmark.timestamp)) ||
      typeof bookmark.url !== "string" || Buffer.byteLength(bookmark.url, "utf8") > 256 * 1024 ||
      typeof bookmark.title !== "string" || Buffer.byteLength(bookmark.title, "utf8") > 4096) {
    throw new ArchiverError("bookmarkInvalid");
  }
  let url;
  try {
    url = new URL(bookmark.url);
  } catch {
    throw new ArchiverError("bookmarkInvalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ArchiverError("bookmarkInvalid");
  return { kind: "bookmark", timestamp: bookmark.timestamp, url: bookmark.url, title: bookmark.title };
}

async function appendBookmark(directory, message) {
  const bookmark = validateBookmark(message);
  return appendRecord(directory, bookmark, message.type === "bookmark-private-timestamps", "bookmarks");
}

function validUrl(url) {
  if (typeof url !== "string" || Buffer.byteLength(url, "utf8") > 256 * 1024) return false;
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function validateCapture(message, kind) {
  const payload = message?.[kind];
  const code = kind === "session" ? "sessionInvalid" : "clipInvalid";
  if (![kind, `${kind}-private-timestamps`].includes(message?.type) ||
      !payload || typeof payload.timestamp !== "string" || !Number.isFinite(Date.parse(payload.timestamp))) {
    throw new ArchiverError(code);
  }
  if (kind === "session") {
    if (!Array.isArray(payload.tabs) || payload.tabs.length === 0 || payload.tabs.length > 200 ||
        payload.tabs.some((tab) => !tab || !validUrl(tab.url) ||
          typeof tab.title !== "string" || Buffer.byteLength(tab.title, "utf8") > 4096 ||
          !Number.isSafeInteger(tab.index) || tab.index < 0 || typeof tab.pinned !== "boolean") ||
        payload.tabs.some((tab, index) => index > 0 && tab.index <= payload.tabs[index - 1].index)) {
      throw new ArchiverError(code);
    }
    return boundedCapture({ kind, timestamp: payload.timestamp, tabs: payload.tabs.map(({ url, title, index, pinned }) => ({ url, title, index, pinned })) }, code);
  }
  if (!validUrl(payload.url) || !validUrl(payload.pageUrl) || typeof payload.title !== "string" ||
      Buffer.byteLength(payload.title, "utf8") > 4096 || typeof payload.text !== "string" ||
      !payload.text.trim() || Buffer.byteLength(payload.text, "utf8") > 256 * 1024) {
    throw new ArchiverError(code);
  }
  return boundedCapture({ kind, timestamp: payload.timestamp, url: payload.url, pageUrl: payload.pageUrl, title: payload.title, text: payload.text }, code);
}

function boundedCapture(payload, code) {
  if (Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_RECORD / 2 - 128) throw new ArchiverError(code);
  return payload;
}

async function appendCapture(directory, message, kind) {
  if (!["session", "clip"].includes(kind)) throw new Error("Invalid capture kind");
  const payload = validateCapture(message, kind);
  return appendRecord(directory, payload, message.type.endsWith("-private-timestamps"), `${kind}s`);
}

async function appendRecord(directory, payload, encryptTimestamps, kind) {
  const name = ARCHIVE_NAMES[kind];
  const lockPath = path.join(directory, `${name}.lock`);
  const publicKeys = readPublicKeys(directory);
  const line = Buffer.from(JSON.stringify(seal(payload, publicKeys, encryptTimestamps)) + "\n", "utf8");
  if (line.length > MAX_RECORD) throw new Error("Archive record is too large");

  let lock;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      lock = fs.openSync(lockPath, "wx", 0o600);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await delay(25);
    }
  }
  if (lock === undefined) throw new ArchiverError("archiveLockBusy");
  try {
    let fd;
    let archiveCreated = false;
    const latest = listArchives(directory, kind).at(-1);
    let archivePath = latest?.archivePath ?? path.join(directory, `${name}.jsonl`);
    try {
      try {
        fd = fs.openSync(archivePath, "ax+", 0o600);
        archiveCreated = true;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        fd = fs.openSync(archivePath, "a+", 0o600);
      }
      const size = checkArchiveTail(fd);
      if (size > 0 && size + line.length > ROTATION_BYTES) {
        fs.closeSync(fd);
        fd = undefined;
        const next = (latest?.index ?? 0) + 1;
        if (next > 999999) throw new ArchiverError("archiveRotationLimit");
        archivePath = path.join(directory, `${name}.${String(next).padStart(6, "0")}.jsonl`);
        fd = fs.openSync(archivePath, "ax+", 0o600);
        archiveCreated = true;
      }
      if (fs.writeSync(fd, line) !== line.length) throw new Error("Incomplete archive write");
      fs.fsyncSync(fd);
      return { archivePath, archiveId: archiveId(fs.fstatSync(fd, { bigint: true })), archiveCreated };
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
  }
}

module.exports = { appendVisit, appendBookmark, appendCapture, archiveStatus, listArchives, checkArchiveTail, readPublicKeys, paths, validateVisit, validateCapture, ROTATION_BYTES };
