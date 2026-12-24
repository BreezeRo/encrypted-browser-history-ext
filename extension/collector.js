"use strict";

const DIAGNOSTICS = {
  tabUnavailable: { level: "error", message: "Could not inspect a navigation tab. The visit was not archived." },
  hostUnavailable: { level: "error", message: "Native host connection failed. Check native host installation and registration." },
  archiveFailed: { level: "error", message: "Native host could not archive a visit. Check the archive, keys, and lock file outside Edge." },
  invalidResponse: { level: "error", message: "Native host returned no valid confirmation. Archiving could not be confirmed." },
  capturePaused: { level: "warning", message: "Capture was paused. New visits will not be archived." },
  captureResumed: { level: "info", message: "Capture was enabled. Visits missed while paused are not recovered." },
  timestampsEncrypted: { level: "info", message: "Archive timestamps will be encrypted for new visits. Existing records are unchanged." },
  timestampsVisible: { level: "warning", message: "Archive timestamps will be visible for new visits. Visit timestamps remain encrypted." },
  archiveMissing: { level: "warning", message: "Native host confirmed the archive is missing. The stored page counter was reset." },
  archiveRecreated: { level: "warning", message: "The archive was recreated or replaced. The stored page counter now tracks the current file." },
  nativeTimeout: { level: "error", message: "Native host request timed out. For visits and bookmarks, append completion is unknown; no automatic retry was made." },
  hostNotRegistered: { level: "error", message: "Native host is not registered. Run the installer for this extension ID." },
  hostOriginDenied: { level: "error", message: "Native host access was denied. Register the host for this extension ID." },
  hostStartFailed: { level: "error", message: "Native host could not start. Check the installed Node and project paths." },
  publicKeysMissing: { level: "error", message: "Public keys are missing. Initialize keys outside Edge." },
  publicKeysInvalid: { level: "error", message: "Public keys are invalid. Restore the correct key file outside Edge." },
  cryptoUnavailable: { level: "error", message: "Required X25519, ML-KEM-768, or AES-256-GCM support is unavailable. Check your Node installation." },
  archivePermissionDenied: { level: "error", message: "Archive or key-file access was denied. Check Windows file permissions." },
  archiveDiskFull: { level: "error", message: "The archive disk or quota is full. Free space before capturing more visits." },
  archiveLockBusy: { level: "error", message: "The archive lock is busy. Close Edge and check for a stale lock before removing it." },
  archiveIncomplete: { level: "error", message: "The archive has an incomplete last record. Preserve and repair or restore it outside Edge." },
  archivePathInvalid: { level: "error", message: "The archive path is not a regular file." },
  archiveDirectoryMissing: { level: "error", message: "The archive directory is missing. Complete native host setup." },
  visitInvalid: { level: "error", message: "Native host rejected a visit as invalid or too large." },
  bookmarkInvalid: { level: "error", message: "Bookmark was invalid or too large. Use an HTTP(S) page and a title of at most 1024 characters." },
  bookmarkTabUnavailable: { level: "error", message: "The bookmark tab is unavailable. Reopen the popup on the page you want to save." },
  bookmarkNotAllowed: { level: "error", message: "Only regular HTTP(S) pages can be bookmarked. InPrivate and browser-internal pages are excluded." },
  bookmarkPageChanged: { level: "warning", message: "The page changed after the popup opened. Reopen the popup before saving." },
  bookmarksMissing: { level: "warning", message: "The bookmarks archive is missing. The bookmark counter was reset." },
  bookmarksRecreated: { level: "warning", message: "The bookmarks archive was recreated or replaced. Its counter now tracks the current file." },
  bookmarkCountUnavailable: { level: "error", message: "The bookmark was appended, but its current archive or local count could not be verified. Open Management before retrying." },
  staleAcknowledgment: { level: "warning", message: "A delayed confirmation belonged to an older or missing archive. The current counter was not changed." }
};
const ARCHIVES = {
  history: { count: "storedPageCount", path: "archivePath", id: "archiveId", request: "archive-status", missing: "archiveMissing", recreated: "archiveRecreated" },
  bookmarks: { count: "storedBookmarkCount", path: "bookmarksPath", id: "bookmarksId", request: "bookmark-status", missing: "bookmarksMissing", recreated: "bookmarksRecreated" }
};
let state;
let updates = Promise.resolve();
class NativeRequestError extends Error {
  constructor(code) {
    super(DIAGNOSTICS[code].message);
    this.code = code;
  }
}
class ArchiveStatusError extends NativeRequestError {}

function nativeRequest(message) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      reject(new NativeRequestError("nativeTimeout"));
    }, 10000);
    try {
      chrome.runtime.sendNativeMessage("com.edge_history_pq_archiver", message, (response) => {
        const error = chrome.runtime.lastError;
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          const code = /native messaging host not found/i.test(error.message) ? "hostNotRegistered" :
            /access.*native.*forbidden/i.test(error.message) ? "hostOriginDenied" :
            /failed to start native messaging host/i.test(error.message) ? "hostStartFailed" : "hostUnavailable";
          reject(new NativeRequestError(code));
        } else {
          resolve(response);
        }
      });
    } catch (error) {
      settled = true;
      clearTimeout(timer);
      console.error("Native messaging could not start:", error);
      reject(new NativeRequestError("hostStartFailed"));
    }
  });
}

function responseError(response) {
  return typeof response?.errorCode === "string" && Object.hasOwn(DIAGNOSTICS, response.errorCode) ?
    response.errorCode : "archiveFailed";
}

async function requestArchiveStatus(kind = "history") {
  let response;
  try {
    response = await nativeRequest({ type: ARCHIVES[kind].request });
  } catch (error) {
    if (!(error instanceof NativeRequestError)) throw error;
    throw new ArchiveStatusError(error.code);
  }
  if (response?.ok === false) throw new ArchiveStatusError(responseError(response));
  if (response?.ok !== true || typeof response.archiveExists !== "boolean" ||
      typeof response.archivePath !== "string" || !response.archivePath || response.archivePath.length > 32767 ||
      (response.archiveExists ?
        typeof response.archiveId !== "string" || !/^\d+:\d+:\d+$/.test(response.archiveId) :
        response.archiveId !== null)) {
    throw new ArchiveStatusError("invalidResponse");
  }
  return response;
}

function updateBadge() {
  const failed = state.logs.some((entry) => DIAGNOSTICS[entry.code].level === "error");
  chrome.action.setBadgeText({ text: !state.captureEnabled ? "OFF" : failed ? "!" : "" });
  chrome.action.setTitle({
    title: !state.captureEnabled ? "History capture paused - open popup for bookmarks or Management" :
      failed ? "Archiver errors - open popup or Management" : "Encrypted bookmarks and history"
  });
}

function storageFailure(error) {
  console.error("Management storage unavailable:", error);
  chrome.action.setBadgeText({ text: "!" });
  chrome.action.setTitle({ title: "Management storage unavailable - open management" });
}

const ready = chrome.storage.local.get("management").then((stored) => {
  if (stored.management === undefined) {
    state = {
      captureEnabled: true, encryptTimestamps: true,
      storedPageCount: 0, archivePath: null, archiveId: null,
      storedBookmarkCount: 0, bookmarksPath: null, bookmarksId: null, logs: []
    };
  } else {
    const saved = stored.management;
    if (!saved || typeof saved.captureEnabled !== "boolean" ||
        (saved.encryptTimestamps !== undefined && typeof saved.encryptTimestamps !== "boolean") ||
        (saved.storedPageCount !== undefined &&
          (!Number.isSafeInteger(saved.storedPageCount) || saved.storedPageCount < 0)) ||
        (saved.storedBookmarkCount !== undefined &&
          (!Number.isSafeInteger(saved.storedBookmarkCount) || saved.storedBookmarkCount < 0)) ||
        (saved.archivePath !== undefined && saved.archivePath !== null &&
          (typeof saved.archivePath !== "string" || !saved.archivePath || saved.archivePath.length > 32767)) ||
        (saved.archiveId !== undefined && saved.archiveId !== null &&
          (typeof saved.archiveId !== "string" || !/^\d+:\d+:\d+$/.test(saved.archiveId))) ||
        (saved.bookmarksPath !== undefined && saved.bookmarksPath !== null &&
          (typeof saved.bookmarksPath !== "string" || !saved.bookmarksPath || saved.bookmarksPath.length > 32767)) ||
        (saved.bookmarksId !== undefined && saved.bookmarksId !== null &&
          (typeof saved.bookmarksId !== "string" || !/^\d+:\d+:\d+$/.test(saved.bookmarksId))) ||
        !Array.isArray(saved.logs) ||
        saved.logs.length > 100 || saved.logs.some((entry) =>
          !entry || typeof entry.code !== "string" || !Object.hasOwn(DIAGNOSTICS, entry.code) ||
          typeof entry.timestamp !== "string" || !Number.isFinite(Date.parse(entry.timestamp)) ||
          new Date(entry.timestamp).toISOString() !== entry.timestamp)) {
      throw new Error("Invalid management state; reload or reset extension storage");
    }
    state = {
      captureEnabled: saved.captureEnabled,
      encryptTimestamps: saved.encryptTimestamps ?? true,
      storedPageCount: saved.storedPageCount ?? 0,
      archivePath: saved.archivePath ?? null,
      archiveId: saved.archiveId ?? null,
      storedBookmarkCount: saved.storedBookmarkCount ?? 0,
      bookmarksPath: saved.bookmarksPath ?? null,
      bookmarksId: saved.bookmarksId ?? null,
      logs: saved.logs.map(({ timestamp, code }) => ({ timestamp, code }))
    };
  }
  updateBadge();
});
ready.catch(storageFailure);

function changeState(change) {
  const result = updates.then(async () => {
    await ready;
    const next = await change(state);
    if (next === state) return;
    await chrome.storage.local.set({ management: next });
    state = next;
    updateBadge();
  });
  updates = result.catch((error) => {
    if (error instanceof ArchiveStatusError) {
      console.error("Archive availability check failed:", error.message);
      chrome.action.setBadgeText({ text: "!" });
      chrome.action.setTitle({ title: "Archive availability unknown - open management" });
    } else {
      storageFailure(error);
    }
  });
  return result;
}

function refreshArchiveStatus(kind = "history") {
  const fields = ARCHIVES[kind];
  return changeState(async (current) => {
    const status = await requestArchiveStatus(kind);
    const reset = !status.archiveExists ?
      current[fields.count] !== 0 || current[fields.id] !== null :
      current[fields.id] !== null && current[fields.id] !== status.archiveId;
    if (!reset && current[fields.path] === status.archivePath && current[fields.id] === status.archiveId) return current;
    return {
      ...current,
      [fields.path]: status.archivePath,
      [fields.id]: status.archiveId,
      [fields.count]: reset ? 0 : current[fields.count],
      logs: reset ? [...current.logs, {
        timestamp: new Date().toISOString(),
        code: status.archiveExists ? fields.recreated : fields.missing
      }].slice(-100) : current.logs
    };
  });
}

async function checkArchive(kind) {
  try {
    await refreshArchiveStatus(kind);
    return { ok: true };
  } catch (error) {
    if (!(error instanceof ArchiveStatusError)) throw error;
    return { ok: false, error: error.message };
  }
}

async function recordConfirmation(response, kind) {
  const fields = ARCHIVES[kind];
  let confirmed = true;
  await changeState(async (current) => {
    if (response.archiveId !== undefined && current[fields.id] !== response.archiveId) {
      const status = await requestArchiveStatus(kind);
      if (!status.archiveExists || status.archiveId !== response.archiveId) {
        confirmed = false;
        console.warn(DIAGNOSTICS.staleAcknowledgment.message);
        return { ...current, logs: [...current.logs, {
          timestamp: new Date().toISOString(), code: "staleAcknowledgment"
        }].slice(-100) };
      }
    }
    const reset = response.archiveId !== undefined &&
      (current[fields.id] !== null ? current[fields.id] !== response.archiveId : response.archiveCreated);
    const count = reset ? 0 : current[fields.count];
    if (count === Number.MAX_SAFE_INTEGER) throw new Error("Stored page counter exceeded its supported range");
    return {
      ...current,
      [fields.count]: count + 1,
      [fields.path]: response.archivePath ?? current[fields.path],
      [fields.id]: response.archiveId ?? current[fields.id],
      logs: reset && current[fields.count] !== 0 ? [...current.logs, {
        timestamp: new Date().toISOString(), code: fields.recreated
      }].slice(-100) : current.logs
    };
  });
  return confirmed;
}

async function runHealthCheck() {
  let response;
  try {
    response = await nativeRequest({ type: "health-check" });
  } catch (error) {
    if (!(error instanceof NativeRequestError)) throw error;
    report(error.code);
    return { ok: false, checks: [{ id: "nativeHost", ok: false, message: error.message }] };
  }
  const ids = ["crypto", "publicKeys", "archive", "lock"];
  if (response?.ok !== true || response.protocolVersion !== 1 || !Array.isArray(response.checks) ||
      response.checks.length !== ids.length ||
      response.checks.some((check, index) => !check || check.id !== ids[index] || typeof check.ok !== "boolean" ||
        (!check.ok && (typeof check.errorCode !== "string" || !Object.hasOwn(DIAGNOSTICS, check.errorCode))))) {
    report("invalidResponse");
    return { ok: false, checks: [{ id: "nativeHost", ok: false, message: DIAGNOSTICS.invalidResponse.message }] };
  }
  const checks = [{ id: "nativeHost", ok: true }, ...response.checks.map((check) => ({
    id: check.id, ok: check.ok, message: check.ok ? "" : DIAGNOSTICS[check.errorCode].message
  }))];
  for (const check of response.checks) if (!check.ok) report(check.errorCode);
  return { ok: checks.every((check) => check.ok), checks };
}

function report(code) {
  console.error(DIAGNOSTICS[code].message);
  changeState((current) => ({
    ...current,
    logs: [...current.logs, { timestamp: new Date().toISOString(), code }].slice(-100)
  }));
}

function bookmarkTab(tabId) {
  return new Promise((resolve, reject) => {
    try {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) reject(new NativeRequestError("bookmarkTabUnavailable"));
        else resolve(tab);
      });
    } catch (error) {
      console.error("Bookmark tab lookup could not start:", error);
      reject(new NativeRequestError("bookmarkTabUnavailable"));
    }
  });
}

async function saveBookmark(message) {
  if (!Number.isInteger(message.tabId) || message.tabId < 0 ||
      typeof message.url !== "string" || typeof message.title !== "string" || message.title.length > 1024) {
    throw new NativeRequestError("bookmarkInvalid");
  }
  const tab = await bookmarkTab(message.tabId);
  if (tab.incognito || typeof tab.url !== "string" || !/^https?:\/\//i.test(tab.url)) {
    throw new NativeRequestError("bookmarkNotAllowed");
  }
  if (tab.url !== message.url) throw new NativeRequestError("bookmarkPageChanged");
  const response = await nativeRequest({
    type: state.encryptTimestamps ? "bookmark-private-timestamps" : "bookmark",
    bookmark: {
      timestamp: new Date().toISOString(),
      url: tab.url,
      title: message.title.trim() || tab.title || tab.url
    }
  });
  if (response?.ok === false) throw new NativeRequestError(responseError(response));
  if (response?.ok !== true || typeof response.bookmarksPath !== "string" ||
      !response.bookmarksPath || response.bookmarksPath.length > 32767 ||
      typeof response.archiveId !== "string" || !/^\d+:\d+:\d+$/.test(response.archiveId) ||
      typeof response.archiveCreated !== "boolean") {
    throw new NativeRequestError("invalidResponse");
  }
  let confirmed;
  try {
    confirmed = await recordConfirmation({
      archivePath: response.bookmarksPath, archiveId: response.archiveId, archiveCreated: response.archiveCreated
    }, "bookmarks");
  } catch (error) {
    console.error("Bookmark count update failed:", error);
    throw new NativeRequestError("bookmarkCountUnavailable");
  }
  if (!confirmed) return { ok: false, error: DIAGNOSTICS.staleAcknowledgment.message, uncertain: true };
  return { ok: true, bookmarksPath: state.bookmarksPath, storedBookmarkCount: state.storedBookmarkCount };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  const popup = sender.url === chrome.runtime.getURL("popup.html");
  if (!popup && sender.url !== chrome.runtime.getURL("management.html")) return;
  (async () => {
    await ready;
    if (popup) {
      if (message?.type === "get-popup-state") {
        const bookmarksCheck = await checkArchive("bookmarks");
        respond({
          ok: true, encryptTimestamps: state.encryptTimestamps, captureEnabled: state.captureEnabled,
          storedBookmarkCount: state.storedBookmarkCount, bookmarksPath: state.bookmarksPath, bookmarksCheck
        });
      } else if (message?.type === "save-bookmark") {
        respond(await saveBookmark(message));
      } else {
        throw new Error("Invalid popup request");
      }
      return;
    }
    let archiveCheck = null;
    let bookmarksCheck = null;
    let healthCheck = null;
    if (message?.type === "set-enabled" && typeof message.enabled === "boolean") {
      await changeState((current) => ({
        ...current,
        captureEnabled: message.enabled,
        logs: current.captureEnabled === message.enabled ? current.logs :
          [...current.logs, {
            timestamp: new Date().toISOString(),
            code: message.enabled ? "captureResumed" : "capturePaused"
          }].slice(-100)
      }));
    } else if (message?.type === "set-encrypt-timestamps" && typeof message.enabled === "boolean") {
      await changeState((current) => ({
        ...current,
        encryptTimestamps: message.enabled,
        logs: current.encryptTimestamps === message.enabled ? current.logs :
          [...current.logs, {
            timestamp: new Date().toISOString(),
            code: message.enabled ? "timestampsEncrypted" : "timestampsVisible"
          }].slice(-100)
      }));
    } else if (message?.type === "clear-logs") {
      await changeState((current) => ({ ...current, logs: [] }));
    } else if (message?.type === "get-state") {
      archiveCheck = await checkArchive("history");
      bookmarksCheck = await checkArchive("bookmarks");
    } else if (message?.type === "health-check") {
      healthCheck = await runHealthCheck();
    } else {
      throw new Error("Invalid management request");
    }
    await updates;
    respond({
      ok: true,
      captureEnabled: state.captureEnabled,
      encryptTimestamps: state.encryptTimestamps,
      storedPageCount: state.storedPageCount,
      storedBookmarkCount: state.storedBookmarkCount,
      archivePath: state.archivePath,
      archiveCheck,
      bookmarksPath: state.bookmarksPath,
      bookmarksCheck,
      healthCheck,
      logs: state.logs.map((entry) => ({ ...entry, ...DIAGNOSTICS[entry.code] }))
    });
  })().catch((error) => {
    if (popup && error instanceof NativeRequestError) {
      report(error.code);
      respond({ ok: false, error: error.message, uncertain: ["nativeTimeout", "invalidResponse", "bookmarkCountUnavailable"].includes(error.code) });
    } else {
      console.error("Extension request failed:", error);
      respond({ ok: false, error: "Extension settings or request could not be accessed. Check the service worker console." });
    }
  });
  return true;
});

function captureNavigation(event, kind) {
  if (event.frameId !== 0) return;

  ready.then(async () => {
    if (!state.captureEnabled) return;

    const response = await nativeRequest({
      type: state.encryptTimestamps ? "visit-private-timestamps" : "visit",
      visit: {
        timestamp: new Date(event.timeStamp).toISOString(),
        url: event.url,
        transitionType: kind === "history_state" ? "history_state" : event.transitionType
      }
    });
    if (response?.ok === false) report(responseError(response));
    else if (response?.ok !== true) report("invalidResponse");
    else if (response.archivePath !== undefined &&
        (typeof response.archivePath !== "string" || !response.archivePath || response.archivePath.length > 32767)) {
      report("invalidResponse");
    } else if (response.archiveId !== undefined &&
        (typeof response.archiveId !== "string" || !/^\d+:\d+:\d+$/.test(response.archiveId) ||
          typeof response.archiveCreated !== "boolean")) {
      report("invalidResponse");
    } else {
      await recordConfirmation(response, "history");
    }
  }).catch((error) => {
    if (error instanceof NativeRequestError) report(error.code);
    else storageFailure(error);
  });
}

chrome.webNavigation.onCommitted.addListener((event) => captureNavigation(event, "committed"));
chrome.webNavigation.onHistoryStateUpdated.addListener((event) => captureNavigation(event, "history_state"));
