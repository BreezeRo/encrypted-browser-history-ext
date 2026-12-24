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
  nativeTimeout: { level: "error", message: "Native host request timed out. For visits, append completion is unknown; no automatic retry was made." },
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
  staleAcknowledgment: { level: "warning", message: "A delayed confirmation belonged to an older or missing archive. The current counter was not changed." }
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

async function requestArchiveStatus() {
  let response;
  try {
    response = await nativeRequest({ type: "archive-status" });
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
    title: !state.captureEnabled ? "History capture paused - open management" :
      failed ? "History capture errors - open management" : "Edge History PQ Collector - open management"
  });
}

function storageFailure(error) {
  console.error("Management storage unavailable:", error);
  chrome.action.setBadgeText({ text: "!" });
  chrome.action.setTitle({ title: "Management storage unavailable - open management" });
}

const ready = chrome.storage.local.get("management").then((stored) => {
  if (stored.management === undefined) {
    state = { captureEnabled: true, encryptTimestamps: true, storedPageCount: 0, archivePath: null, archiveId: null, logs: [] };
  } else {
    const saved = stored.management;
    if (!saved || typeof saved.captureEnabled !== "boolean" ||
        (saved.encryptTimestamps !== undefined && typeof saved.encryptTimestamps !== "boolean") ||
        (saved.storedPageCount !== undefined &&
          (!Number.isSafeInteger(saved.storedPageCount) || saved.storedPageCount < 0)) ||
        (saved.archivePath !== undefined && saved.archivePath !== null &&
          (typeof saved.archivePath !== "string" || !saved.archivePath || saved.archivePath.length > 32767)) ||
        (saved.archiveId !== undefined && saved.archiveId !== null &&
          (typeof saved.archiveId !== "string" || !/^\d+:\d+:\d+$/.test(saved.archiveId))) ||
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

function refreshArchiveStatus() {
  return changeState(async (current) => {
    const status = await requestArchiveStatus();
    const reset = !status.archiveExists ?
      current.storedPageCount !== 0 || current.archiveId !== null :
      current.archiveId !== null && current.archiveId !== status.archiveId;
    if (!reset && current.archivePath === status.archivePath && current.archiveId === status.archiveId) return current;
    return {
      ...current,
      archivePath: status.archivePath,
      archiveId: status.archiveId,
      storedPageCount: reset ? 0 : current.storedPageCount,
      logs: reset ? [...current.logs, {
        timestamp: new Date().toISOString(),
        code: status.archiveExists ? "archiveRecreated" : "archiveMissing"
      }].slice(-100) : current.logs
    };
  });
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

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage().catch(storageFailure);
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("management.html")) return;
  (async () => {
    await ready;
    let archiveCheck = null;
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
      try {
        await refreshArchiveStatus();
        archiveCheck = { ok: true };
      } catch (error) {
        if (!(error instanceof ArchiveStatusError)) throw error;
        archiveCheck = { ok: false, error: error.message };
      }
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
      archivePath: state.archivePath,
      archiveCheck,
      healthCheck,
      logs: state.logs.map((entry) => ({ ...entry, ...DIAGNOSTICS[entry.code] }))
    });
  })().catch((error) => {
    console.error("Management request failed:", error);
    respond({ ok: false, error: error.message });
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
      await changeState(async (current) => {
        if (response.archiveId !== undefined && current.archiveId !== response.archiveId) {
          const status = await requestArchiveStatus();
          if (!status.archiveExists || status.archiveId !== response.archiveId) {
            console.warn(DIAGNOSTICS.staleAcknowledgment.message);
            return { ...current, logs: [...current.logs, {
              timestamp: new Date().toISOString(), code: "staleAcknowledgment"
            }].slice(-100) };
          }
        }
        const reset = response.archiveId !== undefined &&
          (current.archiveId !== null ? current.archiveId !== response.archiveId : response.archiveCreated);
        const count = reset ? 0 : current.storedPageCount;
        if (count === Number.MAX_SAFE_INTEGER) {
          throw new Error("Stored page counter exceeded its supported range");
        }
        return {
          ...current,
          storedPageCount: count + 1,
          archivePath: response.archivePath ?? current.archivePath,
          archiveId: response.archiveId ?? current.archiveId,
          logs: reset && current.storedPageCount !== 0 ? [...current.logs, {
            timestamp: new Date().toISOString(), code: "archiveRecreated"
          }].slice(-100) : current.logs
        };
      });
    }
  }).catch((error) => {
    if (error instanceof NativeRequestError) report(error.code);
    else storageFailure(error);
  });
}

chrome.webNavigation.onCommitted.addListener((event) => captureNavigation(event, "committed"));
chrome.webNavigation.onHistoryStateUpdated.addListener((event) => captureNavigation(event, "history_state"));
