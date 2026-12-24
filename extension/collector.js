"use strict";

importScripts("capture-notice.js");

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
  nativeTimeout: { level: "error", message: "Native host request timed out. Append completion for a save is unknown; no automatic retry was made." },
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
  clipsMissing: { level: "warning", message: "The clips archive is missing. The clip counter was reset." },
  clipsRecreated: { level: "warning", message: "The clips archive was recreated or replaced. Its counter now tracks the current file." },
  clipCountUnavailable: { level: "error", message: "The clip was appended, but its current archive or local count could not be verified. Open Management before retrying." },
  clipNoticeUnavailable: { level: "warning", message: "The clip was saved, but its on-page notice could not be shown. Check Management; do not save it again just to get a notice." },
  imagesMissing: { level: "warning", message: "The image clips archive is missing. The image counter was reset." },
  imagesRecreated: { level: "warning", message: "The image clips archive was recreated or replaced. Its counter now tracks the current file." },
  imageCountUnavailable: { level: "error", message: "The image was appended, but its current archive or local count could not be verified. Open Management before retrying." },
  imageInvalid: { level: "error", message: "The image clip is invalid or too large. Select a smaller area (maximum 16 million pixels and approximately 6 MiB PNG)." },
  imageCaptureFailed: { level: "error", message: "Could not capture the selected tab. Keep the same tab visible and try again." },
  imageSelectorUnavailable: { level: "error", message: "The selector could not be injected. Allow this extension to access the site, then reload the extension and page. Some pages block extensions." },
  imageSaved: { level: "info", message: "The native host confirmed an encrypted image clip append." },
  sessionInvalid: { level: "error", message: "Save 1-200 regular HTTP(S) tabs, with titles of at most 4096 UTF-8 bytes and a combined payload below 512 KiB." },
  sessionTabsUnavailable: { level: "error", message: "Could not inspect the selected window. No session was saved." },
  clipInvalid: { level: "error", message: "Select nonempty text of at most 256 KiB on a regular HTTP(S) page. The complete clip must fit below 512 KiB." },
  capturePageChanged: { level: "warning", message: "The page changed before the save. Select the text again or reopen the popup." },
  sessionSaved: { level: "info", message: "The native host confirmed an encrypted tab-session append." },
  clipSaved: { level: "info", message: "The native host confirmed an encrypted selected-text append." },
  captureLogUnavailable: { level: "error", message: "The capture was appended, but its local confirmation log could not be saved. Check Management before retrying." },
  contextMenuFailed: { level: "error", message: "The capture menus could not be installed. Reload the extension and check its permissions." },
  exclusionsUpdated: { level: "info", message: "History domain exclusions were updated. Manual saves are unaffected." },
  archiveSegmentMissing: { level: "error", message: "An archive segment is missing or incorrectly numbered. Restore the complete set outside Edge." },
  archiveRotationLimit: { level: "error", message: "The archive segment numbering limit was reached. Preserve the archives and configure a new installation outside Edge." },
  staleAcknowledgment: { level: "warning", message: "A delayed confirmation belonged to an older or missing archive. The current counter was not changed." }
};
const ARCHIVES = {
  history: { count: "storedPageCount", path: "archivePath", id: "archiveId", ids: "archiveIds", request: "archive-status", missing: "archiveMissing", recreated: "archiveRecreated" },
  bookmarks: { count: "storedBookmarkCount", path: "bookmarksPath", id: "bookmarksId", ids: "bookmarksIds", request: "bookmark-status", missing: "bookmarksMissing", recreated: "bookmarksRecreated" },
  clips: { count: "storedClipCount", path: "clipsPath", id: "clipsId", ids: "clipsIds", request: "clip-status", missing: "clipsMissing", recreated: "clipsRecreated" },
  images: { count: "storedImageCount", path: "imagesPath", id: "imagesId", ids: "imagesIds", request: "image-status", missing: "imagesMissing", recreated: "imagesRecreated" }
};
let state;
let updates = Promise.resolve();
const imageSelections = new Map();
const MAX_IMAGE_BYTES = 6 * 1024 * 1024 - 4096;
class NativeRequestError extends Error {
  constructor(code) {
    super(DIAGNOSTICS[code].message);
    this.code = code;
  }
}
class ArchiveStatusError extends NativeRequestError {}
class ExclusionError extends Error {
  constructor() { super("Enter up to 100 domain names (one per line), not URLs, paths, ports, or wildcard rules."); }
}

function normalizeDomains(domains) {
  if (!Array.isArray(domains) || domains.length > 100) throw new ExclusionError();
  return [...new Set(domains.map((domain) => {
    if (typeof domain !== "string") throw new ExclusionError();
    const value = domain.trim().replace(/\.$/, "");
    if (!value || /[:/\\?#@%\s]/.test(value)) throw new ExclusionError();
    let hostname;
    try {
      hostname = new URL(`https://${value}`).hostname.toLowerCase();
    } catch {
      throw new ExclusionError();
    }
    if (hostname.length > 253 || hostname.split(".").some((label) =>
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new ExclusionError();
    return hostname;
  }))];
}

function validIds(ids) {
  return Array.isArray(ids) && ids.every((id) => typeof id === "string" && /^\d+:\d+:\d+$/.test(id)) &&
    new Set(ids).size === ids.length;
}

function statusIds(status) {
  return status.archiveIds ?? (status.archiveId === null ? [] : [status.archiveId]);
}

function continuesArchive(previous, current) {
  return current.length >= previous.length && previous.every((id, index) => id === current[index]);
}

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
        response.archiveId !== null) ||
      (response.archiveIds !== undefined && (!validIds(response.archiveIds) ||
        (response.archiveExists ? response.archiveIds.at(-1) !== response.archiveId : response.archiveIds.length !== 0))) ||
      (response.archiveGap !== undefined && typeof response.archiveGap !== "boolean")) {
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
      storedPageCount: 0, archivePath: null, archiveId: null, archiveIds: [],
      storedBookmarkCount: 0, bookmarksPath: null, bookmarksId: null, bookmarksIds: [],
      storedClipCount: 0, clipsPath: null, clipsId: null, clipsIds: [],
      storedImageCount: 0, imagesPath: null, imagesId: null, imagesIds: [],
      exclusionDomains: [], logs: []
    };
  } else {
    const saved = stored.management;
    if (!saved || typeof saved.captureEnabled !== "boolean" ||
        (saved.encryptTimestamps !== undefined && typeof saved.encryptTimestamps !== "boolean") ||
        (saved.storedPageCount !== undefined &&
          (!Number.isSafeInteger(saved.storedPageCount) || saved.storedPageCount < 0)) ||
        (saved.storedBookmarkCount !== undefined &&
          (!Number.isSafeInteger(saved.storedBookmarkCount) || saved.storedBookmarkCount < 0)) ||
        (saved.storedClipCount !== undefined &&
          (!Number.isSafeInteger(saved.storedClipCount) || saved.storedClipCount < 0)) ||
        (saved.storedImageCount !== undefined &&
          (!Number.isSafeInteger(saved.storedImageCount) || saved.storedImageCount < 0)) ||
        (saved.archivePath !== undefined && saved.archivePath !== null &&
          (typeof saved.archivePath !== "string" || !saved.archivePath || saved.archivePath.length > 32767)) ||
        (saved.archiveId !== undefined && saved.archiveId !== null &&
          (typeof saved.archiveId !== "string" || !/^\d+:\d+:\d+$/.test(saved.archiveId))) ||
        (saved.bookmarksPath !== undefined && saved.bookmarksPath !== null &&
          (typeof saved.bookmarksPath !== "string" || !saved.bookmarksPath || saved.bookmarksPath.length > 32767)) ||
        (saved.bookmarksId !== undefined && saved.bookmarksId !== null &&
          (typeof saved.bookmarksId !== "string" || !/^\d+:\d+:\d+$/.test(saved.bookmarksId))) ||
        (saved.clipsPath !== undefined && saved.clipsPath !== null &&
          (typeof saved.clipsPath !== "string" || !saved.clipsPath || saved.clipsPath.length > 32767)) ||
        (saved.clipsId !== undefined && saved.clipsId !== null &&
          (typeof saved.clipsId !== "string" || !/^\d+:\d+:\d+$/.test(saved.clipsId))) ||
        (saved.imagesPath !== undefined && saved.imagesPath !== null &&
          (typeof saved.imagesPath !== "string" || !saved.imagesPath || saved.imagesPath.length > 32767)) ||
        (saved.imagesId !== undefined && saved.imagesId !== null &&
          (typeof saved.imagesId !== "string" || !/^\d+:\d+:\d+$/.test(saved.imagesId))) ||
        (saved.archiveIds !== undefined && (!validIds(saved.archiveIds) ||
          (saved.archiveIds.at(-1) ?? null) !== (saved.archiveId ?? null))) ||
        (saved.bookmarksIds !== undefined && (!validIds(saved.bookmarksIds) ||
          (saved.bookmarksIds.at(-1) ?? null) !== (saved.bookmarksId ?? null))) ||
        (saved.clipsIds !== undefined && (!validIds(saved.clipsIds) ||
          (saved.clipsIds.at(-1) ?? null) !== (saved.clipsId ?? null))) ||
        (saved.imagesIds !== undefined && (!validIds(saved.imagesIds) ||
          (saved.imagesIds.at(-1) ?? null) !== (saved.imagesId ?? null))) ||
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
      archiveIds: saved.archiveIds ?? (saved.archiveId ? [saved.archiveId] : []),
      storedBookmarkCount: saved.storedBookmarkCount ?? 0,
      bookmarksPath: saved.bookmarksPath ?? null,
      bookmarksId: saved.bookmarksId ?? null,
      bookmarksIds: saved.bookmarksIds ?? (saved.bookmarksId ? [saved.bookmarksId] : []),
      storedClipCount: saved.storedClipCount ?? 0,
      clipsPath: saved.clipsPath ?? null,
      clipsId: saved.clipsId ?? null,
      clipsIds: saved.clipsIds ?? (saved.clipsId ? [saved.clipsId] : []),
      storedImageCount: saved.storedImageCount ?? 0,
      imagesPath: saved.imagesPath ?? null,
      imagesId: saved.imagesId ?? null,
      imagesIds: saved.imagesIds ?? (saved.imagesId ? [saved.imagesId] : []),
      exclusionDomains: saved.exclusionDomains === undefined ? [] : normalizeDomains(saved.exclusionDomains),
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

async function refreshArchiveStatus(kind = "history") {
  const fields = ARCHIVES[kind];
  let status;
  await changeState(async (current) => {
    status = await requestArchiveStatus(kind);
    const ids = statusIds(status);
    const reset = !status.archiveExists ?
      current[fields.count] !== 0 || current[fields.id] !== null :
      current[fields.ids].length > 0 && !continuesArchive(current[fields.ids], ids);
    if (!reset && current[fields.path] === status.archivePath && current[fields.id] === status.archiveId &&
        current[fields.ids].length === ids.length && continuesArchive(current[fields.ids], ids)) return current;
    return {
      ...current,
      [fields.path]: status.archivePath,
      [fields.id]: status.archiveId,
      [fields.ids]: ids,
      [fields.count]: reset ? 0 : current[fields.count],
      logs: reset || status.archiveGap ? [...current.logs, {
        timestamp: new Date().toISOString(),
        code: status.archiveGap ? "archiveSegmentMissing" : status.archiveExists ? fields.recreated : fields.missing
      }].slice(-100) : current.logs
    };
  });
  return status;
}

async function checkArchive(kind) {
  try {
    const status = await refreshArchiveStatus(kind);
    return status.archiveGap ? { ok: false, error: DIAGNOSTICS.archiveSegmentMissing.message } : { ok: true };
  } catch (error) {
    if (!(error instanceof ArchiveStatusError)) throw error;
    return { ok: false, error: error.message };
  }
}

async function recordConfirmation(response, kind) {
  const fields = ARCHIVES[kind];
  let confirmed = true;
  await changeState(async (current) => {
    let status;
    if (response.archiveId !== undefined && current[fields.id] !== response.archiveId) {
      status = await requestArchiveStatus(kind);
      if (!status.archiveExists || status.archiveGap || !statusIds(status).includes(response.archiveId)) {
        confirmed = false;
        console.warn(DIAGNOSTICS.staleAcknowledgment.message);
        return { ...current, logs: [...current.logs, {
          timestamp: new Date().toISOString(), code: "staleAcknowledgment"
        }].slice(-100) };
      }
    }
    const ids = status ? statusIds(status) :
      current[fields.ids].length === 0 && response.archiveId !== undefined ? [response.archiveId] : current[fields.ids];
    const reset = response.archiveId !== undefined &&
      (current[fields.ids].length > 0 ? !continuesArchive(current[fields.ids], ids) : response.archiveCreated);
    const count = reset ? 0 : current[fields.count];
    if (count === Number.MAX_SAFE_INTEGER) throw new Error("Stored page counter exceeded its supported range");
    return {
      ...current,
      [fields.count]: count + 1,
      [fields.path]: status?.archivePath ?? response.archivePath ?? current[fields.path],
      [fields.id]: status?.archiveId ?? response.archiveId ?? current[fields.id],
      [fields.ids]: ids,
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
  return changeState((current) => ({
    ...current,
    logs: [...current.logs, { timestamp: new Date().toISOString(), code }].slice(-100)
  }));
}

async function sendCapture(kind, payload) {
  const message = { type: state.encryptTimestamps ? `${kind}-private-timestamps` : kind, [kind]: payload };
  if (new TextEncoder().encode(JSON.stringify(message)).length > 512 * 1024 - 128) {
    throw new NativeRequestError(`${kind}Invalid`);
  }
  const response = await nativeRequest(message);
  if (response?.ok === false) throw new NativeRequestError(responseError(response));
  if (!validCaptureResponse(kind, response)) throw new NativeRequestError("invalidResponse");
  return response;
}

function validCaptureResponse(kind, response) {
  const archivePath = kind === "bookmark" ? response?.bookmarksPath : response?.archivePath;
  return response?.ok === true && typeof archivePath === "string" && !!archivePath && archivePath.length <= 32767 &&
    typeof response.archiveId === "string" && /^\d+:\d+:\d+$/.test(response.archiveId) &&
    typeof response.archiveCreated === "boolean";
}

async function logCapture(code) {
  try {
    await report(code);
  } catch (error) {
    console.error("Capture confirmation log failed:", error);
    throw new NativeRequestError("captureLogUnavailable");
  }
}

async function saveSnapshot(windowId) {
  if (!Number.isInteger(windowId) || windowId < 0) throw new NativeRequestError("sessionInvalid");
  let tabs;
  try {
    tabs = await chrome.tabs.query({ windowId });
  } catch (error) {
    console.error("Session tab query failed:", error);
    throw new NativeRequestError("sessionTabsUnavailable");
  }
  if (!Array.isArray(tabs)) throw new NativeRequestError("sessionTabsUnavailable");
  const eligible = tabs.filter((tab) => !tab.incognito && typeof tab.url === "string" && /^https?:\/\//i.test(tab.url))
    .sort((a, b) => a.index - b.index);
  if (!eligible.length || eligible.length > 200 ||
      eligible.some((tab) => !Number.isInteger(tab.index) || tab.index < 0)) throw new NativeRequestError("sessionInvalid");
  const response = await sendCapture("session", {
    timestamp: new Date().toISOString(),
    tabs: eligible.map((tab) => ({ url: tab.url, title: tab.title || tab.url, index: tab.index, pinned: tab.pinned === true }))
  });
  await logCapture("sessionSaved");
  return { ok: true, archivePath: response.archivePath, tabCount: eligible.length, skippedTabCount: tabs.length - eligible.length };
}

async function saveClip(info, tab) {
  await ready;
  if (!tab || !Number.isInteger(tab.id) || tab.incognito || info.editable ||
      typeof info.selectionText !== "string" || !info.selectionText.trim() ||
      new TextEncoder().encode(info.selectionText).length > 256 * 1024 ||
      typeof info.pageUrl !== "string" || !/^https?:\/\//i.test(info.pageUrl) ||
      (info.frameUrl !== undefined && (typeof info.frameUrl !== "string" || !/^https?:\/\//i.test(info.frameUrl)))) {
    throw new NativeRequestError("clipInvalid");
  }
  if (!Number.isInteger(info.frameId) || info.frameId < 0 ||
      typeof info.frameUrl !== "string" || !/^https?:\/\//i.test(info.frameUrl) ||
      (info.frameId === 0 && info.frameUrl !== info.pageUrl)) {
    throw new NativeRequestError("clipInvalid");
  }
  const current = await bookmarkTab(tab.id);
  if (current.incognito) throw new NativeRequestError("clipInvalid");
  if (current.url !== info.pageUrl) throw new NativeRequestError("capturePageChanged");
  let result;
  try {
    result = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [info.frameId] },
      func: () => ({ text: globalThis.getSelection()?.toString() || "", url: globalThis.location.href })
    });
  } catch (error) {
    console.error("Could not verify selected frame:", error);
    throw new NativeRequestError("capturePageChanged");
  }
  if (!Array.isArray(result) || result.length !== 1 || result[0]?.frameId !== info.frameId ||
      result[0]?.result?.url !== info.frameUrl || result[0]?.result?.text !== info.selectionText) {
    throw new NativeRequestError("capturePageChanged");
  }
  const message = {
    type: state.encryptTimestamps ? "clip-private-timestamps" : "clip",
    clip: {
      timestamp: new Date().toISOString(), url: info.frameUrl, pageUrl: info.pageUrl,
      title: current.title || info.pageUrl, text: info.selectionText
    }
  };
  if (new TextEncoder().encode(JSON.stringify(message)).length > 512 * 1024 - 128) {
    throw new NativeRequestError("clipInvalid");
  }
  const response = await nativeRequest(message);
  if (response?.ok === false) throw new NativeRequestError(responseError(response));
  if (!validCaptureResponse("clip", response)) throw new NativeRequestError("invalidResponse");
  let confirmed;
  try {
    confirmed = await recordConfirmation(response, "clips");
  } catch (error) {
    console.error("Clip count update failed:", error);
    throw new NativeRequestError("clipCountUnavailable");
  }
  if (!confirmed) throw new NativeRequestError("clipCountUnavailable");
  await logCapture("clipSaved");
  if (state.captureEnabled && !state.logs.some((entry) => DIAGNOSTICS[entry.code].level === "error")) {
    chrome.action.setBadgeText({ text: "OK" });
  }
  chrome.action.setTitle({ title: `Encrypted clip append confirmed${state.captureEnabled ? "" : " - history capture paused"} - open Management for diagnostics` });
  try {
    const notices = await chrome.scripting.executeScript({
      target: typeof result[0].documentId === "string" ?
        { tabId: tab.id, documentIds: [result[0].documentId] } : { tabId: tab.id, frameIds: [info.frameId] },
      func: showCaptureNotice,
      args: ["Encrypted text clip saved."]
    });
    if (!Array.isArray(notices) || notices.length !== 1) throw new Error("Clip notice was not displayed");
  } catch (error) {
    console.error("Saved clip notice could not be displayed:", error);
    await report("clipNoticeUnavailable");
  }
}

async function selectedTab(tabId, windowId, url, requireFocus = true) {
  const tab = await bookmarkTab(tabId);
  if (tab.incognito || !tab.active || tab.windowId !== windowId || tab.url !== url) {
    throw new NativeRequestError("imageCaptureFailed");
  }
  const [active] = await chrome.tabs.query({ active: true, windowId });
  if (!active || active.id !== tabId) throw new NativeRequestError("imageCaptureFailed");
  if (requireFocus && !(await chrome.windows.get(windowId)).focused) throw new NativeRequestError("imageCaptureFailed");
  return tab;
}

async function startImageCrop(message) {
  if (!Number.isInteger(message.tabId) || !Number.isInteger(message.windowId) ||
      typeof message.url !== "string" || !/^https?:\/\//i.test(message.url)) {
    throw new NativeRequestError("imageCaptureFailed");
  }
  const previous = imageSelections.get(message.tabId);
  if (previous && previous.expires > Date.now()) throw new NativeRequestError("imageCaptureFailed");
  try {
    // The popup can temporarily take focus; capture still requires a focused window.
    await selectedTab(message.tabId, message.windowId, message.url, false);
  } catch (error) {
    if (error instanceof NativeRequestError) throw error;
    console.error("Could not verify the selected tab:", error);
    throw new NativeRequestError("imageCaptureFailed");
  }
  if (imageSelections.get(message.tabId)?.expires > Date.now()) throw new NativeRequestError("imageCaptureFailed");
  const selection = { windowId: message.windowId, url: message.url, token: crypto.randomUUID(),
    expires: Date.now() + 60000, documentId: null, injectedDocumentId: null };
  imageSelections.set(message.tabId, selection);
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId: message.tabId }, files: ["capture-notice.js", "crop-selector.js"] });
    if (!Array.isArray(results) || results.length !== 1 || typeof results[0].documentId !== "string" ||
        (selection.documentId !== null && selection.documentId !== results[0].documentId)) {
      throw new Error("Image selector did not start in the expected document");
    }
    selection.injectedDocumentId = results[0].documentId;
    setTimeout(() => {
      if (imageSelections.get(message.tabId) === selection) imageSelections.delete(message.tabId);
    }, 60000);
  } catch (error) {
    imageSelections.delete(message.tabId);
    console.error("Could not start image selection:", error);
    throw new NativeRequestError("imageSelectorUnavailable");
  }
  return { ok: true };
}

function registerImageCrop(sender) {
  const pending = imageSelections.get(sender.tab?.id);
  if (!pending || pending.expires <= Date.now() || pending.documentId !== null ||
      sender.frameId !== 0 || !sender.documentId || sender.url !== pending.url ||
      (pending.injectedDocumentId !== null && sender.documentId !== pending.injectedDocumentId)) {
    throw new NativeRequestError("imageCaptureFailed");
  }
  pending.documentId = sender.documentId;
  return { ok: true, token: pending.token };
}

async function captureViewport(tabId, pending, rect) {
  if (!rect || !rect.viewport || ![rect.x, rect.y, rect.width, rect.height, rect.viewport.width,
    rect.viewport.height, rect.viewport.scrollX, rect.viewport.scrollY, rect.viewport.dpr].every(Number.isFinite) ||
      rect.x < 0 || rect.y < 0 || rect.width < 2 || rect.height < 2 ||
      rect.viewport.width <= 0 || rect.viewport.height <= 0 || rect.viewport.dpr <= 0 ||
      rect.x + rect.width > rect.viewport.width || rect.y + rect.height > rect.viewport.height) {
    throw new NativeRequestError("imageInvalid");
  }
  async function checkViewport() {
    const results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => ({ width: innerWidth, height: innerHeight, scrollX, scrollY, dpr: devicePixelRatio })
    });
    const current = results?.[0];
    if (!Array.isArray(results) || results.length !== 1 || current.documentId !== pending.documentId ||
        !current.result || Object.keys(rect.viewport).some((key) => current.result[key] !== rect.viewport[key])) {
      throw new NativeRequestError("imageCaptureFailed");
    }
  }
  try {
    const tab = await selectedTab(tabId, pending.windowId, pending.url);
    await checkViewport();
    const screenshot = await chrome.tabs.captureVisibleTab(pending.windowId, { format: "png" });
    await selectedTab(tabId, pending.windowId, pending.url);
    await checkViewport();
    if (typeof screenshot !== "string" || !screenshot.startsWith("data:image/png;base64,")) {
      throw new NativeRequestError("imageCaptureFailed");
    }
    const bitmap = await createImageBitmap(await (await fetch(screenshot)).blob());
    try {
      const left = Math.floor(rect.x * bitmap.width / rect.viewport.width);
      const top = Math.floor(rect.y * bitmap.height / rect.viewport.height);
      const right = Math.ceil((rect.x + rect.width) * bitmap.width / rect.viewport.width);
      const bottom = Math.ceil((rect.y + rect.height) * bitmap.height / rect.viewport.height);
      const width = right - left;
      const height = bottom - top;
      if (width < 1 || height < 1 || right > bitmap.width || bottom > bitmap.height ||
          width * height > 16000000) throw new NativeRequestError("imageInvalid");
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d");
      if (!context) throw new NativeRequestError("imageCaptureFailed");
      context.drawImage(bitmap, left, top, width, height, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      if (blob.type !== "image/png" || blob.size > MAX_IMAGE_BYTES) throw new NativeRequestError("imageInvalid");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 32768) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      }
      const imageB64 = btoa(binary);
      bytes.fill(0);
      const image = { timestamp: new Date().toISOString(), url: tab.url, title: tab.title || tab.url,
        width, height, imageB64 };
      if (new TextEncoder().encode(JSON.stringify(image)).length > 8 * 1024 * 1024 - 128) {
        throw new NativeRequestError("imageInvalid");
      }
      return image;
    } finally {
      bitmap.close();
    }
  } catch (error) {
    if (error instanceof NativeRequestError) throw error;
    console.error("Image capture failed:", error);
    throw new NativeRequestError("imageCaptureFailed");
  }
}

async function completeImageCrop(message, sender) {
  const pending = imageSelections.get(sender.tab?.id);
  if (!pending || pending.expires <= Date.now() || pending.token !== message.token ||
      sender.frameId !== 0 || sender.documentId !== pending.documentId || sender.url !== pending.url) {
    throw new NativeRequestError("imageCaptureFailed");
  }
  imageSelections.delete(sender.tab.id);
  if (message.selection === null) return { ok: true };
  const image = await captureViewport(sender.tab.id, pending, message.selection);
  const response = await nativeRequest({
    type: state.encryptTimestamps ? "image-private-timestamps" : "image", image
  });
  if (response?.ok === false) throw new NativeRequestError(responseError(response));
  if (!validCaptureResponse("image", response)) throw new NativeRequestError("invalidResponse");
  let confirmed;
  try {
    confirmed = await recordConfirmation(response, "images");
  } catch (error) {
    console.error("Image count update failed:", error);
    throw new NativeRequestError("imageCountUnavailable");
  }
  if (!confirmed) throw new NativeRequestError("imageCountUnavailable");
  await logCapture("imageSaved");
  if (state.captureEnabled && !state.logs.some((entry) => DIAGNOSTICS[entry.code].level === "error")) {
    chrome.action.setBadgeText({ text: "OK" });
  }
  chrome.action.setTitle({ title: "Encrypted image clip saved - open Management for diagnostics" });
  return { ok: true };
}

function imageCropHeartbeat(message, sender) {
  const pending = imageSelections.get(sender.tab?.id);
  if (!pending || pending.expires <= Date.now() || pending.token !== message.token ||
      sender.frameId !== 0 || sender.documentId !== pending.documentId || sender.url !== pending.url) {
    throw new NativeRequestError("imageCaptureFailed");
  }
  return { ok: true };
}

chrome.runtime.onInstalled.addListener(() => {
  for (const menu of [
    { id: "save-encrypted-clip", title: "Save encrypted clip", contexts: ["selection"] },
    { id: "crop-encrypted-image", title: "Crop encrypted image", contexts: ["page", "image", "selection", "link", "video", "audio"] }
  ]) {
    chrome.contextMenus.create({
      ...menu, documentUrlPatterns: ["http://*/*", "https://*/*"]
    }, () => {
      if (chrome.runtime.lastError) report("contextMenuFailed").catch(storageFailure);
    });
  }
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!["save-encrypted-clip", "crop-encrypted-image"].includes(info.menuItemId)) return;
  const capture = info.menuItemId === "save-encrypted-clip" ? saveClip(info, tab) :
    ready.then(() => startImageCrop({ tabId: tab?.id, windowId: tab?.windowId, url: info.pageUrl }));
  capture.catch(async (error) => {
    if (error instanceof NativeRequestError) {
      await report(error.code);
      chrome.action.setBadgeText({ text: "!" });
      chrome.action.setTitle({ title: error.message });
    }
    else storageFailure(error);
  }).catch(storageFailure);
});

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
  const response = await sendCapture("bookmark", {
    timestamp: new Date().toISOString(),
    url: tab.url,
    title: message.title.trim() || tab.title || tab.url
  });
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
  const imageSelector = ["image-crop-register", "image-crop-complete", "image-crop-heartbeat"].includes(message?.type);
  if (!popup && sender.url !== chrome.runtime.getURL("management.html") && !imageSelector) return;
  (async () => {
    await ready;
    if (imageSelector) {
      respond(message.type === "image-crop-register" ? registerImageCrop(sender) :
        message.type === "image-crop-heartbeat" ? imageCropHeartbeat(message, sender) : await completeImageCrop(message, sender));
      return;
    }
    if (popup) {
      if (message?.type === "get-popup-state") {
        const bookmarksCheck = await checkArchive("bookmarks");
        respond({
          ok: true, encryptTimestamps: state.encryptTimestamps, captureEnabled: state.captureEnabled,
          storedBookmarkCount: state.storedBookmarkCount, bookmarksPath: state.bookmarksPath, bookmarksCheck
        });
      } else if (message?.type === "save-bookmark") {
        respond(await saveBookmark(message));
      } else if (message?.type === "save-session") {
        respond(await saveSnapshot(message.windowId));
      } else if (message?.type === "start-image-crop") {
        respond(await startImageCrop(message));
      } else {
        throw new Error("Invalid popup request");
      }
      return;
    }
    let archiveCheck = null;
    let bookmarksCheck = null;
    let clipsCheck = null;
    let imagesCheck = null;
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
    } else if (message?.type === "set-exclusions") {
      const exclusionDomains = normalizeDomains(message.domains);
      await changeState((current) => ({
        ...current, exclusionDomains,
        logs: [...current.logs, { timestamp: new Date().toISOString(), code: "exclusionsUpdated" }].slice(-100)
      }));
    } else if (message?.type === "clear-logs") {
      await changeState((current) => ({ ...current, logs: [] }));
    } else if (message?.type === "get-state") {
      archiveCheck = await checkArchive("history");
      bookmarksCheck = await checkArchive("bookmarks");
      clipsCheck = await checkArchive("clips");
      imagesCheck = await checkArchive("images");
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
      storedClipCount: state.storedClipCount,
      storedImageCount: state.storedImageCount,
      archivePath: state.archivePath,
      archiveCheck,
      bookmarksPath: state.bookmarksPath,
      bookmarksCheck,
      clipsPath: state.clipsPath,
      clipsCheck,
      imagesPath: state.imagesPath,
      imagesCheck,
      exclusionDomains: state.exclusionDomains,
      healthCheck,
      logs: state.logs.map((entry) => ({ ...entry, ...DIAGNOSTICS[entry.code] }))
    });
  })().catch((error) => {
    if ((popup || imageSelector) && error instanceof NativeRequestError) {
      report(error.code).catch(storageFailure);
      respond({ ok: false, error: error.message, uncertain: ["nativeTimeout", "invalidResponse", "bookmarkCountUnavailable", "imageCountUnavailable", "captureLogUnavailable"].includes(error.code) });
    } else if (error instanceof ExclusionError) {
      console.error("Invalid domain exclusions:", error.message);
      respond({ ok: false, error: error.message });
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
    if (state.exclusionDomains.length) {
      let hostname;
      try {
        hostname = new URL(event.url).hostname.toLowerCase().replace(/\.$/, "");
      } catch {
        report("visitInvalid").catch(storageFailure);
        return;
      }
      if (state.exclusionDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))) return;
    }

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
