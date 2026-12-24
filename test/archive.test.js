"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { generateKeys, unlockPrivate, seal, open } = require("../native/crypto");
const { appendVisit, archiveStatus, paths, ROTATION_BYTES, validateCapture, validateImage, MAX_IMAGE_BYTES } = require("../native/archive");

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

async function readCommand(root, command) {
  const script = `
    process.stdin.isTTY = true;
    process.stdin.setRawMode = () => process.stdin;
    process.stderr.isTTY = true;
    const cli = require(process.argv[1]);
    process.argv = [process.execPath, process.argv[1], ${JSON.stringify(command)}];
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
  return { code, output: Buffer.concat(output), errors: Buffer.concat(errors) };
}

test("seals and opens a visit; rejects wrong passphrases and altered authenticated fields", () => {
  const first = seal(visit, keys.publicKeys);
  const second = seal(visit, keys.publicKeys);
  assert.deepEqual(open(first, privateKeys), visit);
  assert.notEqual(first.saltB64, second.saltB64);
  assert.notEqual(first.ivB64, second.ivB64);
  assert.throws(() => open({ ...first, ciphertextB64: first.ciphertextB64 + "\n" }, privateKeys));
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
  assert.deepEqual(missing, { ok: true, archivePath: paths(dir).archive, archiveExists: false, archiveId: null, archiveIds: [], archiveGap: false });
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
  assert.equal(invalid.errorCode, "archivePathInvalid");
  assert.match(invalid.error, /not a regular file/);
});

test("native health check verifies setup without creating or changing archive records", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  const missing = await nativeMessage(root, { type: "health-check" });
  assert.equal(missing.checks.find((check) => check.id === "publicKeys").errorCode, "publicKeysMissing");
  assert.equal(missing.checks.find((check) => check.id === "archive").errorCode, "archiveDirectoryMissing");
  assert.equal(fs.existsSync(dir), false);
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  const healthy = await nativeMessage(root, { type: "health-check" });
  assert.ok(healthy.checks.every((check) => check.ok));
  assert.equal(fs.existsSync(paths(dir).archive), false);
  await appendVisit(dir, { type: "visit", visit });
  const before = fs.readFileSync(paths(dir).archive);
  await nativeMessage(root, { type: "health-check" });
  assert.deepEqual(fs.readFileSync(paths(dir).archive), before);
  fs.writeFileSync(paths(dir).lock, "");
  const locked = await nativeMessage(root, { type: "health-check" });
  assert.equal(locked.checks.find((check) => check.id === "lock").errorCode, "archiveLockBusy");
  assert.equal(fs.existsSync(paths(dir).lock), true);
});

test("native failures return safe structured codes rather than raw host details", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  const missing = await nativeMessage(root, { type: "visit", visit });
  assert.equal(missing.errorCode, "publicKeysMissing");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, "invalid-key https://secret.test/");
  const invalid = await nativeMessage(root, { type: "visit", visit });
  assert.equal(invalid.errorCode, "publicKeysInvalid");
  assert.ok(!JSON.stringify(invalid).includes("secret.test"));
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).archive, "unfinished");
  const incomplete = await nativeMessage(root, { type: "visit", visit });
  assert.equal(incomplete.errorCode, "archiveIncomplete");
});

test("health checks report crypto and permission failures explicitly", (t) => {
  t.mock.method(console, "error", () => {});
  const crypto = require("node:crypto");
  const { healthCheck } = require("../native/health");
  const dir = tempDirectory(t);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  const original = crypto.generateKeyPairSync;
  t.mock.method(crypto, "generateKeyPairSync", (type, ...args) => {
    if (type === "ml-kem-768") throw new Error("Unsupported algorithm");
    return original(type, ...args);
  });
  const originalAccess = fs.accessSync;
  t.mock.method(fs, "accessSync", (target, ...args) => {
    if (target === dir) throw Object.assign(new Error("Access denied"), { code: "EACCES" });
    return originalAccess(target, ...args);
  });
  const result = healthCheck(dir);
  assert.equal(result.checks.find((check) => check.id === "crypto").errorCode, "cryptoUnavailable");
  assert.equal(result.checks.find((check) => check.id === "archive").errorCode, "archivePermissionDenied");
});

test("failed archive opens release the lock and distinguish disk-full from permission errors", async (t) => {
  const { classifyError } = require("../native/errors");
  const dir = tempDirectory(t);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  for (const [code, expected] of [["ENOSPC", "archiveDiskFull"], ["EACCES", "archivePermissionDenied"]]) {
    const original = fs.openSync;
    const mock = t.mock.method(fs, "openSync", (target, ...args) => {
      if (target === paths(dir).archive) throw Object.assign(new Error("Filesystem failure"), { code });
      return original(target, ...args);
    });
    try {
      await assert.rejects(appendVisit(dir, { type: "visit", visit }),
        (error) => classifyError(error).code === expected);
      assert.equal(fs.existsSync(paths(dir).archive), false);
      assert.equal(fs.existsSync(paths(dir).lock), false);
    } finally {
      mock.mock.restore();
    }
  }
});

test("reader CLI prompts for a passphrase and reads mixed visible/encrypted timestamp records", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  await appendVisit(dir, { type: "visit", visit });
  await appendVisit(dir, { type: "visit-private-timestamps", visit });
  const { code, output, errors } = await readCommand(root, "read");
  assert.equal(code, 0, errors.toString());
  const records = output.toString().trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.equal(records.length, 2);
  assert.deepEqual(records[0], visit);
  const { archiveTimestamp, ...originalVisit } = records[1];
  assert.deepEqual(originalVisit, visit);
  assert.ok(Number.isFinite(Date.parse(archiveTimestamp)));
  assert.ok(!errors.includes(passphrase));
});

test("bookmarks use a separate sealed archive and lock and are readable only through the external reader", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  const missing = await nativeMessage(root, { type: "bookmark-status" });
  assert.equal(missing.archiveExists, false);
  assert.equal(missing.archiveId, null);
  assert.equal(missing.archivePath, paths(dir).bookmarks);
  assert.equal(fs.existsSync(paths(dir).bookmarks), false);
  await appendVisit(dir, { type: "visit", visit });
  const history = fs.readFileSync(paths(dir).archive);
  fs.writeFileSync(paths(dir).lock, "");
  const bookmark = { timestamp: visit.timestamp, url: visit.url, title: "Private favorite title" };
  const response = await nativeMessage(root, { type: "bookmark-private-timestamps", bookmark });
  assert.equal(response.ok, true);
  assert.equal(response.bookmarksPath, paths(dir).bookmarks);
  const status = await nativeMessage(root, { type: "bookmark-status" });
  assert.equal(status.archiveExists, true);
  assert.equal(status.archiveId, response.archiveId);
  assert.equal(status.archivePath, paths(dir).bookmarks);
  const serialized = fs.readFileSync(paths(dir).bookmarks, "utf8");
  assert.ok(!serialized.includes(bookmark.title));
  assert.ok(!serialized.includes(bookmark.url));
  assert.ok(!serialized.includes(bookmark.timestamp));
  assert.equal(JSON.parse(serialized).timestamp, null);
  assert.deepEqual(fs.readFileSync(paths(dir).archive), history);
  const visible = await nativeMessage(root, { type: "bookmark", bookmark });
  assert.equal(visible.ok, true);
  const visibleRecord = JSON.parse(fs.readFileSync(paths(dir).bookmarks, "utf8").trimEnd().split("\n")[1]);
  assert.equal(typeof visibleRecord.timestamp, "string");
  assert.deepEqual(open(visibleRecord, privateKeys), { kind: "bookmark", ...bookmark });
  const { code, output, errors } = await readCommand(root, "read-bookmarks");
  assert.equal(code, 0, errors.toString());
  const records = output.toString().trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.equal(records.length, 2);
  const { archiveTimestamp, ...decrypted } = records[0];
  assert.deepEqual(decrypted, { kind: "bookmark", ...bookmark });
  assert.deepEqual(records[1], { kind: "bookmark", ...bookmark });
  assert.ok(Number.isFinite(Date.parse(archiveTimestamp)));
  assert.ok(!errors.includes(passphrase));
  fs.unlinkSync(paths(dir).lock);
  fs.writeFileSync(paths(dir).bookmarksLock, "");
  const health = await nativeMessage(root, { type: "health-check" });
  assert.equal(health.checks.find((check) => check.id === "lock").errorCode, "archiveLockBusy");
  assert.equal(fs.existsSync(paths(dir).bookmarksLock), true);
});

test("invalid bookmarks are rejected without creating either archive", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  for (const bookmark of [
    { timestamp: visit.timestamp, url: "javascript:alert(1)", title: "Title" },
    { timestamp: visit.timestamp, url: visit.url, title: "x".repeat(4097) }
  ]) {
    const response = await nativeMessage(root, { type: "bookmark", bookmark });
    assert.equal(response.errorCode, "bookmarkInvalid");
  }
  assert.equal(fs.existsSync(paths(dir).bookmarks), false);
  assert.equal(fs.existsSync(paths(dir).archive), false);
});

test("bookmark reader rejects history records substituted into the bookmark file", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  fs.writeFileSync(paths(dir).bookmarks, JSON.stringify(seal(visit, keys.publicKeys)) + "\n");
  const { code, output } = await readCommand(root, "read-bookmarks");
  assert.equal(code, 1);
  assert.equal(output.length, 0);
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

test("50 MiB rotation allows an exact-boundary append, preserves the old file, and serializes concurrent new-segment writers", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  const lineBytes = Buffer.byteLength(JSON.stringify(seal(visit, keys.publicKeys, true)) + "\n");
  const size = ROTATION_BYTES - lineBytes;
  const fd = fs.openSync(paths(dir).archive, "wx");
  try {
    fs.ftruncateSync(fd, size);
    fs.writeSync(fd, Buffer.from("\n"), 0, 1, size - 1);
  } finally {
    fs.closeSync(fd);
  }
  const exact = await appendVisit(dir, { type: "visit-private-timestamps", visit });
  assert.equal(exact.archivePath, paths(dir).archive);
  assert.equal(fs.statSync(paths(dir).archive).size, 50 * 1024 * 1024);
  const before = fs.statSync(paths(dir).archive, { bigint: true });
  const next = await Promise.all([0, 1].map((index) =>
    nativeMessage(root, { type: "visit-private-timestamps", visit: { ...visit, url: `https://example.test/rotated/${index}` } })));
  assert.ok(next.every((result) => result.ok), JSON.stringify(next));
  const rotated = path.join(dir, "archive.000001.jsonl");
  assert.ok(next.every((result) => result.archivePath === rotated));
  assert.equal(next.filter((result) => result.archiveCreated).length, 1);
  assert.equal(fs.statSync(paths(dir).archive, { bigint: true }).mtimeNs, before.mtimeNs);
  assert.equal(fs.statSync(paths(dir).archive).size, ROTATION_BYTES);
  const records = fs.readFileSync(rotated, "utf8").trimEnd().split("\n").map((line) => open(JSON.parse(line), privateKeys));
  assert.deepEqual(records.map((record) => record.url).sort(), ["https://example.test/rotated/0", "https://example.test/rotated/1"]);
  assert.ok(fs.statSync(rotated).size < ROTATION_BYTES);
  assert.deepEqual(archiveStatus(dir).archiveIds, [exact.archiveId, next[0].archiveId]);
  assert.equal(fs.existsSync(paths(dir).lock), false);
});

test("native sessions and clips seal their complete payloads and readers include every retained segment", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  const payloads = {
    session: { timestamp: visit.timestamp, tabs: [{ url: visit.url, title: "Secret session title", index: 2, pinned: true }] },
    clip: { timestamp: visit.timestamp, url: "https://frame.test/", pageUrl: visit.url, title: "Secret clip title", text: "Secret selected text" }
  };
  for (const kind of ["session", "clip"]) {
    if (kind === "clip") {
      const missing = await nativeMessage(root, { type: "clip-status" });
      assert.equal(missing.archiveExists, false);
      assert.equal(missing.archiveId, null);
      assert.equal(missing.archivePath, paths(dir).clips);
      assert.equal(fs.existsSync(paths(dir).clips), false);
    }
    const result = await nativeMessage(root, { type: `${kind}-private-timestamps`, [kind]: payloads[kind] });
    assert.equal(result.ok, true);
    if (kind === "clip") {
      const status = await nativeMessage(root, { type: "clip-status" });
      assert.equal(status.archiveExists, true);
      assert.equal(status.archiveId, result.archiveId);
      assert.equal(status.archivePath, result.archivePath);
    }
    const serialized = fs.readFileSync(result.archivePath, "utf8");
    assert.ok(!serialized.includes("Secret"));
    assert.ok(!serialized.includes(visit.url));
    assert.ok(!serialized.includes(visit.timestamp));
    assert.equal(JSON.parse(serialized).timestamp, null);
    const second = { ...payloads[kind], timestamp: "2026-12-24T13:06:00.000Z" };
    fs.writeFileSync(path.join(dir, `${kind}s.000001.jsonl`), JSON.stringify(seal({ kind, ...second }, keys.publicKeys, true)) + "\n");
    const read = await readCommand(root, `read-${kind}s`);
    assert.equal(read.code, 0, read.errors.toString());
    const records = read.output.toString().trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.equal(records.length, 2);
    assert.deepEqual(records.map(({ archiveTimestamp, ...payload }) => payload), [{ kind, ...payloads[kind] }, { kind, ...second }]);
  }
  assert.equal(fs.existsSync(paths(dir).archive), false);
  assert.equal(fs.existsSync(paths(dir).bookmarks), false);
});

test("native capture limits accept 200 tabs and 256 KiB of UTF-8 text and reject oversized or invalid payloads", () => {
  const session = { timestamp: visit.timestamp, tabs: Array.from({ length: 200 }, (_, index) => ({ url: visit.url, title: "Title", index, pinned: false })) };
  assert.equal(validateCapture({ type: "session", session }, "session").tabs.length, 200);
  assert.throws(() => validateCapture({ type: "session", session: { ...session, tabs: [...session.tabs, session.tabs[0]] } }, "session"),
    (error) => error.code === "sessionInvalid");
  const clip = { timestamp: visit.timestamp, url: visit.url, pageUrl: visit.url, title: "Title", text: "😀".repeat(65536) };
  assert.equal(Buffer.byteLength(validateCapture({ type: "clip", clip }, "clip").text), 256 * 1024);
  for (const value of [{ ...clip, text: clip.text + "a" }, { ...clip, text: " " }, { ...clip, url: "file:///private" }]) {
    assert.throws(() => validateCapture({ type: "clip", clip: value }, "clip"), (error) => error.code === "clipInvalid");
  }
  assert.throws(() => validateCapture({ type: "session", session: { ...session, tabs: [{ ...session.tabs[0], title: "a".repeat(4097) }] } }, "session"));
  assert.throws(() => validateCapture({ type: "session", session: { ...session, tabs: [{ ...session.tabs[0], url: "https://example.test/" + "a".repeat(250000) }, { ...session.tabs[1], url: "https://example.test/" + "a".repeat(250000) }, { ...session.tabs[2], url: "https://example.test/" + "a".repeat(250000) }] } }, "session"),
    (error) => error.code === "sessionInvalid");
});

test("missing segments stop append/read/health operations without deleting or changing retained files", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  const retained = path.join(dir, "archive.000001.jsonl");
  const contents = JSON.stringify(seal(visit, keys.publicKeys)) + "\n";
  fs.writeFileSync(retained, contents);
  assert.equal(archiveStatus(dir).archiveGap, true);
  const write = await nativeMessage(root, { type: "visit", visit });
  assert.equal(write.errorCode, "archiveSegmentMissing");
  const health = await nativeMessage(root, { type: "health-check" });
  assert.equal(health.checks.find((check) => check.id === "archive").errorCode, "archiveSegmentMissing");
  assert.equal((await readCommand(root, "read")).code, 1);
  assert.equal(fs.readFileSync(retained, "utf8"), contents);
  assert.equal(fs.existsSync(paths(dir).archive), false);
  assert.equal(fs.existsSync(paths(dir).lock), false);
});

test("incomplete full tails are not bypassed by rotation", { timeout: 15000 }, async (t) => {
  const dir = tempDirectory(t);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  const fd = fs.openSync(paths(dir).archive, "wx");
  try {
    fs.ftruncateSync(fd, ROTATION_BYTES);
    fs.writeSync(fd, Buffer.from("x"), 0, 1, ROTATION_BYTES - 1);
  } finally {
    fs.closeSync(fd);
  }
  await assert.rejects(appendVisit(dir, { type: "visit", visit }), (error) => error.code === "archiveIncomplete");
  assert.equal(fs.existsSync(path.join(dir, "archive.000001.jsonl")), false);
  assert.equal(fs.statSync(paths(dir).archive).size, ROTATION_BYTES);
});

test("all five archive kinds rotate at the configured threshold", { timeout: 30000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  const messages = [
    { type: "visit", visit },
    { type: "bookmark", bookmark: { timestamp: visit.timestamp, url: visit.url, title: "Title" } },
    { type: "session", session: { timestamp: visit.timestamp, tabs: [{ url: visit.url, title: "Title", index: 0, pinned: false }] } },
    { type: "clip", clip: { timestamp: visit.timestamp, url: visit.url, pageUrl: visit.url, title: "Title", text: "Text" } },
    { type: "image", image: { timestamp: visit.timestamp, url: visit.url, title: "Title", width: 1, height: 1,
      imageB64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" } }
  ];
  for (const [index, name] of ["archive", "bookmarks", "sessions", "clips", "image-clips"].entries()) {
    const original = path.join(dir, `${name}.jsonl`);
    const fd = fs.openSync(original, "wx");
    try {
      fs.ftruncateSync(fd, ROTATION_BYTES);
      fs.writeSync(fd, Buffer.from("\n"), 0, 1, ROTATION_BYTES - 1);
    } finally {
      fs.closeSync(fd);
    }
    const response = await nativeMessage(root, messages[index]);
    assert.equal(response.ok, true, JSON.stringify(response));
    assert.equal(response.archivePath, path.join(dir, `${name}.000001.jsonl`));
    assert.equal(response.archiveCreated, true);
    assert.equal(fs.statSync(original).size, ROTATION_BYTES);
    const payload = open(JSON.parse(fs.readFileSync(response.archivePath, "utf8")), privateKeys);
    assert.equal(payload.kind, index === 0 ? undefined : ["", "bookmark", "session", "clip", "image"][index]);
  }
});

test("readers include rotated history and bookmark records in order", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  for (const [name, command, payload] of [
    ["archive", "read", visit],
    ["bookmarks", "read-bookmarks", { kind: "bookmark", timestamp: visit.timestamp, url: visit.url, title: "Title" }]
  ]) {
    for (const [suffix, timestamp] of [["", "2026-01-01T00:00:00.000Z"], [".000001", "2026-02-01T00:00:00.000Z"]]) {
      fs.writeFileSync(path.join(dir, `${name}${suffix}.jsonl`), JSON.stringify(seal({ ...payload, timestamp }, keys.publicKeys)) + "\n");
    }
    const result = await readCommand(root, command);
    assert.equal(result.code, 0, result.errors.toString());
    const records = result.output.toString().trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(records.map((record) => record.timestamp), ["2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z"]);
  }
});

test("native image archive seals PNG payloads, reports status, and reads them externally", { timeout: 15000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const image = { timestamp: visit.timestamp, url: visit.url, title: "Private image", width: 1, height: 1, imageB64: png.toString("base64") };
  const absent = await nativeMessage(root, { type: "image-status" });
  assert.equal(absent.archiveExists, false);
  assert.equal(absent.archivePath, paths(dir).images);
  assert.equal(fs.existsSync(paths(dir).images), false);
  const result = await nativeMessage(root, { type: "image-private-timestamps", image });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.archivePath, paths(dir).images);
  const status = await nativeMessage(root, { type: "image-status" });
  assert.equal(status.archiveId, result.archiveId);
  const archive = fs.readFileSync(paths(dir).images, "utf8");
  assert.ok(!archive.includes(image.url));
  assert.ok(!archive.includes(image.title));
  assert.ok(!archive.includes(image.imageB64));
  assert.ok(!archive.includes(image.timestamp));
  assert.equal(JSON.parse(archive).timestamp, null);
  const read = await readCommand(root, "read-images");
  assert.equal(read.code, 0, read.errors.toString());
  const { archiveTimestamp, ...decrypted } = JSON.parse(read.output);
  assert.deepEqual(decrypted, { kind: "image", ...image, mimeType: "image/png" });
  assert.ok(Number.isFinite(Date.parse(archiveTimestamp)));
  assert.deepEqual(Buffer.from(decrypted.imageB64, "base64"), png);
  assert.equal(fs.existsSync(paths(dir).clips), false);
});

test("image validation rejects invalid dimensions, format, oversized data, and private URLs", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const image = { timestamp: visit.timestamp, url: visit.url, title: "Title", width: 1, height: 1, imageB64: png.toString("base64") };
  assert.equal(validateImage({ type: "image", image }).mimeType, "image/png");
  for (const invalid of [
    { ...image, width: 2 },
    { ...image, url: "file:///private" },
    { ...image, imageB64: "bm90IGEgcG5n" },
    { ...image, imageB64: image.imageB64 + "\n" },
    { ...image, imageB64: image.imageB64.replace(/=+$/, "") },
    { ...image, imageB64: "A".repeat(Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4) },
    { ...image, width: 5000, height: 5000 }
  ]) {
    assert.throws(() => validateImage({ type: "image", image: invalid }), (error) => error.code === "imageInvalid");
  }
});

test("maximum-size PNG image records survive native append and reader limits", { timeout: 30000 }, async (t) => {
  const root = tempDirectory(t);
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const text = Buffer.alloc(MAX_IMAGE_BYTES - png.length - 12, 65);
  text.write("comment\0");
  const chunk = Buffer.alloc(12 + text.length);
  chunk.writeUInt32BE(text.length);
  chunk.write("tEXt", 4);
  text.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  const large = Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
  assert.equal(large.length, MAX_IMAGE_BYTES);
  const image = { timestamp: visit.timestamp, url: visit.url, title: "Title", width: 1, height: 1, imageB64: large.toString("base64") };
  const tooLarge = { ...image, imageB64: Buffer.concat([large, Buffer.alloc(1)]).toString("base64") };
  assert.equal(tooLarge.imageB64.length, image.imageB64.length);
  assert.throws(() => validateImage({ type: "image", image: tooLarge }), (error) => error.code === "imageInvalid");
  const result = await nativeMessage(root, { type: "image", image });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(fs.statSync(paths(dir).images).size > 1024 * 1024);
  const read = await readCommand(root, "read-images");
  assert.equal(read.code, 0, read.errors.toString());
  assert.equal(JSON.parse(read.output).imageB64, image.imageB64);
});
