#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { Writable } = require("node:stream");
const { spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { generateKeys, unlockPrivate, open, MAX_RECORD, MAX_IMAGE_RECORD } = require("./crypto");
const { appendVisit, appendBookmark, appendCapture, appendImage, archiveStatus, listArchives, checkArchiveTail, paths } = require("./archive");
const { healthCheck } = require("./health");
const { classifyError } = require("./errors");

const HOST = "com.edge_history_pq_archiver";

function directory() {
  if (!process.env.LOCALAPPDATA) throw new Error("LOCALAPPDATA is not set");
  return path.join(process.env.LOCALAPPDATA, "EdgeHistoryPQArchive");
}

function secretPrompt(prompt) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error("A terminal is required for passphrase entry");
  return new Promise((resolve, reject) => {
    const muted = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
    const rl = readline.createInterface({ input: process.stdin, output: muted, terminal: true });
    let completed = false;
    process.stderr.write(prompt);
    rl.once("SIGINT", () => {
      rl.close();
      reject(new Error("Passphrase entry cancelled"));
    });
    rl.question("", (answer) => {
      completed = true;
      rl.close();
      process.stderr.write("\n");
      resolve(Buffer.from(answer, "utf8"));
    });
    rl.once("close", () => {
      if (!completed) reject(new Error("Passphrase entry cancelled"));
    });
  });
}

async function initialize(dir) {
  const files = paths(dir);
  if (fs.existsSync(files.publicKeys) || fs.existsSync(files.privateKeys)) {
    throw new Error("Key files already exist; initialization will not overwrite them");
  }
  const passphrase = await secretPrompt("New passphrase (at least 12 UTF-8 bytes): ");
  let confirmation;
  try {
    if (passphrase.length < 12) throw new Error("Passphrase must be at least 12 UTF-8 bytes");
    confirmation = await secretPrompt("Confirm passphrase: ");
    if (!passphrase.equals(confirmation)) throw new Error("Passphrases do not match");
    const keys = generateKeys(passphrase);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(files.privateKeys, JSON.stringify(keys.privateKeys) + "\n", { flag: "wx", mode: 0o600 });
    fs.writeFileSync(files.publicKeys, JSON.stringify(keys.publicKeys) + "\n", { flag: "wx", mode: 0o600 });
    process.stderr.write(`Created keys in ${dir}. Back up both key files securely.\n`);
  } finally {
    passphrase.fill(0);
    if (confirmation) confirmation.fill(0);
  }
}

function install(dir, extensionId) {
  if (process.platform !== "win32") throw new Error("Native host installation is supported on Windows only");
  if (!/^[a-p]{32}$/.test(extensionId || "")) throw new Error("Expected a 32-character Edge extension ID");
  if (!fs.existsSync(paths(dir).publicKeys)) throw new Error("Initialize keys before installing the native host");
  const executable = process.execPath;
  const script = __filename;
  if ([executable, script].some((value) => /[%"\r\n]/.test(value))) {
    throw new Error("Node and script paths must not contain percent signs, quotes, or newlines");
  }
  fs.mkdirSync(dir, { recursive: true });
  const launcher = path.join(dir, "host.cmd");
  const manifestPath = path.join(dir, "host.json");
  fs.writeFileSync(launcher, `@echo off\r\n"${executable}" "${script}" native\r\n`, "utf8");
  fs.writeFileSync(manifestPath, JSON.stringify({
    name: HOST,
    description: "Edge History PQ Archiver",
    path: launcher,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`]
  }, null, 2) + "\n", "utf8");
  const registryKey = `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST}`;
  const result = spawnSync("reg.exe", ["add", registryKey, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Native host registration failed: ${result.stderr.trim()}`);
  process.stderr.write(`Registered ${HOST} for ${extensionId}.\n`);
}

function sendResponse(response) {
  const body = Buffer.from(JSON.stringify(response), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.end(Buffer.concat([header, body]));
}

function nativeHost(dir) {
  let input = Buffer.alloc(0);
  let handled = false;
  process.stdin.on("data", async (chunk) => {
    if (handled) return;
    if (input.length + chunk.length > MAX_IMAGE_RECORD + 4) {
      handled = true;
      process.stdin.destroy();
      input.fill(0);
      sendResponse({ ok: false, error: "Message is too large" });
      return;
    }
    input = Buffer.concat([input, chunk]);
    if (input.length < 4) return;
    const length = input.readUInt32LE();
    if (length > MAX_IMAGE_RECORD) {
      handled = true;
      process.stdin.destroy();
      input.fill(0);
      sendResponse({ ok: false, error: "Message is too large" });
      return;
    }
    if (input.length < length + 4) return;
    handled = true;
    process.stdin.destroy();
    try {
      let message;
      try {
        message = JSON.parse(input.subarray(4, length + 4).toString("utf8"));
      } catch {
        throw new Error("Invalid native message");
      }
      if (length > MAX_RECORD && !["image", "image-private-timestamps"].includes(message?.type)) {
        throw new Error("Message is too large");
      }
      if (["archive-status", "bookmark-status", "clip-status", "image-status"].includes(message?.type)) {
        const kind = { "archive-status": "history", "bookmark-status": "bookmarks", "clip-status": "clips", "image-status": "images" }[message.type];
        sendResponse({ ok: true, ...archiveStatus(dir, kind) });
      } else if (message?.type === "health-check") {
        sendResponse({ ok: true, ...healthCheck(dir) });
      } else if (message?.type === "bookmark" || message?.type === "bookmark-private-timestamps") {
        const result = await appendBookmark(dir, message);
        sendResponse({ ok: true, bookmarksPath: result.archivePath, ...result });
      } else if (["session", "session-private-timestamps", "clip", "clip-private-timestamps"].includes(message?.type)) {
        const kind = message.type.startsWith("session") ? "session" : "clip";
        sendResponse({ ok: true, ...await appendCapture(dir, message, kind) });
      } else if (message?.type === "image" || message?.type === "image-private-timestamps") {
        sendResponse({ ok: true, ...await appendImage(dir, message) });
      } else {
        const result = await appendVisit(dir, message);
        sendResponse({ ok: true, ...result });
      }
    } catch (error) {
      console.error("Native host:", error);
      const classified = classifyError(error);
      sendResponse({ ok: false, error: classified.message, errorCode: classified.code });
    } finally {
      input.fill(0);
    }
  });
  process.stdin.on("end", () => {
    if (!handled) process.stderr.write("Native host: incomplete message\n");
  });
}

async function readerKeys(dir) {
  const files = paths(dir);
  const publicKeys = JSON.parse(fs.readFileSync(files.publicKeys, "utf8"));
  const encrypted = JSON.parse(fs.readFileSync(files.privateKeys, "utf8"));
  const passphrase = await secretPrompt("Passphrase: ");
  try {
    return unlockPrivate(encrypted, publicKeys, passphrase);
  } finally {
    passphrase.fill(0);
  }
}

async function readArchive(dir, kind = "history") {
  const archives = listArchives(dir, kind);
  if (!archives.length) throw new Error("No archive exists for this record type");
  const keys = await readerKeys(dir);
  for (const { archivePath } of archives) {
    const fd = fs.openSync(archivePath, "r");
    try {
      checkArchiveTail(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  for (const { archivePath } of archives) {
    const lines = readline.createInterface({ input: fs.createReadStream(archivePath, { encoding: "utf8" }), crlfDelay: Infinity });
    let lineNumber = 0;
    for await (const line of lines) {
      lineNumber++;
      let visit;
      try {
        const maxRecord = kind === "images" ? MAX_IMAGE_RECORD : MAX_RECORD;
        if (!line || Buffer.byteLength(line, "utf8") > maxRecord) throw new Error("Invalid record size");
        visit = open(JSON.parse(line), keys, maxRecord);
        const expected = { bookmarks: "bookmark", sessions: "session", clips: "clip", images: "image" }[kind];
        if (expected ? visit?.kind !== expected : visit?.kind !== undefined) throw new Error("Invalid record type");
      } catch {
        throw new Error(`Cannot authenticate or parse ${path.basename(archivePath)} record ${lineNumber}`);
      }
      if (!process.stdout.write(JSON.stringify(visit) + "\n")) await once(process.stdout, "drain");
    }
  }
}

async function gallery(dir) {
  const { createGallery } = require("./gallery");
  let keys = await readerKeys(dir);
  let viewer;
  try {
    viewer = await createGallery(dir, keys, { onError: (message) => {
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
    } });
  } finally {
    keys = null;
  }
  const stop = () => viewer.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stderr.write(`Open ${viewer.url}\nOne-time gallery code: ${viewer.code}\n` +
    "Keep this terminal private. Lock & exit in the gallery, or press Ctrl+C.\n");
  viewer.code = null;
  try {
    await viewer.closed;
    process.stderr.write("Gallery locked; server stopped.\n");
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await viewer.close();
  }
}

async function main() {
  const dir = directory();
  const command = process.argv[2];
  if (command === "init" && process.argv.length === 3) await initialize(dir);
  else if (command === "install" && process.argv.length === 4) install(dir, process.argv[3]);
  else if (command === "doctor" && process.argv.length === 3) {
    const result = healthCheck(dir);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (result.checks.some((check) => !check.ok)) process.exitCode = 1;
  }
  else if (command === "native") nativeHost(dir);
  else if (command === "read" && process.argv.length === 3) await readArchive(dir);
  else if (command === "read-bookmarks" && process.argv.length === 3) await readArchive(dir, "bookmarks");
  else if (command === "read-sessions" && process.argv.length === 3) await readArchive(dir, "sessions");
  else if (command === "read-clips" && process.argv.length === 3) await readArchive(dir, "clips");
  else if (command === "read-images" && process.argv.length === 3) await readArchive(dir, "images");
  else if (command === "gallery" && process.argv.length === 3) await gallery(dir);
  else throw new Error("Usage: node native\\cli.js <init|install EXTENSION_ID|read|read-bookmarks|read-sessions|read-clips|read-images|gallery|doctor>");
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, nativeHost };
