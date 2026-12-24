"use strict";

const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { setImmediate: yieldToRequests } = require("node:timers/promises");
const { open, MAX_RECORD, MAX_IMAGE_RECORD } = require("./crypto");
const { listArchives, checkArchiveTail, validateVisit, validateBookmark, validateCapture, validateImage } = require("./archive");

const PAGE_SIZE = 12;
const IDLE_MS = 5 * 60 * 1000;
const SESSION_MS = 30 * 60 * 1000;
const KINDS = { history: undefined, bookmarks: "bookmark", clips: "clip", sessions: "session", images: "image" };

function readRecord(record, keys, kind) {
  const payload = open(JSON.parse(record.toString("utf8")), keys, kind === "images" ? MAX_IMAGE_RECORD : MAX_RECORD);
  if (payload?.kind !== KINDS[kind]) throw new Error("Invalid archive record type");
  if (kind === "history") return validateVisit({ type: "visit", visit: payload });
  if (kind === "bookmarks") return validateBookmark({ type: "bookmark", bookmark: payload });
  if (kind === "images") return validateImage({ type: "image", image: payload });
  const type = KINDS[kind];
  return validateCapture({ type, [type]: payload }, type);
}

function metadata(payload, kind) {
  const url = payload.url || "";
  const title = payload.title || "";
  const urls = kind === "sessions" ? payload.tabs.map((tab) => tab.url) : [url];
  const sites = [...new Set(urls.map((value) => {
    const parsed = new URL(value);
    return parsed.hostname || parsed.protocol;
  }))].sort();
  const preview = kind === "clips" ? payload.text.slice(0, 240) : undefined;
  return { timestamp: payload.timestamp, url, title, site: sites.length === 1 ? sites[0] : "Multiple sites",
    preview, tabCount: payload.tabs?.length, width: payload.width, height: payload.height,
    transitionType: payload.transitionType,
    search: [url, title, preview, payload.pageUrl,
      ...(payload.tabs || []).flatMap((tab) => [tab.url, tab.title])].join("\n").toLowerCase() };
}

async function indexArchives(directory, keys) {
  const files = [];
  const collections = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, []]));
  try {
    const archives = Object.keys(KINDS).flatMap((kind) => listArchives(directory, kind).map((file) => ({ ...file, kind })));
    if (!archives.length) throw new Error("No archive exists");
    for (const { archivePath, kind } of archives) {
      const items = collections[kind];
      const fd = fs.openSync(archivePath, "r");
      files.push(fd);
      const size = checkArchiveTail(fd);
      if (!size) continue;
      let offset = 0;
      let length = 0;
      let chunks = [];
      let lineNumber = 0;
      for (let position = 0; position < size;) {
        const chunk = Buffer.alloc(Math.min(64 * 1024, size - position));
        if (fs.readSync(fd, chunk, 0, chunk.length, position) !== chunk.length) throw new Error("Archive changed while indexing");
        position += chunk.length;
        let start = 0;
        while (start < chunk.length) {
          const newline = chunk.indexOf(10, start);
          const end = newline === -1 ? chunk.length : newline;
          chunks.push(chunk.subarray(start, end));
          length += end - start;
          if (length > (kind === "images" ? MAX_IMAGE_RECORD : MAX_RECORD)) throw new Error("Archive record is too large");
          if (newline === -1) break;
          lineNumber++;
          const record = Buffer.concat(chunks, length);
          try {
            const payload = readRecord(record, keys, kind);
            items.push({ id: items.length, fd, offset, length,
              digest: crypto.createHash("sha256").update(record).digest("hex"), ...metadata(payload, kind) });
          } catch (error) {
            throw new Error(`Cannot authenticate or parse ${path.basename(archivePath)} record ${lineNumber}`, { cause: error });
          } finally {
            record.fill(0);
          }
          offset += length + 1;
          length = 0;
          chunks = [];
          start = newline + 1;
        }
        await yieldToRequests();
      }
      if (offset !== size || length) throw new Error("Archive changed while indexing");
    }
    return { files, collections };
  } catch (error) {
    for (const fd of files) fs.closeSync(fd);
    throw error;
  }
}

function readItem(item, keys, kind) {
  const record = Buffer.alloc(item.length);
  try {
    if (fs.readSync(item.fd, record, 0, record.length, item.offset) !== record.length ||
        crypto.createHash("sha256").update(record).digest("hex") !== item.digest) throw new Error("Archive changed after indexing");
    return readRecord(record, keys, kind);
  } finally {
    record.fill(0);
  }
}

function dateBoundary(value) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Invalid date");
  const date = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== value) throw new Error("Invalid date");
  return date;
}

function equalToken(value, expected) {
  if (typeof value !== "string" || typeof expected !== "string" || value.length !== expected.length) return false;
  const actual = Buffer.from(value);
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted);
}

async function readJson(request) {
  if (request.headers["content-type"] !== "application/json") throw new Error("Expected JSON");
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024) throw new Error("Request is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function createGallery(directory, keys, { idleMs = IDLE_MS, sessionMs = SESSION_MS, onError = console.error } = {}) {
  const assets = new Map([
    ["/", ["text/html; charset=utf-8", fs.readFileSync(path.join(__dirname, "gallery.html"))]],
    ["/gallery.js", ["text/javascript; charset=utf-8", fs.readFileSync(path.join(__dirname, "gallery-client.js"))]],
    ["/gallery.css", ["text/css; charset=utf-8", fs.readFileSync(path.join(__dirname, "gallery.css"))]]
  ]);
  const snapshot = await indexArchives(directory, keys);
  const counts = Object.fromEntries(Object.entries(snapshot.collections).map(([kind, items]) => [kind, items.length]));
  let code = crypto.randomBytes(32).toString("base64url");
  let session = null;
  let attempts = 0;
  let stopped = false;
  let origin;
  let idleTimer;
  let absoluteTimer;
  let expiresAt;
  let finish;
  const closed = new Promise((resolve) => { finish = resolve; });
  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 },
    (request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Pragma", "no-cache");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("X-Frame-Options", "DENY");
      response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
      const send = (status, body, type = "text/plain; charset=utf-8", done) => {
        response.writeHead(status, { "Content-Type": type });
        response.end(body, done);
      };
      const json = (value) => send(200, JSON.stringify(value), "application/json");
      (async () => {
        if (stopped || request.headers.host !== origin.slice(7) ||
            (request.headers.origin !== undefined && request.headers.origin !== origin) ||
            (request.headers["sec-fetch-site"] !== undefined && !["same-origin", "none"].includes(request.headers["sec-fetch-site"]))) {
          send(403, "Request denied");
          return;
        }
        const url = new URL(request.url, origin);
        if (url.origin !== origin) { send(403, "Request denied"); return; }
        if (request.method === "GET" && assets.has(url.pathname) && !url.search) {
          const [type, body] = assets.get(url.pathname);
          send(200, body, type);
          return;
        }
        if (request.method === "POST" && request.url === "/unlock") {
          let body;
          try { body = await readJson(request); }
          catch { send(400, "Invalid request"); return; }
          if (!code || !equalToken(body?.code, code)) {
            send(403, "Invalid or already used access code");
            if (++attempts >= 10) close();
            return;
          }
          code = null;
          session = crypto.randomBytes(32).toString("base64url");
          touch();
          json({ token: session, idleMs, remainingMs: Math.max(0, expiresAt - Date.now()), counts });
          return;
        }
        if (!session || !equalToken(request.headers.authorization, `Bearer ${session}`)) { send(401, "Gallery locked"); return; }
        if (request.method === "POST" && request.url === "/lock") {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end('{"locked":true}', close);
          return;
        }
        if (request.method === "GET" && ["/api/images", "/api/records"].includes(url.pathname)) {
          const kind = url.pathname === "/api/images" ? "images" : url.searchParams.get("kind") || "history";
          const q = url.searchParams.get("q") || "";
          const sort = url.searchParams.get("sort") || "newest";
          const group = url.searchParams.get("group") || "none";
          const page = url.searchParams.get("page") || "0";
          let from;
          let to;
          try {
            from = dateBoundary(url.searchParams.get("from"));
            to = dateBoundary(url.searchParams.get("to"));
          } catch { send(400, "Invalid date range"); return; }
          if (!Object.hasOwn(KINDS, kind) || q.length > 256 || !["newest", "oldest", "site", "title"].includes(sort) ||
              !["none", "site"].includes(group) || (from !== null && to !== null && from > to) ||
              !/^\d{1,9}$/.test(page) || [...url.searchParams.keys()].some((key) => !["kind", "q", "sort", "group", "page", "from", "to"].includes(key))) {
            send(400, "Invalid gallery query"); return;
          }
          const term = q.toLowerCase();
          const filtered = snapshot.collections[kind].filter((item) => item.search.includes(term) &&
            (from === null || Date.parse(item.timestamp) >= from) &&
            (to === null || Date.parse(item.timestamp) < to + 24 * 60 * 60 * 1000));
          filtered.sort((a, b) => {
            const site = (group === "site" || sort === "site") ? a.site.localeCompare(b.site) : 0;
            return site || (sort === "title" ? a.title.localeCompare(b.title) : 0) ||
              (sort === "oldest" ? Date.parse(a.timestamp) - Date.parse(b.timestamp) :
              Date.parse(b.timestamp) - Date.parse(a.timestamp)) || a.id - b.id;
          });
          const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
          const selectedPage = Math.min(Number(page), pages - 1);
          touch();
          json({ kind, counts, total: filtered.length, pages, page: selectedPage,
            items: filtered.slice(selectedPage * PAGE_SIZE, (selectedPage + 1) * PAGE_SIZE)
              .map(({ id, timestamp, url, title, width, height, site, preview, tabCount, transitionType }) =>
                ({ id, timestamp, url, title, width, height, site, preview, tabCount, transitionType })) });
          return;
        }
        const detail = /^\/record\/(history|bookmarks|clips|sessions)\/(\d{1,9})$/.exec(request.url);
        if (request.method === "GET" && detail) {
          const kind = detail[1];
          const item = snapshot.collections[kind][Number(detail[2])];
          if (!item) { send(404, "Record not found"); return; }
          const payload = readItem(item, keys, kind);
          touch();
          json(payload);
          return;
        }
        const match = /^\/image\/(\d{1,9})$/.exec(request.url);
        if (request.method === "GET" && match) {
          const item = snapshot.collections.images[Number(match[1])];
          if (!item) { send(404, "Image not found"); return; }
          const image = readItem(item, keys, "images");
          const png = Buffer.from(image.imageB64, "base64");
          response.once("close", () => png.fill(0));
          response.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length });
          response.end(png, () => png.fill(0));
          touch();
          return;
        }
        send(404, "Not found");
      })().catch((error) => {
        onError("Gallery request failed; locking the reader.", error);
        if (!response.headersSent) send(500, "Gallery failed and was locked. Restart the reader.", undefined, close);
        else { response.destroy(); close(); }
      });
    });
  server.on("clientError", (_error, socket) => { socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"); });
  function touch() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(close, idleMs);
  }
  function close() {
    if (stopped) return closed;
    stopped = true;
    clearTimeout(idleTimer);
    clearTimeout(absoluteTimer);
    code = session = keys = null;
    for (const items of Object.values(snapshot.collections)) items.length = 0;
    for (const fd of snapshot.files) fs.closeSync(fd);
    snapshot.files.length = 0;
    server.close(() => finish());
    server.closeAllConnections();
    return closed;
  }
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    server.on("error", (error) => { onError("Gallery server failed; locking the reader.", error); close(); });
    origin = `http://127.0.0.1:${server.address().port}`;
    expiresAt = Date.now() + sessionMs;
    touch();
    absoluteTimer = setTimeout(close, sessionMs);
    return { url: origin, code, close, closed };
  } catch (error) {
    close();
    throw error;
  }
}

module.exports = { createGallery };
