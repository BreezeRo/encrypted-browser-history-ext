"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { seal, parsePublic, MAX_RECORD } = require("./crypto");
const { ArchiverError, classifyError } = require("./errors");

function paths(directory) {
  return {
    publicKeys: path.join(directory, "public-keys.json"),
    privateKeys: path.join(directory, "private-keys.json"),
    archive: path.join(directory, "archive.jsonl"),
    lock: path.join(directory, "archive.lock")
  };
}

function archiveId(stat) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function archiveStatus(directory) {
  const archivePath = paths(directory).archive;
  let stat;
  try {
    stat = fs.statSync(archivePath, { bigint: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { archivePath, archiveExists: false, archiveId: null };
  }
  if (!stat.isFile()) throw new ArchiverError("archivePathInvalid");
  return { archivePath, archiveExists: true, archiveId: archiveId(stat) };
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
  const files = paths(directory);
  const publicKeys = readPublicKeys(directory);
  const line = Buffer.from(JSON.stringify(seal(visit, publicKeys, message.type === "visit-private-timestamps")) + "\n", "utf8");
  if (line.length > MAX_RECORD) throw new Error("Archive record is too large");

  let lock;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      lock = fs.openSync(files.lock, "wx", 0o600);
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
    try {
      fd = fs.openSync(files.archive, "ax+", 0o600);
      archiveCreated = true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      fd = fs.openSync(files.archive, "a+", 0o600);
    }
    try {
      const size = fs.fstatSync(fd).size;
      if (size > 0) {
        const lastByte = Buffer.alloc(1);
        if (fs.readSync(fd, lastByte, 0, 1, size - 1) !== 1 || lastByte[0] !== 10) {
          throw new ArchiverError("archiveIncomplete");
        }
      }
      if (fs.writeSync(fd, line) !== line.length) throw new Error("Incomplete archive write");
      fs.fsyncSync(fd);
      return { archiveId: archiveId(fs.fstatSync(fd, { bigint: true })), archiveCreated };
    } finally {
      fs.closeSync(fd);
    }
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(files.lock);
  }
}

module.exports = { appendVisit, archiveStatus, readPublicKeys, paths, validateVisit };
