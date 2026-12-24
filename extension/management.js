"use strict";

const capture = document.getElementById("capture-enabled");
const encryptTimestamps = document.getElementById("encrypt-timestamps");
const clear = document.getElementById("clear-logs");
const refresh = document.getElementById("refresh");
const status = document.getElementById("status");
const logs = document.getElementById("logs");
const empty = document.getElementById("empty-logs");
const pageCount = document.getElementById("stored-page-count");
const bookmarkCount = document.getElementById("stored-bookmark-count");
const clipCount = document.getElementById("stored-clip-count");
const imageCount = document.getElementById("stored-image-count");
const archivePath = document.getElementById("archive-path");
const bookmarksPath = document.getElementById("bookmarks-path");
const clipsPath = document.getElementById("clips-path");
const imagesPath = document.getElementById("images-path");
const healthButton = document.getElementById("health-check");
const healthStatus = document.getElementById("health-status");
const healthChecks = document.getElementById("health-checks");
const domains = document.getElementById("exclusion-domains");
const saveExclusions = document.getElementById("save-exclusions");
const HEALTH_LABELS = {
  nativeHost: "Native host connection and protocol",
  crypto: "X25519, ML-KEM-768, and AES-256-GCM",
  publicKeys: "Recipient public keys",
  archive: "All retained archive segments",
  lock: "History, bookmark, session, clip, and image locks"
};
let busy = false;
let refreshPending = false;
let rulesDirty = false;

async function request(message) {
  if (busy) return;
  busy = true;
  capture.disabled = encryptTimestamps.disabled = clear.disabled = refresh.disabled = healthButton.disabled = true;
  domains.disabled = saveExclusions.disabled = true;
  let stateAvailable = false;
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (!response?.ok) throw new Error(response?.error || "Management service did not respond.");
    if (!Number.isSafeInteger(response.storedPageCount) || response.storedPageCount < 0) {
      throw new Error("Management service returned an invalid stored page count. Reload the extension.");
    }
    if (!Number.isSafeInteger(response.storedBookmarkCount) || response.storedBookmarkCount < 0) {
      throw new Error("Management service returned an invalid bookmark count. Reload the extension.");
    }
    if (!Number.isSafeInteger(response.storedClipCount) || response.storedClipCount < 0) {
      throw new Error("Management service returned an invalid clip count. Reload the extension.");
    }
    if (!Number.isSafeInteger(response.storedImageCount) || response.storedImageCount < 0) {
      throw new Error("Management service returned an invalid image count. Reload the extension.");
    }
    if (typeof response.encryptTimestamps !== "boolean") {
      throw new Error("Management service returned an invalid timestamp setting. Reload the extension.");
    }
    if (!Array.isArray(response.exclusionDomains) || response.exclusionDomains.some((domain) => typeof domain !== "string")) {
      throw new Error("Management service returned invalid domain exclusions. Reload the extension.");
    }
    stateAvailable = true;
    if (!rulesDirty || message.type === "set-exclusions") {
      domains.value = response.exclusionDomains.join("\n");
      rulesDirty = false;
    }
    pageCount.textContent = response.storedPageCount.toLocaleString();
    bookmarkCount.textContent = response.storedBookmarkCount.toLocaleString();
    clipCount.textContent = response.storedClipCount.toLocaleString();
    imageCount.textContent = response.storedImageCount.toLocaleString();
    archivePath.textContent = response.archivePath || "Not reported yet.";
    bookmarksPath.textContent = response.bookmarksPath || "Not reported yet.";
    clipsPath.textContent = response.clipsPath || "Not reported yet.";
    imagesPath.textContent = response.imagesPath || "Not reported yet.";
    capture.checked = response.captureEnabled;
    encryptTimestamps.checked = response.encryptTimestamps;
    if (response.healthCheck) {
      healthStatus.textContent = response.healthCheck.ok ? "All setup checks passed." : "One or more setup checks failed.";
      healthStatus.dataset.error = String(!response.healthCheck.ok);
      if (!response.healthCheck.ok) document.getElementById("health-details").open = true;
      healthChecks.replaceChildren();
      for (const check of response.healthCheck.checks) {
        const item = document.createElement("li");
        item.textContent = `${check.ok ? "PASS" : "FAIL"}: ${HEALTH_LABELS[check.id]}${check.message ? ` - ${check.message}` : ""}`;
        healthChecks.append(item);
      }
    }
    logs.replaceChildren();
    for (const entry of [...response.logs].reverse()) {
      const item = document.createElement("li");
      const time = document.createElement("time");
      time.dateTime = entry.timestamp;
      time.textContent = new Date(entry.timestamp).toLocaleString();
      const detail = document.createElement("span");
      detail.textContent = `${entry.level.toUpperCase()}: ${entry.message}`;
      item.append(time, detail);
      logs.append(item);
    }
    empty.hidden = response.logs.length !== 0;
    const issues = response.logs.filter((entry) => entry.level !== "info").length;
    status.textContent = `Capture ${response.captureEnabled ? "on" : "paused"}.${issues ? ` ${issues} issue${issues === 1 ? "" : "s"} logged.` : ""}`;
    status.dataset.error = String(issues > 0);
    const failures = [["History", response.archiveCheck], ["Bookmarks", response.bookmarksCheck],
      ["Clips", response.clipsCheck], ["Images", response.imagesCheck]]
      .filter(([, check]) => check?.ok === false)
      .map(([label, check]) => `${label} check failed: ${check.error}`);
    if (failures.length) {
      status.textContent = failures.join(" ");
      status.dataset.error = "true";
    }
    capture.disabled = false;
    encryptTimestamps.disabled = false;
    healthButton.disabled = false;
    clear.disabled = response.logs.length === 0;
    domains.disabled = saveExclusions.disabled = false;
  } catch (error) {
    if (message.type === "set-exclusions" && !stateAvailable) {
      status.textContent = `Could not save exclusions: ${error.message}`;
      status.dataset.error = "true";
      const editable = error.message.startsWith("Enter up to 100 domain names");
      capture.disabled = encryptTimestamps.disabled = healthButton.disabled = !editable;
      domains.disabled = saveExclusions.disabled = !editable;
      clear.disabled = logs.children.length === 0;
      return;
    }
    status.textContent = `Unable to access management: ${error.message}`;
    status.dataset.error = "true";
    pageCount.textContent = "Unavailable";
    bookmarkCount.textContent = "Unavailable";
    clipCount.textContent = "Unavailable";
    imageCount.textContent = "Unavailable";
    archivePath.textContent = "Unavailable";
    bookmarksPath.textContent = "Unavailable";
    clipsPath.textContent = "Unavailable";
    imagesPath.textContent = "Unavailable";
    if (message.type === "health-check") {
      healthStatus.textContent = "Health check could not be completed.";
      healthChecks.replaceChildren();
    }
    logs.replaceChildren();
    empty.hidden = true;
  } finally {
    refresh.disabled = false;
    busy = false;
    if (refreshPending) {
      refreshPending = false;
      request({ type: "get-state" });
    }
  }
}

capture.addEventListener("change", () => request({ type: "set-enabled", enabled: capture.checked }));
encryptTimestamps.addEventListener("change", () => request({
  type: "set-encrypt-timestamps", enabled: encryptTimestamps.checked
}));
clear.addEventListener("click", () => request({ type: "clear-logs" }));
refresh.addEventListener("click", () => request({ type: "get-state" }));
healthButton.addEventListener("click", () => request({ type: "health-check" }));
domains.addEventListener("input", () => { rulesDirty = true; });
saveExclusions.addEventListener("click", () => request({
  type: "set-exclusions", domains: domains.value.split(/\r?\n/).map((domain) => domain.trim()).filter(Boolean)
}));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.management) return;
  if (busy) refreshPending = true;
  else request({ type: "get-state" });
});
request({ type: "get-state" });
