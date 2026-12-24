"use strict";

const capture = document.getElementById("capture-enabled");
const encryptTimestamps = document.getElementById("encrypt-timestamps");
const clear = document.getElementById("clear-logs");
const refresh = document.getElementById("refresh");
const status = document.getElementById("status");
const logs = document.getElementById("logs");
const empty = document.getElementById("empty-logs");
const pageCount = document.getElementById("stored-page-count");
const archivePath = document.getElementById("archive-path");
const healthButton = document.getElementById("health-check");
const healthStatus = document.getElementById("health-status");
const healthChecks = document.getElementById("health-checks");
const HEALTH_LABELS = {
  nativeHost: "Native host connection and protocol",
  crypto: "X25519, ML-KEM-768, and AES-256-GCM",
  publicKeys: "Recipient public keys",
  archive: "Archive directory and file access",
  lock: "Archive lock availability"
};
let busy = false;
let refreshPending = false;

async function request(message) {
  if (busy) return;
  busy = true;
  capture.disabled = encryptTimestamps.disabled = clear.disabled = refresh.disabled = healthButton.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (!response?.ok) throw new Error(response?.error || "Management service did not respond.");
    if (!Number.isSafeInteger(response.storedPageCount) || response.storedPageCount < 0) {
      throw new Error("Management service returned an invalid stored page count. Reload the extension.");
    }
    if (typeof response.encryptTimestamps !== "boolean") {
      throw new Error("Management service returned an invalid timestamp setting. Reload the extension.");
    }
    pageCount.textContent = response.storedPageCount.toLocaleString();
    archivePath.textContent = response.archivePath || "Not reported yet. Refresh to check the native host.";
    capture.checked = response.captureEnabled;
    encryptTimestamps.checked = response.encryptTimestamps;
    if (response.healthCheck) {
      healthStatus.textContent = response.healthCheck.ok ? "All setup checks passed." : "One or more setup checks failed.";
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
    status.textContent = response.captureEnabled ?
      "Capture enabled. Check diagnostics for reported failures; this is not proof that every visit was archived." :
      "Capture paused. New visits will not be archived.";
    status.dataset.error = "false";
    if (response.archiveCheck?.ok === false) {
      status.textContent = `Archive check failed: ${response.archiveCheck.error} Settings and diagnostics remain available.`;
      status.dataset.error = "true";
    }
    capture.disabled = false;
    encryptTimestamps.disabled = false;
    healthButton.disabled = false;
    clear.disabled = response.logs.length === 0;
  } catch (error) {
    status.textContent = `Unable to access management: ${error.message}`;
    status.dataset.error = "true";
    pageCount.textContent = "Unavailable";
    archivePath.textContent = "Unavailable";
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
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.management) return;
  if (busy) refreshPending = true;
  else request({ type: "get-state" });
});
request({ type: "get-state" });
