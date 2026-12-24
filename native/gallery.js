"use strict";

const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { setImmediate: yieldToRequests } = require("node:timers/promises");
const { open, MAX_IMAGE_RECORD } = require("./crypto");
const { listArchives, checkArchiveTail, validateImage } = require("./archive");

const PAGE_SIZE = 12;
const IDLE_MS = 5 * 60 * 1000;
const SESSION_MS = 30 * 60 * 1000;

function readImage(record, keys) {
  const image = open(JSON.parse(record.toString("utf8")), keys, MAX_IMAGE_RECORD);
  if (image?.kind !== "image") throw new Error("Invalid image record type");
  return validateImage({ type: "image", image });
}

async function indexImages(directory, keys) {
  const files = [];
  const items = [];
  try {
    const archives = listArchives(directory, "images");
    if (!archives.length) throw new Error("No image archive exists");
    for (const { archivePath } of archives) {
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
        if (fs.readSync(fd, chunk, 0, chunk.length, position) !== chunk.length) throw new Error("Image archive changed while indexing");
        position += chunk.length;
        let start = 0;
        while (start < chunk.length) {
          const newline = chunk.indexOf(10, start);
          const end = newline === -1 ? chunk.length : newline;
          chunks.push(chunk.subarray(start, end));
          length += end - start;
          if (length > MAX_IMAGE_RECORD) throw new Error("Image archive record is too large");
          if (newline === -1) break;
          lineNumber++;
          const record = Buffer.concat(chunks, length);
          try {
            const image = readImage(record, keys);
            items.push({ id: items.length, fd, offset, length, timestamp: image.timestamp,
              url: image.url, title: image.title, width: image.width, height: image.height,
              site: new URL(image.url).hostname });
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
      if (offset !== size || length) throw new Error("Image archive changed while indexing");
    }
    return { files, items };
  } catch (error) {
    for (const fd of files) fs.closeSync(fd);
    throw error;
  }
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
  const snapshot = await indexImages(directory, keys);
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
          json({ token: session, idleMs, remainingMs: Math.max(0, expiresAt - Date.now()) });
          return;
        }
        if (!session || !equalToken(request.headers.authorization, `Bearer ${session}`)) { send(401, "Gallery locked"); return; }
        if (request.method === "POST" && request.url === "/lock") {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end('{"locked":true}', close);
          return;
        }
        if (request.method === "GET" && url.pathname === "/api/images") {
          const q = url.searchParams.get("q") || "";
          const sort = url.searchParams.get("sort") || "newest";
          const group = url.searchParams.get("group") || "none";
          const page = url.searchParams.get("page") || "0";
          if (q.length > 256 || !["newest", "oldest", "site"].includes(sort) || !["none", "site"].includes(group) ||
              !/^\d{1,9}$/.test(page) || [...url.searchParams.keys()].some((key) => !["q", "sort", "group", "page"].includes(key))) {
            send(400, "Invalid gallery query"); return;
          }
          const term = q.toLowerCase();
          const filtered = snapshot.items.filter((item) => item.url.toLowerCase().includes(term) || item.title.toLowerCase().includes(term));
          filtered.sort((a, b) => {
            const site = (group === "site" || sort === "site") ? a.site.localeCompare(b.site) : 0;
            return site || (sort === "oldest" ? Date.parse(a.timestamp) - Date.parse(b.timestamp) :
              Date.parse(b.timestamp) - Date.parse(a.timestamp)) || a.id - b.id;
          });
          const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
          const selectedPage = Math.min(Number(page), pages - 1);
          touch();
          json({ total: filtered.length, pages, page: selectedPage,
            items: filtered.slice(selectedPage * PAGE_SIZE, (selectedPage + 1) * PAGE_SIZE)
              .map(({ id, timestamp, url, title, width, height, site }) => ({ id, timestamp, url, title, width, height, site })) });
          return;
        }
        const match = /^\/image\/(\d{1,9})$/.exec(request.url);
        if (request.method === "GET" && match) {
          const item = snapshot.items[Number(match[1])];
          if (!item) { send(404, "Image not found"); return; }
          const record = Buffer.alloc(item.length);
          let png;
          try {
            if (fs.readSync(item.fd, record, 0, record.length, item.offset) !== record.length) throw new Error("Image archive changed");
            const image = readImage(record, keys);
            if (image.url !== item.url || image.timestamp !== item.timestamp || image.title !== item.title ||
                image.width !== item.width || image.height !== item.height) throw new Error("Image archive changed");
            png = Buffer.from(image.imageB64, "base64");
            response.once("close", () => png.fill(0));
            response.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length });
            response.end(png, () => png.fill(0));
            touch();
          } finally {
            record.fill(0);
          }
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
    snapshot.items.length = 0;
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
