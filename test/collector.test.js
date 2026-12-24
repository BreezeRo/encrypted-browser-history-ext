"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function collector({
  fail = false, stored = {}, storageFails = false, response, nativeError, statusResponse, statusError,
  deferVisits = false, deferStatus = false, fakeTimers = false, healthResponse, healthError,
  bookmarkStatusResponse, bookmarkStatusError, deferBookmarkStatus = false,
  clipStatusResponse, clipStatusError, deferClipStatus = false,
  imageStatusResponse, imageStatusError,
  tabs = [], queryError,
  frameResult = [{ frameId: 0, result: { url: "https://example.test/", text: "Selected" } }], frameError,
  viewportResult = { width: 100, height: 100, scrollX: 0, scrollY: 0, dpr: 1 },
  screenshotError, focused = true, noticeError,
  tab = { id: 1, url: "https://example.test/", title: "Example page", incognito: false }, tabError
} = {}) {
  let handler;
  let historyHandler;
  let managementHandler;
  let clipHandler;
  let installedHandler;
  let queriedWindow;
  let captures = 0;
  let drawArgs;
  let windowFocused = focused;
  const menus = [];
  const messages = [];
  const notices = [];
  const statusMessages = [];
  const bookmarkStatusCallbacks = [];
  const clipStatusCallbacks = [];
  const visitCallbacks = [];
  const statusCallbacks = [];
  const timers = [];
  const badges = [];
  const chrome = {
    storage: {
      local: {
        async get() { return stored; },
        async set(value) {
          if (storageFails) throw new Error("Storage write failed");
          Object.assign(stored, JSON.parse(JSON.stringify(value)));
        }
      }
    },
    webNavigation: {
      onCommitted: { addListener(fn) { handler = fn; } },
      onHistoryStateUpdated: { addListener(fn) { historyHandler = fn; } }
    },
    tabs: {
      async query(query) {
        queriedWindow = query.windowId;
        if (queryError) throw new Error(queryError);
        if (query.active) return [tab];
        return tabs;
      },
      async captureVisibleTab() {
        captures++;
        if (screenshotError) throw new Error(screenshotError);
        return "data:image/png;base64,AA==";
      },
      get(_id, callback) {
        if (tabError) chrome.runtime.lastError = { message: tabError };
        callback(tabError ? undefined : tab);
        delete chrome.runtime.lastError;
      }
    },
    windows: { async get() { return { focused: windowFocused }; } },
    runtime: {
      id: "test-extension",
      getURL(file) { return `chrome-extension://test-extension/${file}`; },
      onMessage: { addListener(fn) { managementHandler = fn; } },
      onInstalled: { addListener(fn) { installedHandler = fn; } },
      sendNativeMessage(host, message, callback) {
        if (message.type === "image-status") {
          if (imageStatusError) chrome.runtime.lastError = { message: imageStatusError };
          callback(imageStatusResponse !== undefined ? imageStatusResponse : {
            ok: true, archivePath: "C:\\Archives\\image-clips.jsonl", archiveExists: true, archiveId: "1:2:3"
          });
          delete chrome.runtime.lastError;
          return;
        }
        if (message.type === "clip-status") {
          if (deferClipStatus) {
            clipStatusCallbacks.push(callback);
            return;
          }
          if (clipStatusError) chrome.runtime.lastError = { message: clipStatusError };
          callback(clipStatusResponse !== undefined ? clipStatusResponse : {
            ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveExists: true, archiveId: "1:2:3"
          });
          delete chrome.runtime.lastError;
          return;
        }
        if (message.type === "bookmark-status") {
          if (deferBookmarkStatus) {
            bookmarkStatusCallbacks.push(callback);
            return;
          }
          if (bookmarkStatusError) chrome.runtime.lastError = { message: bookmarkStatusError };
          callback(bookmarkStatusResponse !== undefined ? bookmarkStatusResponse : {
            ok: true, archivePath: "C:\\Archives\\bookmarks.jsonl", archiveExists: true, archiveId: "1:6:7"
          });
          delete chrome.runtime.lastError;
          return;
        }
        if (message.type === "archive-status") {
          statusMessages.push(message);
          if (deferStatus) {
            statusCallbacks.push(callback);
            return;
          }
          if (statusError) chrome.runtime.lastError = { message: statusError };
          callback(statusResponse !== undefined ? statusResponse : {
            ok: true, archivePath: "C:\\Archives\\archive.jsonl", archiveExists: true, archiveId: "1:2:3"
          });
          delete chrome.runtime.lastError;
          return;
        }
        if (message.type === "health-check") {
          if (healthError) chrome.runtime.lastError = { message: healthError };
          callback(healthResponse !== undefined ? healthResponse : {
            ok: true, protocolVersion: 1,
            checks: ["crypto", "publicKeys", "archive", "lock"].map((id) => ({ id, ok: true }))
          });
          delete chrome.runtime.lastError;
          return;
        }
        messages.push({ host, message });
        if (deferVisits) {
          visitCallbacks.push(callback);
          return;
        }
        if (nativeError) chrome.runtime.lastError = { message: nativeError };
        callback(response !== undefined ? response :
          fail ? { ok: false, error: "Write failed for https://secret.test/?password=secret" } :
            message.type.startsWith("bookmark") ?
              { ok: true, bookmarksPath: "C:\\Archives\\bookmarks.jsonl", archiveId: "1:6:7", archiveCreated: false } :
              { ok: true, archivePath: "C:\\Archives\\archive.jsonl", archiveId: "1:2:3", archiveCreated: false });
        delete chrome.runtime.lastError;
      }
    },
    action: {
      setBadgeText(value) { badges.push(value.text); },
      setTitle() {}
    },
    contextMenus: {
      create(options, callback) { menus.push(options); callback(); },
      onClicked: { addListener(fn) { clipHandler = fn; } }
    },
    scripting: {
      async executeScript(options) {
        if (options.func?.name === "showCaptureNotice") {
          if (noticeError) throw new Error(noticeError);
          notices.push(options);
          return [{ frameId: 0 }];
        }
        if (frameError) throw new Error(frameError);
        if (options.files) return [{ frameId: 0, documentId: "document-1" }];
        if (options.func.toString().includes("devicePixelRatio")) {
          return [{ frameId: 0, documentId: "document-1", result: viewportResult }];
        }
        return frameResult;
      }
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "extension", "capture-notice.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(__dirname, "..", "extension", "collector.js"), "utf8"), {
    chrome,
    importScripts() {},
    console: { error() {}, warn() {} },
    Date,
    URL,
    TextEncoder,
    Uint8Array,
    crypto: { randomUUID: () => "image-token" },
    fetch: async () => ({ blob: async () => ({}) }),
    createImageBitmap: async () => ({ width: 200, height: 200, close() {} }),
    OffscreenCanvas: class {
      constructor(width, height) { this.width = width; this.height = height; }
      getContext() { return { drawImage: (...args) => { drawArgs = args.slice(1); } }; }
      async convertToBlob() {
        return { type: "image/png", size: 2, arrayBuffer: async () => Uint8Array.from([1, 2]).buffer };
      }
    },
    btoa: (value) => Buffer.from(value, "binary").toString("base64"),
    setTimeout: fakeTimers ? (callback, ms) => {
      const timer = { callback, ms, active: true };
      timers.push(timer);
      return timer;
    } : setTimeout,
    clearTimeout: fakeTimers ? (timer) => { timer.active = false; } : clearTimeout
  });
  const request = (message, page = "management.html") => new Promise((resolve) => managementHandler(message, {
    id: chrome.runtime.id,
    url: chrome.runtime.getURL(page)
  }, resolve));
  return {
    handler, historyHandler, clipHandler, installedHandler, menus, messages, notices, statusMessages, badges, stored, request, timers,
    queriedWindow: () => queriedWindow,
    setWindowFocused: (value) => { windowFocused = value; },
    captures: () => captures,
    drawArgs: () => drawArgs,
    replyVisit: (index, value) => visitCallbacks[index](value),
    replyStatus: (index, value) => statusCallbacks[index](value),
    replyBookmarkStatus: (index, value) => bookmarkStatusCallbacks[index](value),
    replyClipStatus: (index, value) => clipStatusCallbacks[index](value),
    expireTimers: () => {
      for (const timer of timers) {
        if (timer.active) {
          timer.active = false;
          timer.callback();
        }
      }
    },
    popupRequest: (message) => request(message, "popup.html"),
    imageRequest: (message, sender = {}) => new Promise((resolve) => managementHandler(message, {
      id: chrome.runtime.id, url: "https://example.test/", frameId: 0,
      documentId: "document-1", tab: { id: 1 }, ...sender
    }, resolve))
  };
}

test("sends top-level navigation events without requiring a live tab lookup", async () => {
  const normal = collector();
  const event = { frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" };
  normal.handler({ ...event, frameId: 1 });
  await new Promise(setImmediate);
  assert.equal(normal.messages.length, 0);
  normal.handler(event);
  await new Promise(setImmediate);
  assert.equal(normal.messages.length, 1);
  assert.equal(normal.messages[0].host, "com.edge_history_pq_archiver");
  assert.equal(normal.messages[0].message.visit.url, event.url);
  assert.equal(normal.messages[0].message.visit.timestamp, "1970-01-01T00:00:00.000Z");
  assert.equal(normal.messages[0].message.visit.transitionType, "link");
});

test("persists safe failure diagnostics across service worker restarts", async () => {
  const failed = collector({ fail: true });
  failed.handler({ frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
  await new Promise(setImmediate);
  assert.equal(failed.badges.at(-1), "!");
  const response = await failed.request({ type: "get-state" });
  assert.equal(response.logs[0].code, "archiveFailed");
  const persisted = JSON.stringify(failed.stored);
  assert.ok(!persisted.includes("secret"));
  assert.ok(!persisted.includes("example.test"));
  assert.ok(!persisted.includes("url"));
  const restarted = collector({ stored: failed.stored });
  const restored = await restarted.request({ type: "get-state" });
  assert.equal(restored.logs[0].code, "archiveFailed");
  assert.equal(restarted.badges.at(-1), "!");
  await restarted.request({ type: "clear-logs" });
  assert.equal(restarted.badges.at(-1), "");
  assert.equal(restarted.stored.management.logs.length, 0);
});

test("capture settings survive restart and pausing prevents native messages", async () => {
  const initial = collector();
  const paused = await initial.request({ type: "set-enabled", enabled: false });
  assert.equal(paused.captureEnabled, false);
  assert.equal(paused.logs[0].level, "warning");
  const restarted = collector({ stored: initial.stored });
  const event = { frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" };
  restarted.handler(event);
  await new Promise(setImmediate);
  assert.equal(restarted.messages.length, 0);
  assert.equal(restarted.badges.at(-1), "OFF");
  await restarted.request({ type: "set-enabled", enabled: true });
  restarted.handler(event);
  await new Promise(setImmediate);
  assert.equal(restarted.messages.length, 1);
});

test("concurrent failures retain only the latest 100 safe diagnostic entries", async () => {
  const failed = collector({ fail: true });
  for (let index = 0; index < 120; index++) {
    failed.handler({ frameId: 0, tabId: 1, timeStamp: index, url: "https://example.test/", transitionType: "link" });
  }
  await new Promise(setImmediate);
  const response = await failed.request({ type: "get-state" });
  assert.equal(response.logs.length, 100);
  assert.equal(failed.stored.management.logs.length, 100);
});

test("storage errors are reported and corrupt state stops capture", async () => {
  const failed = collector({ storageFails: true });
  const response = await failed.request({ type: "set-enabled", enabled: false });
  assert.equal(response.ok, false);
  assert.equal(failed.badges.at(-1), "!");
  const corrupted = collector({ stored: { management: { captureEnabled: "yes", logs: [] } } });
  corrupted.handler({ frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
  await new Promise(setImmediate);
  assert.equal(corrupted.messages.length, 0);
  assert.equal((await corrupted.request({ type: "get-state" })).ok, false);
});

test("historical tab inspection errors remain readable after updating the collector", async () => {
  const updated = collector({
    stored: { management: { captureEnabled: true, logs: [
      { timestamp: "2026-12-24T13:00:00.000Z", code: "tabUnavailable" }
    ] } }
  });
  const response = await updated.request({ type: "get-state" });
  assert.equal(response.ok, true);
  assert.equal(response.logs[0].code, "tabUnavailable");
  updated.handler({ frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
  await new Promise(setImmediate);
  assert.equal(updated.messages.length, 1);
  assert.equal(updated.stored.management.logs.length, 1);
});

test("counts concurrent successful confirmations and preserves the count across restart, settings, and log clearing", async () => {
  const initial = collector({ stored: { management: { captureEnabled: true, logs: [] } } });
  assert.equal((await initial.request({ type: "get-state" })).storedPageCount, 0);
  const event = { frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" };
  for (let index = 0; index < 20; index++) initial.handler(event);
  await new Promise(setImmediate);
  assert.equal((await initial.request({ type: "get-state" })).storedPageCount, 20);
  assert.equal(initial.stored.management.storedPageCount, 20);
  assert.equal(initial.stored.management.archivePath, "C:\\Archives\\archive.jsonl");
  assert.ok(!JSON.stringify(initial.stored).includes(event.url));
  const restarted = collector({ stored: initial.stored });
  assert.equal((await restarted.request({ type: "set-enabled", enabled: false })).storedPageCount, 20);
  restarted.handler(event);
  await new Promise(setImmediate);
  const cleared = await restarted.request({ type: "clear-logs" });
  assert.equal(cleared.storedPageCount, 20);
  assert.equal(cleared.archivePath, "C:\\Archives\\archive.jsonl");
});

test("does not count failed, missing, malformed, or disconnected host confirmations", async () => {
  for (const options of [
    { fail: true }, { response: null }, { response: { ok: "true" } }, { nativeError: "Host disconnected" }
  ]) {
    const failed = collector(options);
    failed.handler({ frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
    await new Promise(setImmediate);
    assert.equal((await failed.request({ type: "get-state" })).storedPageCount, 0);
  }
});

test("rejects corrupt counters and surfaces counter persistence failures", async () => {
  for (const field of ["storedPageCount", "storedBookmarkCount", "storedClipCount"]) {
    for (const count of [-1, 1.5, "2", null]) {
      const corrupted = collector({ stored: { management: { captureEnabled: true, [field]: count, logs: [] } } });
      assert.equal((await corrupted.request({ type: "get-state" })).ok, false);
    }
  }
  const failed = collector({ storageFails: true });
  failed.handler({ frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
  await new Promise(setImmediate);
  assert.equal(failed.messages.length, 1);
  assert.equal(failed.badges.at(-1), "!");
  assert.equal((await failed.request({ type: "get-state" })).ok, false);
});

test("timestamp setting persists and changes only future native requests without resetting other management state", async () => {
  const initial = collector();
  assert.equal((await initial.request({ type: "get-state" })).encryptTimestamps, true);
  const enabled = await initial.request({ type: "set-encrypt-timestamps", enabled: true });
  assert.equal(enabled.encryptTimestamps, true);
  const restarted = collector({ stored: initial.stored });
  const event = { frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" };
  restarted.handler(event);
  await new Promise(setImmediate);
  assert.equal(restarted.messages[0].message.type, "visit-private-timestamps");
  const disabled = await restarted.request({ type: "set-encrypt-timestamps", enabled: false });
  assert.equal(disabled.storedPageCount, 1);
  assert.equal(disabled.archivePath, "C:\\Archives\\archive.jsonl");
  assert.equal(disabled.encryptTimestamps, false);
  restarted.handler(event);
  await new Promise(setImmediate);
  assert.equal(restarted.messages[1].message.type, "visit");
  assert.equal((await restarted.request({ type: "clear-logs" })).encryptTimestamps, false);
});

test("does not downgrade timestamp-encrypted visits when an older native host rejects the request", async () => {
  const failed = collector({ response: { ok: false, error: "Invalid visit" } });
  await failed.request({ type: "set-encrypt-timestamps", enabled: true });
  failed.handler({ frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
  await new Promise(setImmediate);
  assert.equal(failed.messages.length, 1);
  assert.equal(failed.messages[0].message.type, "visit-private-timestamps");
  const response = await failed.request({ type: "get-state" });
  assert.equal(response.storedPageCount, 0);
  assert.ok(response.logs.some((entry) => entry.code === "archiveFailed"));
  const corrupted = collector({ stored: { management: { captureEnabled: true, encryptTimestamps: "true", logs: [] } } });
  assert.equal((await corrupted.request({ type: "get-state" })).ok, false);
});

test("confirmed missing archives reset the persistent count without changing settings or repeatedly logging", async () => {
  const stored = { management: {
    captureEnabled: false, encryptTimestamps: false, storedPageCount: 7,
    archivePath: "C:\\Archives\\archive.jsonl", archiveId: "1:2:3", logs: []
  } };
  const statusResponse = {
    ok: true, archivePath: "C:\\Archives\\archive.jsonl", archiveExists: false, archiveId: null
  };
  const missing = collector({ stored, statusResponse });
  const first = await missing.request({ type: "get-state" });
  assert.equal(first.storedPageCount, 0);
  assert.equal(first.captureEnabled, false);
  assert.equal(first.encryptTimestamps, false);
  assert.equal(first.logs[0].code, "archiveMissing");
  const restarted = collector({ stored, statusResponse });
  const second = await restarted.request({ type: "get-state" });
  assert.equal(second.storedPageCount, 0);
  assert.equal(second.logs.length, 1);
});

test("failed or malformed archive status checks never reset a stored count", async () => {
  for (const options of [
    { statusError: "Native host disconnected" },
    { statusResponse: { ok: false, error: "Access denied" } },
    { statusResponse: { ok: true, archiveExists: "false" } }
  ]) {
    const stored = { management: {
      captureEnabled: true, encryptTimestamps: true, storedPageCount: 7,
      archivePath: "C:\\Archives\\archive.jsonl", archiveId: "1:2:3", logs: []
    } };
    const failed = collector({ stored, ...options });
    const response = await failed.request({ type: "get-state" });
    assert.equal(response.ok, true);
    assert.equal(response.archiveCheck.ok, false);
    assert.equal(response.storedPageCount, 7);
    assert.equal(response.captureEnabled, true);
    assert.equal(stored.management.storedPageCount, 7);
  }
});

test("recreated archives start counting at one and later confirmations for that file do not reset again", async () => {
  const recreated = collector({
    stored: { management: {
      captureEnabled: true, storedPageCount: 50, archiveId: "1:2:3", logs: []
    } },
    response: { ok: true, archivePath: "C:\\Archives\\archive.jsonl", archiveId: "1:4:5", archiveCreated: true },
    statusResponse: { ok: true, archivePath: "C:\\Archives\\archive.jsonl", archiveExists: true, archiveId: "1:4:5" }
  });
  const event = { frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" };
  recreated.handler(event);
  await new Promise(setImmediate);
  assert.equal(recreated.stored.management.storedPageCount, 1);
  recreated.handler(event);
  await new Promise(setImmediate);
  assert.equal((await recreated.request({ type: "get-state" })).storedPageCount, 2);
  assert.equal(recreated.stored.management.logs.length, 1);
});

test("new and legacy-unset timestamp settings default on, but an explicitly saved false remains off", async () => {
  for (const stored of [{}, { management: { captureEnabled: true, logs: [] } }]) {
    const fresh = collector({ stored });
    assert.equal((await fresh.request({ type: "get-state" })).encryptTimestamps, true);
    fresh.handler({ frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
    await new Promise(setImmediate);
    assert.equal(fresh.messages[0].message.type, "visit-private-timestamps");
  }
  const explicit = collector({ stored: { management: { captureEnabled: true, encryptTimestamps: false, logs: [] } } });
  assert.equal((await explicit.request({ type: "get-state" })).encryptTimestamps, false);
});

test("captures top-level History API navigation without including subframes", async () => {
  const singlePage = collector();
  const event = { frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/route" };
  singlePage.historyHandler({ ...event, frameId: 1 });
  singlePage.historyHandler(event);
  await new Promise(setImmediate);
  assert.equal(singlePage.messages.length, 1);
  assert.equal(singlePage.messages[0].message.visit.transitionType, "history_state");
  assert.equal(singlePage.messages[0].message.visit.url, event.url);
});

test("native request timeout releases management updates, preserves the counter, and ignores late replies", async () => {
  const stored = { management: { captureEnabled: true, storedPageCount: 7, archiveId: "1:2:3", logs: [] } };
  const stalled = collector({ stored, deferStatus: true, fakeTimers: true });
  const pending = stalled.request({ type: "get-state" });
  await new Promise(setImmediate);
  assert.equal(stalled.timers[0].ms, 10000);
  stalled.expireTimers();
  const result = await pending;
  assert.equal(result.archiveCheck.ok, false);
  assert.match(result.archiveCheck.error, /timed out/);
  stalled.replyStatus(0, { ok: true, archiveExists: false, archiveId: null, archivePath: "C:\\Archives\\archive.jsonl" });
  const paused = await stalled.request({ type: "set-enabled", enabled: false });
  assert.equal(paused.storedPageCount, 7);
  assert.equal(paused.captureEnabled, false);
});

test("visit timeouts log uncertainty, do not retry, and do not count a late acknowledgment", async () => {
  const stalled = collector({ deferVisits: true, fakeTimers: true });
  stalled.handler({ frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
  await new Promise(setImmediate);
  stalled.expireTimers();
  await new Promise(setImmediate);
  stalled.replyVisit(0, { ok: true, archiveId: "1:2:3", archiveCreated: true });
  const response = await stalled.request({ type: "get-state" });
  assert.equal(response.storedPageCount, 0);
  assert.ok(response.logs.some((entry) => entry.code === "nativeTimeout"));
  assert.equal(stalled.messages.length, 1);
});

test("late acknowledgments for replaced or missing files cannot revert current archive identity or count", async () => {
  const changed = collector({
    stored: { management: { captureEnabled: true, storedPageCount: 7, archiveId: "1:2:3", logs: [] } },
    deferVisits: true,
    statusResponse: { ok: true, archiveExists: true, archiveId: "1:4:5", archivePath: "C:\\Archives\\archive.jsonl" }
  });
  const event = { frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" };
  changed.handler(event);
  changed.handler(event);
  await new Promise(setImmediate);
  await changed.request({ type: "get-state" });
  changed.replyVisit(1, { ok: true, archiveId: "1:4:5", archiveCreated: true });
  await new Promise(setImmediate);
  changed.replyVisit(0, { ok: true, archiveId: "1:2:3", archiveCreated: false });
  await new Promise(setImmediate);
  assert.equal(changed.stored.management.archiveId, "1:4:5");
  assert.equal(changed.stored.management.storedPageCount, 1);
  assert.ok(changed.stored.management.logs.some((entry) => entry.code === "staleAcknowledgment"));
  const deleted = collector({
    stored: { management: { captureEnabled: true, storedPageCount: 7, archiveId: "1:2:3", logs: [] } },
    deferVisits: true,
    statusResponse: { ok: true, archiveExists: false, archiveId: null, archivePath: "C:\\Archives\\archive.jsonl" }
  });
  deleted.handler(event);
  await new Promise(setImmediate);
  await deleted.request({ type: "get-state" });
  deleted.replyVisit(0, { ok: true, archiveId: "1:2:3", archiveCreated: false });
  await new Promise(setImmediate);
  assert.equal(deleted.stored.management.archiveId, null);
  assert.equal(deleted.stored.management.storedPageCount, 0);
  assert.ok(deleted.stored.management.logs.some((entry) => entry.code === "staleAcknowledgment"));
});

test("structured native failures are actionable while raw host messages never enter storage", async () => {
  const failed = collector({ response: {
    ok: false, errorCode: "archiveDiskFull", error: "ENOSPC writing https://secret.test/"
  } });
  failed.handler({ frameId: 0, tabId: 1, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
  await new Promise(setImmediate);
  const state = await failed.request({ type: "get-state" });
  assert.equal(state.logs[0].code, "archiveDiskFull");
  assert.ok(!JSON.stringify(failed.stored).includes("secret.test"));
});

test("health checks report safe per-check results and installation errors without disabling settings", async () => {
  const healthy = collector();
  assert.equal((await healthy.request({ type: "health-check" })).healthCheck.ok, true);
  const invalidKeys = collector({ healthResponse: {
    ok: true, protocolVersion: 1,
    checks: ["crypto", "publicKeys", "archive", "lock"].map((id) =>
      id === "publicKeys" ? { id, ok: false, errorCode: "publicKeysInvalid" } : { id, ok: true })
  } });
  const failed = await invalidKeys.request({ type: "health-check" });
  assert.equal(failed.ok, true);
  assert.equal(failed.healthCheck.ok, false);
  assert.ok(failed.logs.some((entry) => entry.code === "publicKeysInvalid"));
  const missing = collector({ healthError: "Specified native messaging host not found." });
  const result = await missing.request({ type: "health-check" });
  assert.equal(result.healthCheck.ok, false);
  assert.match(result.healthCheck.checks[0].message, /not registered/);
  assert.equal((await missing.request({ type: "set-enabled", enabled: false })).captureEnabled, false);
});

test("popup saves encrypted bookmarks while paused without modifying the history counter or persisting plaintext", async () => {
  const stored = { management: {
    captureEnabled: false, encryptTimestamps: true, storedPageCount: 7, archiveId: "1:2:3", logs: []
  } };
  const instance = collector({ stored });
  const settings = await instance.popupRequest({ type: "get-popup-state" });
  assert.equal(settings.captureEnabled, false);
  assert.equal(settings.storedBookmarkCount, 0);
  const response = await instance.popupRequest({
    type: "save-bookmark", tabId: 1, url: "https://example.test/", title: "My private favorite"
  });
  assert.equal(response.ok, true);
  assert.equal(response.bookmarksPath, "C:\\Archives\\bookmarks.jsonl");
  assert.equal(response.storedBookmarkCount, 1);
  assert.equal(stored.management.storedBookmarkCount, 1);
  assert.equal(stored.management.bookmarksId, "1:6:7");
  assert.equal(instance.messages[0].message.type, "bookmark-private-timestamps");
  assert.equal(instance.messages[0].message.bookmark.title, "My private favorite");
  assert.equal(stored.management.storedPageCount, 7);
  assert.equal(stored.management.archiveId, "1:2:3");
  assert.ok(!JSON.stringify(stored).includes("private favorite"));
  assert.ok(!JSON.stringify(stored).includes("example.test"));
});

test("bookmark requests reject unavailable, InPrivate, unsupported, changed, and oversized pages without a native write", async () => {
  const request = { type: "save-bookmark", tabId: 1, url: "https://example.test/", title: "Title" };
  for (const [options, message] of [
    [{ tabError: "No tab with id: 1" }, request],
    [{ tab: { incognito: true, url: request.url } }, request],
    [{ tab: { incognito: false, url: "edge://settings/" } }, request],
    [{ tab: { incognito: false, url: "https://example.test/changed" } }, request],
    [{}, { ...request, title: "x".repeat(1025) }]
  ]) {
    const instance = collector(options);
    assert.equal((await instance.popupRequest(message)).ok, false);
    assert.equal(instance.messages.length, 0);
  }
  const instance = collector();
  assert.equal((await instance.request(request)).ok, false);
  assert.equal(instance.messages.length, 0);
});

test("bookmark timeouts report uncertain completion and never retry or increment history counts", async () => {
  const instance = collector({ deferVisits: true, fakeTimers: true });
  const pending = instance.popupRequest({
    type: "save-bookmark", tabId: 1, url: "https://example.test/", title: "Private title"
  });
  await new Promise(setImmediate);
  instance.expireTimers();
  const response = await pending;
  assert.equal(response.ok, false);
  assert.equal(response.uncertain, true);
  instance.replyVisit(0, { ok: true, bookmarksPath: "C:\\Archives\\bookmarks.jsonl" });
  await new Promise(setImmediate);
  assert.equal(instance.messages.length, 1);
  assert.equal(instance.stored.management.storedPageCount, 0);
  assert.equal(instance.stored.management.storedBookmarkCount, 0);
  assert.ok(instance.stored.management.logs.some((entry) => entry.code === "nativeTimeout"));
  assert.ok(!JSON.stringify(instance.stored).includes("Private title"));
});

test("bookmark counts survive concurrent saves, restarts, settings changes, and clearing logs", async () => {
  const instance = collector({ deferVisits: true });
  const message = { type: "save-bookmark", tabId: 1, url: "https://example.test/", title: "Favorite" };
  const pending = [instance.popupRequest(message), instance.popupRequest(message)];
  await new Promise(setImmediate);
  const confirmation = { ok: true, bookmarksPath: "C:\\Archives\\bookmarks.jsonl", archiveId: "1:6:7", archiveCreated: false };
  instance.replyVisit(1, confirmation);
  instance.replyVisit(0, confirmation);
  assert.ok((await Promise.all(pending)).every((response) => response.ok));
  assert.equal(instance.stored.management.storedBookmarkCount, 2);
  const restarted = collector({ stored: instance.stored });
  assert.equal((await restarted.popupRequest({ type: "get-popup-state" })).storedBookmarkCount, 2);
  await restarted.request({ type: "set-enabled", enabled: false });
  await restarted.request({ type: "set-encrypt-timestamps", enabled: false });
  const cleared = await restarted.request({ type: "clear-logs" });
  assert.equal(cleared.storedBookmarkCount, 2);
  assert.equal(cleared.storedPageCount, 0);
  assert.equal(cleared.bookmarksPath, confirmation.bookmarksPath);
});

test("missing or replaced bookmark files reset only their own count in popup and management", async () => {
  for (const archiveId of [null, "1:8:9"]) {
    for (const popup of [false, true]) {
      const stored = { management: {
        captureEnabled: true, storedPageCount: 7, archiveId: "1:2:3",
        storedBookmarkCount: 5, bookmarksId: "1:6:7", logs: []
      } };
      const instance = collector({ stored, bookmarkStatusResponse: {
        ok: true, archivePath: "C:\\Archives\\bookmarks.jsonl", archiveExists: archiveId !== null, archiveId
      } });
      const request = popup ? () => instance.popupRequest({ type: "get-popup-state" }) :
        () => instance.request({ type: "get-state" });
      const response = await request();
      assert.equal(response.storedBookmarkCount, 0);
      assert.equal(response.bookmarksCheck.ok, true);
      assert.equal(stored.management.storedPageCount, 7);
      assert.equal(stored.management.bookmarksId, archiveId);
      assert.equal(stored.management.logs[0].code, archiveId === null ? "bookmarksMissing" : "bookmarksRecreated");
      await request();
      assert.equal(stored.management.logs.length, 1);
    }
  }
});

test("failed bookmark status checks preserve counts and expose errors without blocking settings", async () => {
  for (const options of [
    { bookmarkStatusError: "Specified native messaging host not found." },
    { bookmarkStatusResponse: { ok: false, errorCode: "archivePermissionDenied", error: "secret" } },
    { bookmarkStatusResponse: { ok: true, archiveExists: false } }
  ]) {
    const stored = { management: {
      captureEnabled: true, storedPageCount: 7, archiveId: "1:2:3",
      storedBookmarkCount: 5, bookmarksId: "1:6:7", logs: []
    } };
    const instance = collector({ stored, ...options });
    const popup = await instance.popupRequest({ type: "get-popup-state" });
    assert.equal(popup.ok, true);
    assert.equal(popup.storedBookmarkCount, 5);
    assert.equal(popup.bookmarksCheck.ok, false);
    const management = await instance.request({ type: "get-state" });
    assert.equal(management.storedPageCount, 7);
    assert.equal(management.storedBookmarkCount, 5);
    assert.equal(management.bookmarksCheck.ok, false);
    assert.equal((await instance.request({ type: "set-enabled", enabled: false })).ok, true);
    assert.ok(!JSON.stringify(stored).includes("secret"));
  }
});

test("bookmark status timeouts preserve counts and ignore late missing-file replies", async () => {
  const stored = { management: {
    captureEnabled: true, storedBookmarkCount: 5, bookmarksId: "1:6:7", logs: []
  } };
  const instance = collector({ stored, deferBookmarkStatus: true, fakeTimers: true });
  const pending = instance.popupRequest({ type: "get-popup-state" });
  await new Promise(setImmediate);
  instance.expireTimers();
  const response = await pending;
  assert.equal(response.bookmarksCheck.ok, false);
  assert.equal(response.storedBookmarkCount, 5);
  instance.replyBookmarkStatus(0, {
    ok: true, archivePath: "C:\\Archives\\bookmarks.jsonl", archiveExists: false, archiveId: null
  });
  await new Promise(setImmediate);
  assert.equal(stored.management.storedBookmarkCount, 5);
  assert.equal(stored.management.bookmarksId, "1:6:7");
});

test("recreated bookmark acknowledgments start at one and older acknowledgments cannot revert the counter", async () => {
  const stored = { management: {
    captureEnabled: true, storedPageCount: 7, archiveId: "1:2:3",
    storedBookmarkCount: 5, bookmarksId: "1:6:7", logs: []
  } };
  const instance = collector({ stored, deferVisits: true, bookmarkStatusResponse: {
    ok: true, archivePath: "C:\\Archives\\bookmarks.jsonl", archiveExists: true, archiveId: "1:8:9"
  } });
  const message = { type: "save-bookmark", tabId: 1, url: "https://example.test/", title: "Favorite" };
  const older = instance.popupRequest(message);
  const newer = instance.popupRequest(message);
  await new Promise(setImmediate);
  instance.replyVisit(1, { ok: true, bookmarksPath: "C:\\Archives\\bookmarks.jsonl", archiveId: "1:8:9", archiveCreated: true });
  assert.equal((await newer).storedBookmarkCount, 1);
  instance.replyVisit(0, { ok: true, bookmarksPath: "C:\\Archives\\bookmarks.jsonl", archiveId: "1:6:7", archiveCreated: false });
  const rejected = await older;
  assert.equal(rejected.ok, false);
  assert.equal(rejected.uncertain, true);
  assert.equal(stored.management.storedBookmarkCount, 1);
  assert.equal(stored.management.bookmarksId, "1:8:9");
  assert.equal(stored.management.storedPageCount, 7);
  assert.equal(stored.management.logs.filter((entry) => entry.code === "staleAcknowledgment").length, 1);
  const deleted = collector({ deferVisits: true, bookmarkStatusResponse: {
    ok: true, archivePath: "C:\\Archives\\bookmarks.jsonl", archiveExists: false, archiveId: null
  } });
  const pending = deleted.popupRequest(message);
  await new Promise(setImmediate);
  deleted.replyVisit(0, { ok: true, bookmarksPath: "C:\\Archives\\bookmarks.jsonl", archiveId: "1:6:7", archiveCreated: true });
  const missing = await pending;
  assert.equal(missing.ok, false);
  assert.equal(missing.uncertain, true);
  assert.equal(deleted.stored.management.storedBookmarkCount, 0);
  assert.equal(deleted.stored.management.bookmarksId, null);
});

test("unconfirmed or unpersisted bookmark appends do not increment counts or encourage duplicate retries", async () => {
  for (const response of [
    { ok: false, errorCode: "archiveDiskFull" },
    { ok: true, bookmarksPath: "C:\\Archives\\bookmarks.jsonl" }
  ]) {
    const instance = collector({ response });
    const result = await instance.popupRequest({
      type: "save-bookmark", tabId: 1, url: "https://example.test/", title: "Favorite"
    });
    assert.equal(result.ok, false);
    assert.equal(result.uncertain, response.ok);
    await new Promise(setImmediate);
    assert.equal(instance.stored.management.storedBookmarkCount, 0);
  }
  const stored = { management: {
    captureEnabled: true, storedBookmarkCount: 5, bookmarksId: "1:6:7", logs: []
  } };
  const instance = collector({ stored, storageFails: true });
  const result = await instance.popupRequest({
    type: "save-bookmark", tabId: 1, url: "https://example.test/", title: "Favorite"
  });
  assert.equal(result.ok, false);
  assert.equal(result.uncertain, true);
  assert.match(result.error, /bookmark was appended/);
  assert.equal(stored.management.storedBookmarkCount, 5);
  assert.equal(instance.messages.length, 1);
});

test("domain exclusions normalize, persist, and skip history including subdomains but not lookalike domains or manual saves", async () => {
  const instance = collector();
  const settings = await instance.request({ type: "set-exclusions", domains: [" EXAMPLE.test. ", "example.test", "bücher.example"] });
  assert.deepEqual(Array.from(settings.exclusionDomains), ["example.test", "xn--bcher-kva.example"]);
  const restarted = collector({ stored: instance.stored });
  for (const url of ["https://example.test/", "https://deep.sub.example.test/path", "https://EXAMPLE.test./", "https://bücher.example/"]) {
    restarted.handler({ frameId: 0, timeStamp: 0, url, transitionType: "link" });
    restarted.historyHandler({ frameId: 0, timeStamp: 0, url });
  }
  await new Promise(setImmediate);
  assert.equal(restarted.messages.length, 0);
  restarted.handler({ frameId: 0, timeStamp: 0, url: "https://example.test.evil.test/", transitionType: "link" });
  await new Promise(setImmediate);
  assert.equal(restarted.messages.length, 1);
  assert.equal((await restarted.popupRequest({ type: "save-bookmark", tabId: 1, url: "https://example.test/", title: "Manual" })).ok, true);
});

test("invalid exclusion rules leave old settings intact and corrupt saved rules stop capture", async () => {
  const instance = collector();
  await instance.request({ type: "set-exclusions", domains: ["example.test"] });
  for (const domains of [["https://example.test"], ["*.example.test"], ["example.test/path"], ["example.test:443"], ["a..test"], Array(101).fill("test"), null]) {
    const result = await instance.request({ type: "set-exclusions", domains });
    assert.equal(result.ok, false);
    assert.match(result.error, /domain names/);
    assert.deepEqual(instance.stored.management.exclusionDomains, ["example.test"]);
  }
  const corrupt = collector({ stored: { management: { captureEnabled: true, exclusionDomains: ["https://secret.test"], logs: [] } } });
  corrupt.handler({ frameId: 0, timeStamp: 0, url: "https://example.test/", transitionType: "link" });
  await new Promise(setImmediate);
  assert.equal(corrupt.messages.length, 0);
  assert.equal((await corrupt.request({ type: "get-state" })).ok, false);
});

test("window snapshots preserve tab order and pinning, skip ineligible tabs, and ignore history exclusions and pause", async () => {
  const instance = collector({ tabs: [
    { url: "https://example.test/two", title: "Private title two", index: 3, pinned: false, incognito: false },
    { url: "edge://settings/", index: 0, incognito: false },
    { url: "https://inprivate.test/", title: "Excluded private tab", index: 1, incognito: true },
    { url: "https://example.test/one", title: "Private title one", index: 2, pinned: true, incognito: false }
  ] });
  await instance.request({ type: "set-enabled", enabled: false });
  await instance.request({ type: "set-exclusions", domains: ["example.test"] });
  const response = await instance.popupRequest({ type: "save-session", windowId: 9 });
  assert.equal(response.ok, true);
  assert.equal(response.tabCount, 2);
  assert.equal(response.skippedTabCount, 2);
  assert.equal(instance.queriedWindow(), 9);
  const message = instance.messages[0].message;
  assert.equal(message.type, "session-private-timestamps");
  assert.deepEqual(Array.from(message.session.tabs, (tab) => tab.index), [2, 3]);
  assert.equal(message.session.tabs[0].pinned, true);
  assert.equal(instance.stored.management.storedPageCount, 0);
  assert.equal(instance.stored.management.storedBookmarkCount, 0);
  assert.ok(!JSON.stringify(instance.stored).includes("Private title"));
  assert.ok(!JSON.stringify(instance.stored).includes("inprivate.test"));
  assert.ok(instance.stored.management.logs.some((entry) => entry.code === "sessionSaved"));
});

test("session query failures, empty windows, excessive tab counts, and timeouts never claim a save or retry", async () => {
  for (const options of [
    { queryError: "Window unavailable" }, {},
    { tabs: Array.from({ length: 201 }, (_, index) => ({ url: "https://example.test/", index, incognito: false })) }
  ]) {
    const instance = collector(options);
    const response = await instance.popupRequest({ type: "save-session", windowId: 9 });
    assert.equal(response.ok, false);
    assert.equal(instance.messages.length, 0);
  }
  const instance = collector({ tabs: [{ url: "https://example.test/", title: "Title", index: 0, incognito: false }], deferVisits: true, fakeTimers: true });
  const pending = instance.popupRequest({ type: "save-session", windowId: 9 });
  await new Promise(setImmediate);
  instance.expireTimers();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.uncertain, true);
  instance.replyVisit(0, { ok: true, archivePath: "C:\\Archives\\sessions.jsonl", archiveId: "1:9:10", archiveCreated: true });
  await new Promise(setImmediate);
  assert.equal(instance.messages.length, 1);
  assert.ok(!instance.stored.management.logs.some((entry) => entry.code === "sessionSaved"));
});

test("selected-text menu saves encrypted frame clips while paused and excluded without persisting text or URLs", async () => {
  const instance = collector({ frameResult: [{ frameId: 2, documentId: "selected-document",
    result: { url: "https://frame.test/selected", text: "  Private selected text  " } }] });
  instance.installedHandler();
  assert.equal(instance.menus[0].contexts[0], "selection");
  await instance.request({ type: "set-enabled", enabled: false });
  await instance.request({ type: "set-exclusions", domains: ["example.test"] });
  instance.clipHandler({
    menuItemId: "save-encrypted-clip", selectionText: "  Private selected text  ",
    pageUrl: "https://example.test/", frameUrl: "https://frame.test/selected", frameId: 2
  }, { id: 1, incognito: false });
  await new Promise(setImmediate);
  const message = instance.messages[0].message;
  assert.equal(message.type, "clip-private-timestamps");
  assert.equal(message.clip.text, "  Private selected text  ");
  assert.equal(message.clip.url, "https://frame.test/selected");
  assert.equal(message.clip.pageUrl, "https://example.test/");
  assert.equal(instance.stored.management.storedClipCount, 1);
  assert.ok(instance.stored.management.logs.some((entry) => entry.code === "clipSaved"));
  assert.ok(!JSON.stringify(instance.stored).includes("Private selected text"));
  assert.ok(!JSON.stringify(instance.stored).includes("frame.test"));
  assert.equal(instance.notices.length, 1);
  assert.deepEqual(Array.from(instance.notices[0].target.documentIds), ["selected-document"]);
  assert.deepEqual(Array.from(instance.notices[0].args), ["Encrypted text clip saved."]);
});

test("text clip notices require a confirmed save, and notice failures do not undo or retry it", async () => {
  const info = { menuItemId: "save-encrypted-clip", selectionText: "Selected",
    pageUrl: "https://example.test/", frameUrl: "https://example.test/", frameId: 0 };
  const pending = collector({ deferVisits: true, fakeTimers: true });
  pending.clipHandler(info, { id: 1 });
  await new Promise(setImmediate);
  assert.equal(pending.notices.length, 0);
  pending.replyVisit(0, { ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveId: "1:2:3", archiveCreated: false });
  await new Promise(setImmediate);
  assert.equal(pending.notices.length, 1);
  for (const response of [{ ok: false, errorCode: "archiveDiskFull" }, { ok: true }]) {
    const failed = collector({ response });
    failed.clipHandler(info, { id: 1 });
    await new Promise(setImmediate);
    assert.equal(failed.notices.length, 0);
  }
  const timeout = collector({ deferVisits: true, fakeTimers: true });
  timeout.clipHandler(info, { id: 1 });
  await new Promise(setImmediate);
  timeout.expireTimers();
  await new Promise(setImmediate);
  assert.equal(timeout.notices.length, 0);

  const denied = collector({ noticeError: "The document navigated away" });
  denied.clipHandler(info, { id: 1 });
  await new Promise(setImmediate);
  assert.equal(denied.stored.management.storedClipCount, 1);
  assert.equal(denied.messages.length, 1);
  assert.ok(denied.stored.management.logs.some((entry) => entry.code === "clipSaved"));
  assert.ok(denied.stored.management.logs.some((entry) => entry.code === "clipNoticeUnavailable"));
  assert.ok(!denied.stored.management.logs.some((entry) => entry.code === "clipCountUnavailable"));
});

test("clip counts migrate from older state and persist across concurrent saves, restart, settings, and clearing logs", async () => {
  const stored = { management: { captureEnabled: true, storedPageCount: 7, storedBookmarkCount: 4, logs: [] } };
  const instance = collector({ stored, deferVisits: true });
  const before = await instance.request({ type: "set-enabled", enabled: false });
  assert.equal(before.storedClipCount, 0);
  const info = { menuItemId: "save-encrypted-clip", selectionText: "Selected", pageUrl: "https://example.test/", frameUrl: "https://example.test/", frameId: 0 };
  instance.clipHandler(info, { id: 1 });
  instance.clipHandler(info, { id: 1 });
  await new Promise(setImmediate);
  const confirmation = { ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveId: "1:2:3", archiveCreated: false };
  instance.replyVisit(1, confirmation);
  instance.replyVisit(0, confirmation);
  await new Promise(setImmediate);
  assert.equal(stored.management.storedClipCount, 2);
  const restarted = collector({ stored });
  assert.equal((await restarted.request({ type: "get-state" })).storedClipCount, 2);
  await restarted.request({ type: "set-encrypt-timestamps", enabled: false });
  const cleared = await restarted.request({ type: "clear-logs" });
  assert.equal(cleared.storedClipCount, 2);
  assert.equal(cleared.storedPageCount, 7);
  assert.equal(cleared.storedBookmarkCount, 4);
  assert.equal(cleared.clipsPath, confirmation.archivePath);
  assert.ok(!JSON.stringify(stored).includes("Selected"));
  assert.ok(!JSON.stringify(stored).includes("example.test"));
});

test("missing and replaced clip segments reset only clip counts; unavailable status preserves them", async () => {
  for (const [status, error, expected, code] of [
    [{ ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveExists: false, archiveId: null }, undefined, 0, "clipsMissing"],
    [{ ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveExists: true, archiveId: "1:8:9" }, undefined, 0, "clipsRecreated"],
    [{ ok: false, errorCode: "archivePermissionDenied" }, undefined, 5, null],
    [{ ok: true, archiveExists: false }, undefined, 5, null],
    [undefined, "Native host not available", 5, null]
  ]) {
    const stored = { management: {
      captureEnabled: true, storedPageCount: 7, storedBookmarkCount: 4,
      storedClipCount: 5, clipsId: "1:2:3", logs: []
    } };
    const instance = collector({ stored, clipStatusResponse: status, clipStatusError: error });
    const result = await instance.request({ type: "get-state" });
    assert.equal(result.storedClipCount, expected);
    assert.equal(result.storedPageCount, 7);
    assert.equal(result.storedBookmarkCount, 4);
    assert.equal(result.clipsCheck.ok, code !== null);
    if (code) assert.ok(stored.management.logs.some((entry) => entry.code === code));
    else assert.equal(stored.management.clipsId, "1:2:3");
  }
});

test("clip counts survive rotation and delayed retained confirmations but reject stale removed segments", async () => {
  const stored = { management: { captureEnabled: true, storedClipCount: 5, clipsId: "1:2:3", logs: [] } };
  const instance = collector({ stored, deferVisits: true, clipStatusResponse: {
    ok: true, archivePath: "C:\\Archives\\clips.000001.jsonl", archiveExists: true,
    archiveId: "1:8:9", archiveIds: ["1:2:3", "1:8:9"], archiveGap: false
  } });
  const info = { menuItemId: "save-encrypted-clip", selectionText: "Selected", pageUrl: "https://example.test/", frameUrl: "https://example.test/", frameId: 0 };
  instance.clipHandler(info, { id: 1 });
  instance.clipHandler(info, { id: 1 });
  await new Promise(setImmediate);
  instance.replyVisit(1, { ok: true, archivePath: "C:\\Archives\\clips.000001.jsonl", archiveId: "1:8:9", archiveCreated: true });
  await new Promise(setImmediate);
  instance.replyVisit(0, { ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveId: "1:2:3", archiveCreated: false });
  await new Promise(setImmediate);
  assert.equal(stored.management.storedClipCount, 7);
  assert.equal(stored.management.clipsPath, "C:\\Archives\\clips.000001.jsonl");
  assert.deepEqual(stored.management.clipsIds, ["1:2:3", "1:8:9"]);

  const stale = collector({ stored: { management: { captureEnabled: true, storedClipCount: 3, clipsId: "1:8:9", logs: [] } },
    deferVisits: true, clipStatusResponse: { ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveExists: true, archiveId: "1:8:9" } });
  stale.clipHandler(info, { id: 1 });
  await new Promise(setImmediate);
  stale.replyVisit(0, { ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveId: "1:2:3", archiveCreated: false });
  await new Promise(setImmediate);
  assert.equal(stale.stored.management.storedClipCount, 3);
  assert.ok(stale.stored.management.logs.some((entry) => entry.code === "clipCountUnavailable"));
  assert.ok(!stale.stored.management.logs.some((entry) => entry.code === "clipSaved"));
  assert.equal(stale.badges.at(-1), "!");
});

test("clip timeouts and unconfirmed or unpersisted appends do not increment the count", async () => {
  const info = { menuItemId: "save-encrypted-clip", selectionText: "Selected", pageUrl: "https://example.test/", frameUrl: "https://example.test/", frameId: 0 };
  for (const response of [{ ok: false, errorCode: "archiveDiskFull" }, { ok: true }]) {
    const instance = collector({ response });
    instance.clipHandler(info, { id: 1 });
    await new Promise(setImmediate);
    assert.equal(instance.stored.management.storedClipCount, 0);
    assert.ok(!instance.stored.management.logs.some((entry) => entry.code === "clipSaved"));
  }
  const stored = { management: { captureEnabled: true, storedClipCount: 5, clipsId: "1:2:3", logs: [] } };
  const failure = collector({ stored, storageFails: true });
  failure.clipHandler(info, { id: 1 });
  await new Promise(setImmediate);
  assert.equal(stored.management.storedClipCount, 5);
  assert.equal(failure.badges.at(-1), "!");
  const timeout = collector({ deferVisits: true, fakeTimers: true });
  timeout.clipHandler(info, { id: 1 });
  await new Promise(setImmediate);
  timeout.expireTimers();
  await new Promise(setImmediate);
  timeout.replyVisit(0, { ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveId: "1:2:3", archiveCreated: true });
  await new Promise(setImmediate);
  assert.equal(timeout.stored.management.storedClipCount, 0);
  assert.ok(timeout.stored.management.logs.some((entry) => entry.code === "nativeTimeout"));
});

test("a clip status timeout preserves its count and ignores a late missing-file response", async () => {
  const stored = { management: { captureEnabled: true, storedClipCount: 5, clipsId: "1:2:3", logs: [] } };
  const instance = collector({ stored, deferClipStatus: true, fakeTimers: true });
  const pending = instance.request({ type: "get-state" });
  await new Promise(setImmediate);
  instance.expireTimers();
  const result = await pending;
  assert.equal(result.clipsCheck.ok, false);
  assert.equal(result.storedClipCount, 5);
  instance.replyClipStatus(0, { ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveExists: false, archiveId: null });
  await new Promise(setImmediate);
  assert.equal(stored.management.storedClipCount, 5);
  assert.equal(stored.management.clipsId, "1:2:3");
});

test("image selection captures only the requested viewport rectangle and persists a separate count", async () => {
  const tab = { id: 1, windowId: 7, active: true, url: "https://example.test/", title: "Private image", incognito: false };
  const stored = { management: { captureEnabled: false, storedPageCount: 2, storedClipCount: 4, logs: [] } };
  const instance = collector({ stored, tab, fakeTimers: true });
  assert.equal((await instance.popupRequest({ type: "start-image-crop", tabId: 1, windowId: 7, url: tab.url })).ok, true);
  const registered = await instance.imageRequest({ type: "image-crop-register" });
  assert.equal(registered.ok, true);
  const result = await instance.imageRequest({ type: "image-crop-complete", token: registered.token, selection: {
    x: 10, y: 20, width: 30, height: 40,
    viewport: { width: 100, height: 100, scrollX: 0, scrollY: 0, dpr: 1 }
  } });
  assert.equal(result.ok, true);
  assert.equal(instance.captures(), 1);
  assert.deepEqual(instance.drawArgs(), [20, 40, 60, 80, 0, 0, 60, 80]);
  const sent = instance.messages[0].message;
  assert.equal(sent.type, "image-private-timestamps");
  assert.equal(sent.image.width, 60);
  assert.equal(sent.image.height, 80);
  assert.equal(sent.image.imageB64, "AQI=");
  assert.equal(stored.management.storedImageCount, 1);
  assert.equal(stored.management.storedClipCount, 4);
  assert.equal(stored.management.storedPageCount, 2);
  assert.ok(stored.management.logs.some((entry) => entry.code === "imageSaved"));
  assert.ok(!JSON.stringify(stored).includes("Private image"));
  assert.ok(!JSON.stringify(stored).includes("AQI="));
  assert.equal((await instance.imageRequest({ type: "image-crop-complete", token: registered.token, selection: null })).ok, false);
  const restarted = collector({ stored, tab });
  assert.equal((await restarted.request({ type: "get-state" })).storedImageCount, 1);
  assert.equal((await restarted.request({ type: "clear-logs" })).storedImageCount, 1);
});

test("image context menu starts the existing drag crop while paused and excluded", async () => {
  const tab = { id: 1, windowId: 7, active: true, url: "https://example.test/", title: "Image page", incognito: false };
  const instance = collector({ tab, fakeTimers: true });
  instance.installedHandler();
  const menu = instance.menus.find((item) => item.id === "crop-encrypted-image");
  assert.equal(menu.title, "Crop encrypted image");
  assert.ok(menu.contexts.includes("page"));
  assert.ok(menu.contexts.includes("image"));
  assert.deepEqual(Array.from(menu.documentUrlPatterns), ["http://*/*", "https://*/*"]);
  await instance.request({ type: "set-enabled", enabled: false });
  await instance.request({ type: "set-exclusions", domains: ["example.test"] });
  instance.clipHandler({ menuItemId: menu.id, pageUrl: tab.url, srcUrl: "https://images.test/private.png" }, tab);
  await new Promise(setImmediate);
  assert.equal(instance.captures(), 0);
  assert.equal(instance.messages.length, 0);
  const registered = await instance.imageRequest({ type: "image-crop-register" });
  assert.equal(registered.ok, true);
  const result = await instance.imageRequest({ type: "image-crop-complete", token: registered.token, selection: {
    x: 10, y: 20, width: 30, height: 40,
    viewport: { width: 100, height: 100, scrollX: 0, scrollY: 0, dpr: 1 }
  } });
  assert.equal(result.ok, true);
  assert.equal(instance.messages[0].message.type, "image-private-timestamps");
  assert.equal(instance.messages[0].message.image.url, tab.url);
  assert.equal(instance.stored.management.storedImageCount, 1);
  assert.equal(instance.stored.management.storedClipCount, 0);
  assert.ok(!JSON.stringify(instance.stored).includes("images.test"));
});

test("image context menu rejects missing, private, changed, and restricted tabs", async () => {
  const tab = { id: 1, windowId: 7, active: true, url: "https://example.test/", title: "Title", incognito: false };
  for (const [options, clickedTab, pageUrl, code] of [
    [{ tab }, undefined, tab.url, "imageCaptureFailed"],
    [{ tab: { ...tab, incognito: true } }, { ...tab, incognito: true }, tab.url, "imageCaptureFailed"],
    [{ tab }, tab, "https://previous.test/", "imageCaptureFailed"],
    [{ tab }, tab, "edge://settings/", "imageCaptureFailed"],
    [{ tab, frameError: "Cannot access the selected page" }, tab, tab.url, "imageSelectorUnavailable"]
  ]) {
    const instance = collector({ ...options, fakeTimers: true });
    instance.clipHandler({ menuItemId: "crop-encrypted-image", pageUrl }, clickedTab);
    await new Promise(setImmediate);
    assert.equal(instance.captures(), 0);
    assert.equal(instance.messages.length, 0);
    assert.ok(instance.stored.management.logs.some((entry) => entry.code === code));
    assert.equal(instance.badges.at(-1), "!");
  }
});

test("image crop rejects unauthorized, changed, unfocused, invalid, or cancelled selections without capture", async () => {
  const tab = { id: 1, windowId: 7, active: true, url: "https://example.test/", title: "Title", incognito: false };
  const request = { type: "start-image-crop", tabId: 1, windowId: 7, url: tab.url };
  const rect = { x: 1, y: 2, width: 4, height: 6, viewport: { width: 100, height: 100, scrollX: 0, scrollY: 0, dpr: 1 } };
  const unfocused = collector({ tab, focused: false, fakeTimers: true });
  assert.equal((await unfocused.popupRequest(request)).ok, true);
  const unfocusedToken = (await unfocused.imageRequest({ type: "image-crop-register" })).token;
  assert.equal((await unfocused.imageRequest({ type: "image-crop-complete", token: unfocusedToken, selection: rect })).ok, false);
  assert.equal(unfocused.captures(), 0);
  assert.equal((await unfocused.popupRequest(request)).ok, true);
  const refocusedToken = (await unfocused.imageRequest({ type: "image-crop-register" })).token;
  unfocused.setWindowFocused(true);
  assert.equal((await unfocused.imageRequest({ type: "image-crop-complete", token: refocusedToken, selection: rect })).ok, true);
  assert.equal(unfocused.captures(), 1);
  const instance = collector({ tab, fakeTimers: true });
  assert.equal((await instance.imageRequest({ type: "image-crop-register" })).ok, false);
  assert.equal((await instance.popupRequest(request)).ok, true);
  assert.equal((await instance.imageRequest({ type: "image-crop-register" }, { frameId: 1 })).ok, false);
  const registered = await instance.imageRequest({ type: "image-crop-register" });
  assert.equal((await instance.imageRequest({ type: "image-crop-complete", token: "wrong", selection: rect })).ok, false);
  assert.equal((await instance.imageRequest({ type: "image-crop-complete", token: registered.token, selection: null })).ok, true);
  assert.equal(instance.captures(), 0);
  const invalid = collector({ tab, fakeTimers: true });
  await invalid.popupRequest(request);
  const token = (await invalid.imageRequest({ type: "image-crop-register" })).token;
  assert.equal((await invalid.imageRequest({ type: "image-crop-complete", token, selection: { ...rect, x: 99 } })).ok, false);
  assert.equal(invalid.captures(), 0);
  const changed = collector({ tab, fakeTimers: true, viewportResult: { ...rect.viewport, scrollY: 5 } });
  await changed.popupRequest(request);
  const changedToken = (await changed.imageRequest({ type: "image-crop-register" })).token;
  assert.equal((await changed.imageRequest({ type: "image-crop-complete", token: changedToken, selection: rect })).ok, false);
  assert.equal(changed.captures(), 0);
});

test("image selector injection failures report a safe actionable error", async () => {
  const tab = { id: 1, windowId: 7, active: true, url: "https://example.test/", title: "Title", incognito: false };
  const instance = collector({ tab, fakeTimers: true, frameError: "Cannot access https://example.test/private" });
  const result = await instance.popupRequest({ type: "start-image-crop", tabId: 1, windowId: 7, url: tab.url });
  assert.equal(result.ok, false);
  assert.match(result.error, /Allow this extension to access the site/);
  assert.ok(!result.error.includes("example.test"));
  await new Promise(setImmediate);
  assert.ok(instance.stored.management.logs.some((entry) => entry.code === "imageSelectorUnavailable"));
  assert.equal(instance.captures(), 0);
});

test("image count resets on missing files but remains unchanged on failed status and capture", async () => {
  const stored = { management: { captureEnabled: true, storedImageCount: 5, imagesId: "1:2:3", storedClipCount: 4, logs: [] } };
  const failed = collector({ stored, imageStatusError: "Native host unavailable" });
  const unavailable = await failed.request({ type: "get-state" });
  assert.equal(unavailable.imagesCheck.ok, false);
  assert.equal(unavailable.storedImageCount, 5);
  const missing = collector({ stored, imageStatusResponse: {
    ok: true, archivePath: "C:\\Archives\\image-clips.jsonl", archiveExists: false, archiveId: null
  } });
  const result = await missing.request({ type: "get-state" });
  assert.equal(result.storedImageCount, 0);
  assert.equal(result.storedClipCount, 4);
  assert.ok(stored.management.logs.some((entry) => entry.code === "imagesMissing"));
  const tab = { id: 1, windowId: 7, active: true, url: "https://example.test/", title: "Title", incognito: false };
  const failedCapture = collector({ tab, fakeTimers: true, screenshotError: "Capture denied" });
  await failedCapture.popupRequest({ type: "start-image-crop", tabId: 1, windowId: 7, url: tab.url });
  const token = (await failedCapture.imageRequest({ type: "image-crop-register" })).token;
  const capture = await failedCapture.imageRequest({ type: "image-crop-complete", token, selection: {
    x: 1, y: 2, width: 4, height: 6, viewport: { width: 100, height: 100, scrollX: 0, scrollY: 0, dpr: 1 }
  } });
  assert.equal(capture.ok, false);
  await new Promise(setImmediate);
  assert.equal(failedCapture.messages.length, 0);
  assert.equal(failedCapture.stored.management.storedImageCount, 0);
});

test("image counts survive rotation and reject stale save confirmations", async () => {
  const tab = { id: 1, windowId: 7, active: true, url: "https://example.test/", title: "Title", incognito: false };
  const start = { type: "start-image-crop", tabId: 1, windowId: 7, url: tab.url };
  const selection = { x: 1, y: 2, width: 4, height: 6, viewport: { width: 100, height: 100, scrollX: 0, scrollY: 0, dpr: 1 } };
  const stored = { management: { captureEnabled: true, storedImageCount: 5, imagesId: "1:2:3", logs: [] } };
  const instance = collector({ stored, tab, deferVisits: true, fakeTimers: true, imageStatusResponse: {
    ok: true, archivePath: "C:\\Archives\\image-clips.000001.jsonl", archiveExists: true,
    archiveId: "1:8:9", archiveIds: ["1:2:3", "1:8:9"], archiveGap: false
  } });
  async function beginCapture(target) {
    assert.equal((await target.popupRequest(start)).ok, true);
    const token = (await target.imageRequest({ type: "image-crop-register" })).token;
    return target.imageRequest({ type: "image-crop-complete", token, selection });
  }
  const first = beginCapture(instance);
  await new Promise(setImmediate);
  const second = beginCapture(instance);
  await new Promise(setImmediate);
  instance.replyVisit(1, { ok: true, archivePath: "C:\\Archives\\image-clips.000001.jsonl", archiveId: "1:8:9", archiveCreated: true });
  assert.equal((await second).ok, true);
  instance.replyVisit(0, { ok: true, archivePath: "C:\\Archives\\image-clips.jsonl", archiveId: "1:2:3", archiveCreated: false });
  assert.equal((await first).ok, true);
  assert.equal(stored.management.storedImageCount, 7);
  assert.equal(stored.management.imagesPath, "C:\\Archives\\image-clips.000001.jsonl");
  assert.deepEqual(stored.management.imagesIds, ["1:2:3", "1:8:9"]);

  const stale = collector({ tab, deferVisits: true, fakeTimers: true,
    stored: { management: { captureEnabled: true, storedImageCount: 3, imagesId: "1:8:9", logs: [] } },
    imageStatusResponse: { ok: true, archivePath: "C:\\Archives\\image-clips.jsonl", archiveExists: true, archiveId: "1:8:9" } });
  const pending = beginCapture(stale);
  await new Promise(setImmediate);
  stale.replyVisit(0, { ok: true, archivePath: "C:\\Archives\\image-clips.jsonl", archiveId: "1:2:3", archiveCreated: false });
  assert.equal((await pending).ok, false);
  await new Promise(setImmediate);
  assert.equal(stale.stored.management.storedImageCount, 3);
  assert.ok(stale.stored.management.logs.some((entry) => entry.code === "imageCountUnavailable"));
  assert.ok(!stale.stored.management.logs.some((entry) => entry.code === "imageSaved"));
});

test("clip capture rejects empty, oversized, private, changed, and non-HTTP selections and reports uncertain timeouts", async () => {
  const base = { menuItemId: "save-encrypted-clip", selectionText: "Selected", pageUrl: "https://example.test/", frameUrl: "https://example.test/", frameId: 0 };
  for (const [info, tab, options] of [
    [{ ...base, selectionText: " " }, { id: 1 }],
    [{ ...base, selectionText: "a".repeat(256 * 1024 + 1) }, { id: 1 }],
    [base, { id: 1, incognito: true }],
    [{ ...base, editable: true }, { id: 1 }],
    [{ ...base, pageUrl: "https://changed.test/" }, { id: 1 }],
    [{ ...base, frameUrl: "javascript:alert(1)" }, { id: 1 }],
    [{ ...base, frameId: 2, frameUrl: "https://frame.test/" }, { id: 1 }],
    [base, { id: 1 }, { frameResult: [{ frameId: 0, result: { url: "https://example.test/", text: "Selected but longer" } }] }],
    [base, { id: 1 }, { frameError: "Cannot access contents of the page" }]
  ]) {
    const instance = collector(options);
    instance.clipHandler(info, tab);
    await new Promise(setImmediate);
    assert.equal(instance.messages.length, 0);
    assert.equal(instance.badges.at(-1), "!");
    assert.ok(!instance.stored.management.logs.some((entry) => entry.code === "clipSaved"));
  }
  const instance = collector({ deferVisits: true, fakeTimers: true });
  instance.clipHandler(base, { id: 1 });
  await new Promise(setImmediate);
  instance.expireTimers();
  await new Promise(setImmediate);
  instance.replyVisit(0, { ok: true, archivePath: "C:\\Archives\\clips.jsonl", archiveId: "1:9:10", archiveCreated: true });
  await new Promise(setImmediate);
  assert.equal(instance.messages.length, 1);
  assert.ok(instance.stored.management.logs.some((entry) => entry.code === "nativeTimeout"));
  assert.ok(!instance.stored.management.logs.some((entry) => entry.code === "clipSaved"));
});

test("rotation retains counts across status refresh and delayed acknowledgments without reverting the active path", async () => {
  const stored = { management: { captureEnabled: true, storedPageCount: 7, archiveId: "1:2:3", logs: [] } };
  const instance = collector({ stored, deferVisits: true, statusResponse: {
    ok: true, archiveExists: true, archivePath: "C:\\Archives\\archive.000001.jsonl",
    archiveId: "1:4:5", archiveIds: ["1:2:3", "1:4:5"], archiveGap: false
  } });
  assert.equal((await instance.request({ type: "get-state" })).storedPageCount, 7);
  const event = { frameId: 0, timeStamp: 0, url: "https://example.test/", transitionType: "link" };
  instance.handler(event);
  instance.handler(event);
  await new Promise(setImmediate);
  instance.replyVisit(1, { ok: true, archivePath: "C:\\Archives\\archive.000001.jsonl", archiveId: "1:4:5", archiveCreated: true });
  await new Promise(setImmediate);
  instance.replyVisit(0, { ok: true, archivePath: "C:\\Archives\\archive.jsonl", archiveId: "1:2:3", archiveCreated: false });
  await new Promise(setImmediate);
  assert.equal(stored.management.storedPageCount, 9);
  assert.equal(stored.management.archivePath, "C:\\Archives\\archive.000001.jsonl");
  assert.equal(stored.management.archiveId, "1:4:5");
  assert.deepEqual(stored.management.archiveIds, ["1:2:3", "1:4:5"]);
});

test("replaced retained segments reset bookmark totals and missing-segment checks remain visible", async () => {
  const stored = { management: {
    captureEnabled: true, storedBookmarkCount: 8, bookmarksId: "1:6:7", bookmarksIds: ["1:2:3", "1:6:7"], logs: []
  } };
  const instance = collector({ stored, bookmarkStatusResponse: {
    ok: true, archiveExists: true, archivePath: "C:\\Archives\\bookmarks.000001.jsonl",
    archiveId: "1:6:7", archiveIds: ["1:4:5", "1:6:7"], archiveGap: true
  } });
  const result = await instance.popupRequest({ type: "get-popup-state" });
  assert.equal(result.storedBookmarkCount, 0);
  assert.equal(result.bookmarksCheck.ok, false);
  assert.ok(stored.management.logs.some((entry) => entry.code === "archiveSegmentMissing"));
});

test("bookmark counts survive normal rotation and a delayed confirmation for a retained older segment", async () => {
  const stored = { management: { captureEnabled: true, storedBookmarkCount: 5, bookmarksId: "1:6:7", logs: [] } };
  const instance = collector({ stored, deferVisits: true, bookmarkStatusResponse: {
    ok: true, archiveExists: true, archivePath: "C:\\Archives\\bookmarks.000001.jsonl",
    archiveId: "1:8:9", archiveIds: ["1:6:7", "1:8:9"], archiveGap: false
  } });
  const request = { type: "save-bookmark", tabId: 1, url: "https://example.test/", title: "Title" };
  const older = instance.popupRequest(request);
  const newer = instance.popupRequest(request);
  await new Promise(setImmediate);
  instance.replyVisit(1, { ok: true, bookmarksPath: "C:\\Archives\\bookmarks.000001.jsonl", archiveId: "1:8:9", archiveCreated: true });
  assert.equal((await newer).storedBookmarkCount, 6);
  instance.replyVisit(0, { ok: true, bookmarksPath: "C:\\Archives\\bookmarks.jsonl", archiveId: "1:6:7", archiveCreated: false });
  assert.equal((await older).storedBookmarkCount, 7);
  assert.equal(stored.management.bookmarksPath, "C:\\Archives\\bookmarks.000001.jsonl");
  assert.deepEqual(stored.management.bookmarksIds, ["1:6:7", "1:8:9"]);
});

test("manual capture honors visible timestamp settings and rejects malformed native confirmations", async () => {
  const tabs = [{ url: "https://example.test/", title: "Title", index: 0, incognito: false }];
  const instance = collector({ tabs });
  await instance.request({ type: "set-encrypt-timestamps", enabled: false });
  assert.equal((await instance.popupRequest({ type: "save-session", windowId: 9 })).ok, true);
  instance.clipHandler({ menuItemId: "save-encrypted-clip", selectionText: "Selected", pageUrl: "https://example.test/", frameUrl: "https://example.test/", frameId: 0 }, { id: 1 });
  await new Promise(setImmediate);
  assert.deepEqual(instance.messages.map(({ message }) => message.type), ["session", "clip"]);
  const malformed = collector({ tabs, response: { ok: true } });
  const result = await malformed.popupRequest({ type: "save-session", windowId: 9 });
  assert.equal(result.ok, false);
  assert.equal(result.uncertain, true);
  assert.ok(!malformed.stored.management?.logs.some((entry) => entry.code === "sessionSaved"));
});
