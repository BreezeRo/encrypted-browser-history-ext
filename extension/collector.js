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
  archiveRecreated: { level: "warning", message: "The archive was recreated or replaced. The stored page counter now tracks the current file." }
};
let state;
let updates = Promise.resolve();
class ArchiveStatusError extends Error {}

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
    const status = await new Promise((resolve, reject) => {
      chrome.runtime.sendNativeMessage("com.edge_history_pq_archiver", { type: "archive-status" }, (response) => {
        if (chrome.runtime.lastError || response?.ok !== true ||
            typeof response.archiveExists !== "boolean" ||
            typeof response.archivePath !== "string" || !response.archivePath || response.archivePath.length > 32767 ||
            (response.archiveExists ?
              typeof response.archiveId !== "string" || !/^\d+:\d+:\d+$/.test(response.archiveId) :
              response.archiveId !== null)) {
          reject(new ArchiveStatusError("Could not verify archive availability. Check the native host; the counter was not reset."));
          return;
        }
        resolve(response);
      });
    });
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
      logs: state.logs.map((entry) => ({ ...entry, ...DIAGNOSTICS[entry.code] }))
    });
  })().catch((error) => {
    console.error("Management request failed:", error);
    respond({ ok: false, error: error.message });
  });
  return true;
});

chrome.webNavigation.onCommitted.addListener((event) => {
  if (event.frameId !== 0) return;

  ready.then(() => {
    if (!state.captureEnabled) return;

    chrome.runtime.sendNativeMessage("com.edge_history_pq_archiver", {
      type: state.encryptTimestamps ? "visit-private-timestamps" : "visit",
      visit: {
        timestamp: new Date(event.timeStamp).toISOString(),
        url: event.url,
        transitionType: event.transitionType
      }
    }, (response) => {
      if (chrome.runtime.lastError) report("hostUnavailable");
      else if (response?.ok === false) report("archiveFailed");
      else if (response?.ok !== true) report("invalidResponse");
      else if (response.archivePath !== undefined &&
          (typeof response.archivePath !== "string" || !response.archivePath || response.archivePath.length > 32767)) {
        report("invalidResponse");
      } else if (response.archiveId !== undefined &&
          (typeof response.archiveId !== "string" || !/^\d+:\d+:\d+$/.test(response.archiveId) ||
            typeof response.archiveCreated !== "boolean")) {
        report("invalidResponse");
      } else {
        changeState((current) => {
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
    });
  }).catch(storageFailure);
});
