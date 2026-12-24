"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function collector({
  fail = false, stored = {}, storageFails = false, response, nativeError, statusResponse, statusError,
  deferVisits = false, deferStatus = false, fakeTimers = false, healthResponse, healthError
} = {}) {
  let handler;
  let historyHandler;
  let managementHandler;
  let clickHandler;
  let opened = false;
  const messages = [];
  const statusMessages = [];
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
    runtime: {
      id: "test-extension",
      getURL(file) { return `chrome-extension://test-extension/${file}`; },
      async openOptionsPage() { opened = true; },
      onMessage: { addListener(fn) { managementHandler = fn; } },
      sendNativeMessage(host, message, callback) {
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
            { ok: true, archivePath: "C:\\Archives\\archive.jsonl", archiveId: "1:2:3", archiveCreated: false });
        delete chrome.runtime.lastError;
      }
    },
    action: {
      onClicked: { addListener(fn) { clickHandler = fn; } },
      setBadgeText(value) { badges.push(value.text); },
      setTitle() {}
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "extension", "collector.js"), "utf8"), {
    chrome,
    console: { error() {}, warn() {} },
    Date,
    setTimeout: fakeTimers ? (callback, ms) => {
      const timer = { callback, ms, active: true };
      timers.push(timer);
      return timer;
    } : setTimeout,
    clearTimeout: fakeTimers ? (timer) => { timer.active = false; } : clearTimeout
  });
  const request = (message) => new Promise((resolve) => managementHandler(message, {
    id: chrome.runtime.id,
    url: chrome.runtime.getURL("management.html")
  }, resolve));
  return {
    handler, historyHandler, messages, statusMessages, badges, stored, request, timers,
    replyVisit: (index, value) => visitCallbacks[index](value),
    replyStatus: (index, value) => statusCallbacks[index](value),
    expireTimers: () => {
      for (const timer of timers) {
        if (timer.active) {
          timer.active = false;
          timer.callback();
        }
      }
    },
    click: () => clickHandler(), isOpened: () => opened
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

test("persists safe failure diagnostics and opens management from the toolbar", async () => {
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
  failed.click();
  assert.equal(failed.isOpened(), true);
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
  for (const storedPageCount of [-1, 1.5, "2", null]) {
    const corrupted = collector({ stored: { management: { captureEnabled: true, storedPageCount, logs: [] } } });
    assert.equal((await corrupted.request({ type: "get-state" })).ok, false);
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
