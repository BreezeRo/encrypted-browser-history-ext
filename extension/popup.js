"use strict";

const title = document.getElementById("bookmark-title");
const pageUrl = document.getElementById("page-url");
const save = document.getElementById("save-bookmark");
const status = document.getElementById("status");
const timestampMode = document.getElementById("timestamp-mode");
const bookmarksPath = document.getElementById("bookmarks-path");
const bookmarkCount = document.getElementById("stored-bookmark-count");
const snapshot = document.getElementById("save-session");
const cropImage = document.getElementById("crop-image");
const capturePath = document.getElementById("capture-path");
let currentTab;
let busy = false;
let bookmarkEligible = false;
let bookmarkDone = false;
let snapshotWindow = null;
let snapshotDone = false;

function updateButtons() {
  title.disabled = save.disabled = busy || bookmarkDone || !bookmarkEligible;
  snapshot.disabled = busy || snapshotDone || snapshotWindow === null;
  cropImage.disabled = busy || !bookmarkEligible || !Number.isInteger(currentTab?.windowId);
}

function showError(message) {
  status.textContent = message;
  status.dataset.error = "true";
}

function displayArchive(count, path) {
  if (!Number.isSafeInteger(count) || count < 0 ||
      (path !== null && (typeof path !== "string" || !path))) {
    throw new Error("Invalid bookmark count or archive path. Reload the extension.");
  }
  bookmarkCount.textContent = count.toLocaleString();
  bookmarksPath.textContent = path || "";
  bookmarksPath.hidden = path === null;
}

async function initialize() {
  try {
    const [tabs, settings] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      chrome.runtime.sendMessage({ type: "get-popup-state" })
    ]);
    if (!settings?.ok || typeof settings.encryptTimestamps !== "boolean" || typeof settings.captureEnabled !== "boolean") {
      throw new Error(settings?.error || "Settings unavailable. Reload the extension.");
    }
    displayArchive(settings.storedBookmarkCount, settings.bookmarksPath);
    timestampMode.textContent = `Archive time ${settings.encryptTimestamps ? "encrypted" : "visible"}.`;
    currentTab = tabs[0];
    if (currentTab && !currentTab.incognito && Number.isInteger(currentTab.windowId) && currentTab.windowId >= 0) {
      snapshotWindow = currentTab.windowId;
    }
    if (!currentTab || !Number.isInteger(currentTab.id) || currentTab.incognito ||
        typeof currentTab.url !== "string" || !/^https?:\/\//i.test(currentTab.url)) {
      throw new Error("Open a regular HTTP(S) page to save a bookmark. InPrivate and browser-internal pages are excluded.");
    }
    title.value = currentTab.title || currentTab.url;
    pageUrl.textContent = currentTab.url;
    status.textContent = settings.captureEnabled ?
      "Ready to save." : "History paused. Bookmarks still work.";
    if (settings.bookmarksCheck?.ok === false) {
      showError(`Archive check failed: ${settings.bookmarksCheck.error} The saved count may be stale.`);
    }
    bookmarkEligible = true;
  } catch (error) {
    pageUrl.textContent = "No eligible page selected.";
    showError(error.message);
  } finally {
    updateButtons();
  }
}

document.getElementById("bookmark-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || save.disabled || !currentTab) return;
  busy = true;
  updateButtons();
  status.textContent = "Encrypting and saving...";
  status.dataset.error = "false";
  let retryAllowed = false;
  try {
    const response = await chrome.runtime.sendMessage({
      type: "save-bookmark", tabId: currentTab.id, url: currentTab.url, title: title.value
    });
    if (!response?.ok) {
      retryAllowed = !response?.uncertain;
      throw new Error(response?.error || "Native host did not confirm the bookmark save.");
    }
    if (typeof response.bookmarksPath !== "string" || !response.bookmarksPath) {
      throw new Error("Native host returned an invalid bookmark confirmation.");
    }
    displayArchive(response.storedBookmarkCount, response.bookmarksPath);
    status.textContent = "Encrypted bookmark saved.";
    bookmarkDone = true;
    save.textContent = "Saved";
  } catch (error) {
    showError(`Could not confirm bookmark save: ${error.message}`);
  } finally {
    busy = false;
    if (!retryAllowed) bookmarkDone = true;
    updateButtons();
  }
});

snapshot.addEventListener("click", async () => {
  if (busy || snapshot.disabled || snapshotWindow === null) return;
  busy = true;
  updateButtons();
  status.textContent = "Encrypting window snapshot...";
  status.dataset.error = "false";
  let retryAllowed = false;
  try {
    const response = await chrome.runtime.sendMessage({ type: "save-session", windowId: snapshotWindow });
    if (!response?.ok) {
      retryAllowed = !response?.uncertain;
      throw new Error(response?.error || "Native host did not confirm the snapshot.");
    }
    if (!Number.isSafeInteger(response.tabCount) || response.tabCount < 1 || response.tabCount > 200 ||
        !Number.isSafeInteger(response.skippedTabCount) || response.skippedTabCount < 0 ||
        typeof response.archivePath !== "string" || !response.archivePath) throw new Error("Invalid snapshot confirmation.");
    status.textContent = `Encrypted snapshot append confirmed: ${response.tabCount} tab${response.tabCount === 1 ? "" : "s"}.${response.skippedTabCount ? ` ${response.skippedTabCount} ineligible tab${response.skippedTabCount === 1 ? "" : "s"} skipped.` : ""}`;
    capturePath.textContent = response.archivePath;
    capturePath.hidden = false;
    snapshot.textContent = "Snapshot confirmed";
  } catch (error) {
    showError(`Could not confirm snapshot: ${error.message}`);
  } finally {
    busy = false;
    if (!retryAllowed) snapshotDone = true;
    updateButtons();
  }
});

cropImage.addEventListener("click", async () => {
  if (busy || cropImage.disabled || !currentTab) return;
  busy = true;
  updateButtons();
  status.textContent = "Starting image selection...";
  status.dataset.error = "false";
  try {
    const response = await chrome.runtime.sendMessage({
      type: "start-image-crop", tabId: currentTab.id, windowId: currentTab.windowId, url: currentTab.url
    });
    if (!response?.ok) throw new Error(response?.error || "Could not start image selection.");
    window.close();
  } catch (error) {
    showError(`Could not start image selection: ${error.message}`);
  } finally {
    busy = false;
    updateButtons();
  }
});

document.getElementById("open-management").addEventListener("click", () => {
  chrome.runtime.openOptionsPage().catch((error) => showError(`Could not open Management: ${error.message}`));
});

initialize();
