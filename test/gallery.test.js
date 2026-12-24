"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { spawn } = require("node:child_process");
const http = require("node:http");
const { generateKeys, unlockPrivate, seal, MAX_RECORD, MAX_IMAGE_RECORD } = require("../native/crypto");
const { paths } = require("../native/archive");
const { createGallery } = require("../native/gallery");

const passphrase = Buffer.from("gallery test passphrase");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
let keys;
let privateKeys;
test.before(() => {
  keys = generateKeys(passphrase);
  privateKeys = unlockPrivate(keys.privateKeys, keys.publicKeys, passphrase);
});

function directory(t, images = [{ url: "https://example.test/private", title: "<script>private title</script>", timestamp: "2026-12-24T10:00:00.000Z" }]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "edge-gallery-test-"));
  const dir = path.join(root, "EdgeHistoryPQArchive");
  fs.mkdirSync(dir);
  fs.writeFileSync(paths(dir).publicKeys, JSON.stringify(keys.publicKeys));
  fs.writeFileSync(paths(dir).privateKeys, JSON.stringify(keys.privateKeys));
  fs.writeFileSync(paths(dir).images, images.map((image) => JSON.stringify(seal({
    kind: "image", ...image, width: 1, height: 1, mimeType: "image/png", imageB64: png
  }, keys.publicKeys, true, MAX_IMAGE_RECORD))).join("\n") + "\n");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, dir };
}

async function start(t, dir, options) {
  const viewer = await createGallery(dir, privateKeys, options);
  t.after(() => viewer.close());
  return viewer;
}

async function unlock(viewer) {
  const response = await fetch(`${viewer.url}/unlock`, { method: "POST",
    headers: { "Content-Type": "application/json", Origin: viewer.url },
    body: JSON.stringify({ code: viewer.code }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
  return { Authorization: `Bearer ${(await response.json()).token}` };
}

function rawGet(url, headers) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers }, (response) => {
      response.resume();
      response.on("end", () => resolve(response));
    });
    request.on("error", reject);
  });
}

function writeRecords(dir, kind, records, suffix = "") {
  const name = { history: "archive", bookmarks: "bookmarks", clips: "clips", sessions: "sessions" }[kind];
  fs.writeFileSync(path.join(dir, `${name}${suffix}.jsonl`), records.map((record) =>
    JSON.stringify(seal(record, keys.publicKeys, true))).join("\n") + (records.length ? "\n" : ""));
}

test("gallery requires a one-time code, serves uncached images, and locks without modifying archives", async (t) => {
  const { dir } = directory(t);
  const original = fs.readFileSync(paths(dir).images);
  const viewer = await start(t, dir);
  assert.match(viewer.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const home = await fetch(viewer.url);
  assert.equal(home.headers.get("cache-control"), "no-store");
  assert.match(home.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.ok(!(await home.text()).includes("private title"));
  assert.equal((await fetch(`${viewer.url}/api/images`)).status, 401);
  assert.equal((await fetch(`${viewer.url}/image/0`)).status, 401);
  const auth = await unlock(viewer);
  const reused = await fetch(`${viewer.url}/unlock`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: viewer.code }) });
  assert.equal(reused.status, 403);
  const list = await fetch(`${viewer.url}/api/images`, { headers: auth });
  const data = await list.json();
  assert.equal(data.items[0].title, "<script>private title</script>");
  assert.ok(!JSON.stringify(data).includes(png));
  const image = await fetch(`${viewer.url}/image/0`, { headers: auth });
  assert.equal(image.headers.get("cache-control"), "no-store");
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(png, "base64"));
  assert.equal((await fetch(`${viewer.url}/lock`, { method: "POST" })).status, 401);
  const lock = await fetch(`${viewer.url}/lock`, { method: "POST", headers: auth });
  assert.equal(lock.status, 200);
  await viewer.closed;
  await assert.rejects(fetch(viewer.url));
  assert.deepEqual(fs.readFileSync(paths(dir).images), original);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["image-clips.jsonl", "private-keys.json", "public-keys.json"]);
});

test("gallery rejects hostile origins, fetch sites, host aliases, and malformed requests", async (t) => {
  const { dir } = directory(t);
  const viewer = await start(t, dir);
  const auth = await unlock(viewer);
  for (const headers of [
    { Origin: "https://attacker.test" },
    { "Sec-Fetch-Site": "cross-site" },
    { Host: `localhost:${new URL(viewer.url).port}` }
  ]) {
    const response = await rawGet(`${viewer.url}/api/images`, { ...auth, ...headers });
    assert.equal(response.statusCode, 403);
    assert.equal(response.headers["access-control-allow-origin"], undefined);
  }
  assert.equal((await fetch(`${viewer.url}/api/images?sort=invalid`, { headers: auth })).status, 400);
  assert.equal((await fetch(`${viewer.url}/unlock`, { method: "POST", body: "{}" })).status, 400);
  assert.equal((await fetch(`${viewer.url}/unlock`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "x".repeat(2000) }) })).status, 400);
  assert.equal((await fetch(`${viewer.url}/image/999`, { headers: auth })).status, 404);
  assert.equal((await fetch(`${viewer.url}/api/images`, { headers: { Cookie: `gallery=${auth.Authorization.slice(7)}` } })).status, 401);
});

test("gallery filters titles and URLs, sorts and groups sites, and reads retained segments", async (t) => {
  const images = Array.from({ length: 13 }, (_, index) => ({
    timestamp: `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
    title: index === 1 ? "Find me" : `Image ${index}`,
    url: index % 2 ? "https://a.test/path" : "https://z.test/path"
  }));
  const { dir } = directory(t, images);
  fs.renameSync(paths(dir).images, path.join(dir, "image-clips.000001.jsonl"));
  fs.writeFileSync(paths(dir).images, "");
  const viewer = await start(t, dir);
  const auth = await unlock(viewer);
  const query = async (value) => {
    const response = await fetch(`${viewer.url}/api/images?${value}`, { headers: auth });
    assert.equal(response.status, 200);
    return response.json();
  };
  const first = await query("sort=newest");
  assert.equal(first.items.length, 12);
  assert.equal(first.pages, 2);
  assert.equal(first.items[0].title, "Image 12");
  assert.equal((await query("page=1")).items.length, 1);
  assert.equal((await query("sort=oldest")).items[0].title, "Image 0");
  assert.equal((await query("q=FIND%20ME")).total, 1);
  assert.equal((await query("q=a.test")).total, 6);
  assert.equal((await query("group=site")).items[0].site, "a.test");
  assert.equal((await query("sort=site")).items[0].site, "a.test");
  assert.equal((await query("q=missing")).total, 0);
  fs.appendFileSync(path.join(dir, "image-clips.000001.jsonl"), JSON.stringify(seal({
    kind: "image", ...images[0], width: 1, height: 1, imageB64: png
  }, keys.publicKeys, true, MAX_IMAGE_RECORD)) + "\n");
  assert.equal((await query("")).total, 13);
});

test("archive browser indexes every record kind with isolated counts, search, date filters, and lazy details", async (t) => {
  const { dir } = directory(t);
  const visit = { timestamp: "2026-12-24T23:59:59.000Z", url: "https://history.test/private", transitionType: "link" };
  writeRecords(dir, "history", [visit, { ...visit, timestamp: "2026-12-25T00:00:00.000Z" }]);
  writeRecords(dir, "bookmarks", [{ kind: "bookmark", timestamp: visit.timestamp, url: "https://favorites.test/", title: "Zulu" }]);
  writeRecords(dir, "bookmarks", [{ kind: "bookmark", timestamp: visit.timestamp, url: "https://favorites.test/other", title: "<script>Alpha</script>" }], ".000001");
  const clip = { kind: "clip", timestamp: visit.timestamp, url: "https://frame.test/", pageUrl: "https://parent.test/",
    title: "Clip title", text: "Find this preview\n" + "private full text ".repeat(100) };
  writeRecords(dir, "clips", [clip]);
  const session = { kind: "session", timestamp: visit.timestamp, tabs: [
    { url: "https://a.test/", title: "A pinned tab", index: 0, pinned: true },
    { url: "https://b.test/", title: "<img src=x onerror=alert(1)>", index: 2, pinned: false }
  ] };
  writeRecords(dir, "sessions", [session]);
  const originals = fs.readdirSync(dir).map((file) => [file, fs.readFileSync(path.join(dir, file))]);
  const viewer = await start(t, dir);
  assert.equal((await fetch(`${viewer.url}/api/records?kind=history`)).status, 401);
  assert.equal((await fetch(`${viewer.url}/record/clips/0`)).status, 401);
  const auth = await unlock(viewer);
  assert.equal((await fetch(`${viewer.url}/record/sessions/0`, { headers: { ...auth, Origin: "https://attacker.test" } })).status, 403);
  const query = async (kind, params = "") => {
    const response = await fetch(`${viewer.url}/api/records?kind=${kind}&${params}`, { headers: auth });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  };
  const history = await query("history", "from=2026-12-24&to=2026-12-24");
  assert.equal(history.total, 1);
  assert.equal(history.items[0].transitionType, "link");
  assert.deepEqual(history.counts, { history: 2, bookmarks: 2, clips: 1, sessions: 1, images: 1 });
  assert.equal((await query("history", "q=HISTORY.TEST")).total, 2);
  assert.equal((await query("bookmarks", "sort=title")).items[0].title, "<script>Alpha</script>");
  const clips = await query("clips", "q=FIND%20THIS%20PREVIEW");
  assert.equal(clips.total, 1);
  assert.equal(clips.items[0].preview, clip.text.slice(0, 240));
  assert.ok(!JSON.stringify(clips).includes(clip.text));
  const fullClip = await fetch(`${viewer.url}/record/clips/0`, { headers: auth });
  assert.deepEqual(await fullClip.json(), clip);
  const sessions = await query("sessions", "q=A%20PINNED%20TAB&group=site");
  assert.equal(sessions.items[0].tabCount, 2);
  assert.equal(sessions.items[0].site, "Multiple sites");
  assert.equal((await query("sessions", "q=b.test")).total, 1);
  assert.deepEqual(await (await fetch(`${viewer.url}/record/sessions/0`, { headers: auth })).json(), session);
  assert.equal((await query("images")).total, 1);
  for (const params of ["kind=invalid", "kind=__proto__", "from=2026-02-31", "from=2026-12-25&to=2026-12-24"]) {
    assert.equal((await fetch(`${viewer.url}/api/records?${params}`, { headers: auth })).status, 400);
  }
  assert.equal((await fetch(`${viewer.url}/record/images/0`, { headers: auth })).status, 404);
  assert.equal((await fetch(`${viewer.url}/record/clips/100`, { headers: auth })).status, 404);
  await viewer.close();
  for (const [file, bytes] of originals) assert.deepEqual(fs.readFileSync(path.join(dir, file)), bytes);
});

test("archive browser works without images, leaves missing kinds empty, and rejects substituted or oversized records", async (t) => {
  const { dir } = directory(t);
  fs.unlinkSync(paths(dir).images);
  const bookmark = { kind: "bookmark", timestamp: "2026-12-24T00:00:00.000Z", url: "https://favorites.test/", title: "Only a favorite" };
  writeRecords(dir, "bookmarks", [bookmark]);
  const viewer = await start(t, dir);
  const auth = await unlock(viewer);
  const result = await (await fetch(`${viewer.url}/api/records?kind=history`, { headers: auth })).json();
  assert.equal(result.total, 0);
  assert.equal(result.counts.bookmarks, 1);
  assert.equal(result.counts.images, 0);
  await viewer.close();
  fs.renameSync(paths(dir).bookmarks, paths(dir).archive);
  await assert.rejects(createGallery(dir, privateKeys), /Cannot authenticate or parse archive/);
  fs.writeFileSync(paths(dir).archive, "x".repeat(MAX_RECORD + 1) + "\n");
  await assert.rejects(createGallery(dir, privateKeys), /record is too large/);
});

test("on-demand text reads lock the browser if a snapshot record is replaced", async (t) => {
  const { dir } = directory(t);
  const clip = { kind: "clip", timestamp: "2026-12-24T00:00:00.000Z", url: "https://clip.test/",
    pageUrl: "https://clip.test/", title: "Clip", text: "original text" };
  writeRecords(dir, "clips", [clip]);
  const errors = [];
  const viewer = await start(t, dir, { onError: (message) => errors.push(message) });
  const auth = await unlock(viewer);
  writeRecords(dir, "clips", [{ ...clip, text: "replaced text" }]);
  const response = await fetch(`${viewer.url}/record/clips/0`, { headers: auth });
  assert.equal(response.status, 500);
  await viewer.closed;
  assert.equal(errors.length, 1);
});

test("gallery stops on incomplete or unauthenticated records and detects later corruption", async (t) => {
  const { dir } = directory(t);
  const original = fs.readFileSync(paths(dir).images, "utf8");
  fs.writeFileSync(paths(dir).images, original.trimEnd());
  await assert.rejects(createGallery(dir, privateKeys), /incomplete/i);
  fs.writeFileSync(paths(dir).images, original);
  const envelope = JSON.parse(original);
  const bytes = Buffer.from(envelope.ciphertextB64, "base64");
  bytes[0] ^= 1;
  const corrupted = JSON.stringify({ ...envelope, ciphertextB64: bytes.toString("base64") }) + "\n";
  fs.writeFileSync(paths(dir).images, corrupted);
  await assert.rejects(createGallery(dir, privateKeys), /Cannot authenticate or parse/);
  fs.writeFileSync(paths(dir).images, original);
  const errors = [];
  const viewer = await start(t, dir, { onError: (message) => errors.push(message) });
  const auth = await unlock(viewer);
  fs.writeFileSync(paths(dir).images, corrupted);
  const response = await fetch(`${viewer.url}/image/0`, { headers: auth });
  assert.equal(response.status, 500);
  await viewer.closed;
  assert.equal(errors.length, 1);
});

test("unauthenticated requests cannot extend idle expiry and gallery sessions have an absolute limit", async (t) => {
  const { dir } = directory(t);
  const idle = await start(t, dir, { idleMs: 180, sessionMs: 2000 });
  await delay(100);
  assert.equal((await fetch(`${idle.url}/api/images`)).status, 401);
  await Promise.race([idle.closed, delay(500).then(() => { throw new Error("Idle gallery did not close"); })]);
  const absolute = await start(t, dir, { idleMs: 2000, sessionMs: 180 });
  await unlock(absolute);
  await Promise.race([absolute.closed, delay(500).then(() => { throw new Error("Gallery did not reach its absolute limit"); })]);
});

test("gallery CLI unlocks only in the terminal and exits after browser lock", { timeout: 10000 }, async (t) => {
  const { root } = directory(t);
  const script = `
    process.stdin.isTTY = process.stderr.isTTY = true;
    process.stdin.setRawMode = () => process.stdin;
    const cli = require(process.argv[1]);
    process.argv = [process.execPath, process.argv[1], "gallery"];
    cli.main().catch(error => { console.error(error.message); process.exitCode = 1; });
  `;
  const child = spawn(process.execPath, ["-e", script, path.join(__dirname, "..", "native", "cli.js")], {
    env: { ...process.env, LOCALAPPDATA: root }, stdio: ["pipe", "pipe", "pipe"]
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let output = "";
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  const ready = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.stderr.on("data", (chunk) => {
      output += chunk;
      const url = /Open (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
      const code = /One-time gallery code: ([A-Za-z0-9_-]+)/.exec(output)?.[1];
      if (url && code) resolve({ url, code });
    });
    child.on("exit", (code) => { if (code !== 0) reject(new Error(output)); });
  });
  const exited = new Promise((resolve) => child.on("close", resolve));
  child.stdin.end(Buffer.concat([passphrase, Buffer.from("\r")]));
  const viewer = await ready;
  const auth = await unlock(viewer);
  assert.equal((await fetch(`${viewer.url}/lock`, { method: "POST", headers: auth })).status, 200);
  assert.equal(await exited, 0);
  assert.equal(stdout, "");
  assert.ok(!output.includes("private title"));
});
