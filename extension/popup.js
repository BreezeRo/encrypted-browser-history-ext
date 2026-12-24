"use strict";

const title = document.getElementById("bookmark-title");
const pageUrl = document.getElementById("page-url");
const save = document.getElementById("save-bookmark");
const status = document.getElementById("status");
const timestampMode = document.getElementById("timestamp-mode");
const bookmarksPath = document.getElementById("bookmarks-path");
const bookmarkCount = document.getElementById("stored-bookmark-count");
let currentTab;
let busy = false;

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
    title.disabled = save.disabled = false;
  } catch (error) {
    pageUrl.textContent = "No eligible page selected.";
    showError(error.message);
  }
}

document.getElementById("bookmark-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || save.disabled || !currentTab) return;
  busy = true;
  title.disabled = save.disabled = true;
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
    save.textContent = "Saved";
  } catch (error) {
    showError(`Could not confirm bookmark save: ${error.message}`);
  } finally {
    busy = false;
    title.disabled = save.disabled = !retryAllowed;
  }
});

document.getElementById("open-management").addEventListener("click", () => {
  chrome.runtime.openOptionsPage().catch((error) => showError(`Could not open Management: ${error.message}`));
});

initialize();
