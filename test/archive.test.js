"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { generateKeys, unlockPrivate, seal, open } = require("../native/crypto");
const { appendVisit, archiveStatus, paths } = require("../native/archive");

const passphrase = Buffer.from("a test passphrase with sufficient length");
const visit = {
  timestamp: "2026-12-24T13:05:24.925Z",
  url: "https://example.test/private?token=sensitive",
  transitionType: "link"
};
let keys;
let privateKeys;

test.before(() => {
  keys = generateKeys(passphrase);
  privateKeys = unlockPrivate(keys.privateKeys, keys.publicKeys, passphrase);
});

function tempDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-history-pq-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function nativeMessage(localAppData, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, "..", "native", "cli.js"), "native"], {
      env: { ...process.env, LOCALAPPDATA: localAppData },
      stdio: ["pipe", "pipe", "pipe"]
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`Native host failed: ${Buffer.concat(stderr)}`));
      const output = Buffer.concat(stdout);
      if (output.length < 4 || output.readUInt32LE() !== output.length - 4) return reject(new Error("Invalid native response"));
      resolve(JSON.parse(output.subarray(4).toString("utf8")));
    });
    const body = Buffer.from(JSON.stringify(payload));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    child.stdin.write(header.subarray(0, 2));
    child.stdin.write(Buffer.concat([header.subarray(2), body]));
    // Keep stdin open: Edge waits for the host response before disconnecting.
  });
}

test("seals and opens a visit; rejects wrong passphrases and altered authenticated fields", () => {
  const first = seal(visit, keys.publicKeys);
  const second = seal(visit, keys.publicKeys);
  assert.deepEqual(open(first, privateKeys), visit);
  assert.notEqual(first.saltB64, second.saltB64);
  assert.notEqual(first.ivB64, second.ivB64);
  assert.throws(() => unlockPrivate(keys.privateKeys, keys.publicKeys, Buffer.from("wrong passphrase")));
  assert.throws(() => open({ ...first, timestamp: "2020-01-01T00:00:00.000Z" }, privateKeys));
  const bytes = Buffer.from(first.ciphertextB64, "base64");
  bytes[0] ^= 1;
  assert.throws(() => open({ ...first, ciphertextB64: bytes.toString("base64") }, privateKeys));
});

test("native host accepts framed messages, exits with stdin open, and archives no plaintext", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  const response = await nativeMessage(root, { type: "visit", visit });
  assert.equal(response.ok, true);
  assert.equal(response.archivePath, paths(dir).archive);
  assert.equal(response.archiveCreated, true);
  assert.equal(response.archiveId, archiveStatus(dir).archiveId);
  const archive = fs.readFileSync(paths(dir).archive, "utf8");
  assert.ok(!archive.includes(visit.url));
  assert.deepEqual(open(JSON.parse(archive), privateKeys), visit);
});

test("timestamp-encrypted native requests hide both times and authenticate the null timestamp marker", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  const response = await nativeMessage(root, { type: "visit-private-timestamps", visit });
  assert.equal(response.ok, true);
  const archive = fs.readFileSync(paths(dir).archive, "utf8");
  const record = JSON.parse(archive);
  assert.equal(record.timestamp, null);
  const decrypted = open(record, privateKeys);
  const { archiveTimestamp, ...originalVisit } = decrypted;
  assert.deepEqual(originalVisit, visit);
  assert.ok(Number.isFinite(Date.parse(archiveTimestamp)));
  assert.ok(!archive.includes(visit.timestamp));
  assert.ok(!archive.includes(archiveTimestamp));
  assert.throws(() => open({ ...record, timestamp: archiveTimestamp }, privateKeys));
  assert.throws(() => open({ ...seal(visit, keys.publicKeys), timestamp: null }, privateKeys));
  assert.throws(() => seal(visit, keys.publicKeys, "true"), /Invalid timestamp encryption setting/);
});

test("concurrent hosts serialize records without losing visits", { timeout: 30000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  const visits = Array.from({ length: 8 }, (_, index) => ({ ...visit, url: `https://example.test/${index}` }));
  const results = await Promise.all(visits.map((item) => nativeMessage(root, { type: "visit", visit: item })));
  assert.ok(results.every((result) => result.ok), JSON.stringify(results));
  assert.equal(results.filter((result) => result.archiveCreated).length, 1);
  assert.equal(new Set(results.map((result) => result.archiveId)).size, 1);
  const records = fs.readFileSync(paths(dir).archive, "utf8").trimEnd().split("\n");
  assert.equal(records.length, visits.length);
  assert.deepEqual(records.map((record) => open(JSON.parse(record), privateKeys).url).sort(), visits.map((item) => item.url).sort());
});

test("native status reports absence without creating an archive and distinguishes a recreated file", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  const missing = await nativeMessage(root, { type: "archive-status" });
  assert.deepEqual(missing, { ok: true, archivePath: paths(dir).archive, archiveExists: false, archiveId: null });
  assert.equal(fs.existsSync(dir), false);
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  const first = await nativeMessage(root, { type: "visit", visit });
  const status = await nativeMessage(root, { type: "archive-status" });
  assert.equal(status.archiveExists, true);
  assert.equal(status.archiveId, first.archiveId);
  fs.renameSync(paths(dir).archive, path.join(dir, "old-archive.jsonl"));
  const recreated = await nativeMessage(root, { type: "visit", visit });
  assert.equal(recreated.archiveCreated, true);
  assert.notEqual(recreated.archiveId, first.archiveId);
  fs.unlinkSync(paths(dir).archive);
  fs.mkdirSync(paths(dir).archive);
  const invalid = await nativeMessage(root, { type: "archive-status" });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /not a regular file/);
});

test("reader CLI prompts for a passphrase and reads mixed visible/encrypted timestamp records", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  await appendVisit(dir, { type: "visit", visit });
  await appendVisit(dir, { type: "visit-private-timestamps", visit });
  const script = `
    process.stdin.isTTY = true;
    process.stdin.setRawMode = () => process.stdin;
    process.stderr.isTTY = true;
    const cli = require(process.argv[1]);
    process.argv = [process.execPath, process.argv[1], "read"];
    cli.main().catch((error) => { console.error(error.message); process.exitCode = 1; });
  `;
  const child = spawn(process.execPath, ["-e", script, path.join(__dirname, "..", "native", "cli.js")], {
    env: { ...process.env, LOCALAPPDATA: root },
    stdio: ["pipe", "pipe", "pipe"]
  });
  const output = [];
  const errors = [];
  child.stdout.on("data", (chunk) => output.push(chunk));
  child.stderr.on("data", (chunk) => errors.push(chunk));
  child.stdin.end(Buffer.concat([passphrase, Buffer.from("\r")]));
  const [code] = await require("node:events").once(child, "close");
  assert.equal(code, 0, Buffer.concat(errors).toString());
  const records = Buffer.concat(output).toString().trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.equal(records.length, 2);
  assert.deepEqual(records[0], visit);
  const { archiveTimestamp, ...originalVisit } = records[1];
  assert.deepEqual(originalVisit, visit);
  assert.ok(Number.isFinite(Date.parse(archiveTimestamp)));
  assert.ok(!Buffer.concat(errors).includes(passphrase));
});

test("rejects malformed visits and refuses to append after an incomplete record", async (t) => {
  const dir = tempDirectory(t);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  await assert.rejects(appendVisit(dir, { type: "visit", visit: { ...visit, url: "not a URL" } }));
  fs.writeFileSync(paths(dir).archive, "incomplete");
  await assert.rejects(appendVisit(dir, { type: "visit", visit }), /incomplete last record/);
  assert.equal(fs.readFileSync(paths(dir).archive, "utf8"), "incomplete");
  assert.equal(fs.existsSync(paths(dir).lock), false);
});
