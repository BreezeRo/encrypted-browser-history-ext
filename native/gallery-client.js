"use strict";

const byId = (id) => document.getElementById(id);
let token;
let page = 0;
let pages = 1;
let idleTimer;
let sessionTimer;
let idleMs;
let locked = false;
let loading = false;
let kind = "history";
const LABELS = { history: "History", bookmarks: "Favorites", clips: "Clips", sessions: "Sessions", images: "Images" };
const imageUrls = new Set();
let imageRequests;

function clearRecords() {
  imageRequests?.abort();
  for (const image of byId("records").querySelectorAll("img")) image.removeAttribute("src");
  byId("records").replaceChildren();
  for (const url of imageUrls) URL.revokeObjectURL(url);
  imageUrls.clear();
}

function clearView() {
  clearTimeout(idleTimer);
  clearTimeout(sessionTimer);
  clearRecords();
  byId("viewer").hidden = true;
  byId("unlock").hidden = true;
  byId("lock").hidden = true;
  byId("search").value = "";
  byId("from").value = "";
  byId("to").value = "";
  byId("code").value = "";
  byId("count").textContent = "";
  byId("page").textContent = "";
  for (const button of byId("kinds").querySelectorAll("button")) button.textContent = LABELS[button.dataset.kind];
  byId("status").textContent = "Locked. Restart the reader in the terminal to view again.";
}

async function lock(reason) {
  if (locked) return;
  locked = true;
  clearView();
  if (typeof reason === "string") byId("status").textContent = `${reason} Restart the reader in the terminal.`;
  const credential = token;
  token = null;
  if (credential) {
    try {
      const response = await fetch("/lock", { method: "POST", headers: { Authorization: `Bearer ${credential}` },
        credentials: "omit", cache: "no-store", keepalive: true });
      if (!response.ok) throw new Error("Lock was not confirmed");
    } catch {
      byId("status").textContent = "View cleared, but server lock was not confirmed. Stop the reader with Ctrl+C.";
    }
  }
}

async function loadImage(image, id, signal) {
  try {
    const response = await fetch(`/image/${id}`, { headers: { Authorization: `Bearer ${token}` },
      credentials: "omit", cache: "no-store", signal });
    if (!response.ok || response.headers.get("content-type") !== "image/png") throw new Error("Image unavailable");
    const blob = await response.blob();
    if (locked || signal.aborted || !image.isConnected) return;
    const url = URL.createObjectURL(blob);
    imageUrls.add(url);
    image.src = url;
  } catch {
    if (!signal.aborted && !locked) await lock("Could not decrypt or load an image. The view was cleared.");
  }
}

function touch() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(lock, idleMs);
}

function addText(parent, tag, text) {
  const element = document.createElement(tag);
  element.textContent = text || "";
  parent.append(element);
  return element;
}

function addOpenLink(parent, url) {
  if (!url || !["http:", "https:"].includes(new URL(url).protocol)) return;
  const link = addText(parent, "a", "Open site");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.referrerPolicy = "no-referrer";
  link.addEventListener("click", (event) => {
    if (!confirm("Opening this archived address creates fresh browsing activity. Continue?")) event.preventDefault();
  });
}

function updateKinds(counts) {
  for (const button of byId("kinds").querySelectorAll("button")) {
    button.textContent = `${LABELS[button.dataset.kind]} (${counts[button.dataset.kind]})`;
    button.setAttribute("aria-pressed", String(button.dataset.kind === kind));
  }
}

function addDetails(parent, item, recordKind, signal) {
  const details = document.createElement("details");
  addText(details, "summary", recordKind === "clips" ? "Read full clip" : "Show tabs");
  let requested = false;
  details.addEventListener("toggle", async () => {
    if (!details.open || requested || locked) return;
    requested = true;
    const content = addText(details, "div", "Loading...");
    try {
      const response = await fetch(`/record/${recordKind}/${item.id}`, { headers: { Authorization: `Bearer ${token}` },
        credentials: "omit", cache: "no-store", signal });
      if (!response.ok) throw new Error("Record unavailable");
      const data = await response.json();
      if (locked || signal.aborted || !details.isConnected) return;
      content.replaceChildren();
      if (recordKind === "clips") {
        addText(content, "pre", data.text);
        if (data.pageUrl !== data.url) {
          addText(content, "p", `Containing page: ${data.pageUrl}`);
          addOpenLink(content, data.pageUrl);
        }
      } else {
        const list = document.createElement("ol");
        for (const tab of data.tabs) {
          const row = document.createElement("li");
          addText(row, "strong", `${tab.pinned ? "Pinned: " : ""}${tab.title || tab.url}`);
          addText(row, "p", tab.url);
          addOpenLink(row, tab.url);
          list.append(row);
        }
        content.append(list);
      }
      touch();
    } catch {
      if (!signal.aborted && !locked) await lock("Could not read the record. The view was cleared.");
    }
  });
  parent.append(details);
}

function renderItem(item, signal) {
  const isImage = kind === "images";
  const container = document.createElement(isImage ? "figure" : "article");
  const caption = isImage ? document.createElement("figcaption") : container;
  if (isImage) {
    const image = document.createElement("img");
    image.alt = item.title || "Image clip";
    image.addEventListener("error", () => {
      if (!locked && image.isConnected) lock("Could not display an image. The view was cleared.");
    });
    container.append(image);
    loadImage(image, item.id, signal);
  }
  addText(caption, "strong", kind === "sessions" ? `${item.tabCount} tabs` : item.title || item.url);
  if (item.url) {
    addText(caption, "p", item.url);
    addOpenLink(caption, item.url);
  }
  addText(caption, "p", `${new Date(item.timestamp).toLocaleString()}${isImage ? ` - ${item.width} x ${item.height}` :
    item.transitionType ? ` - ${item.transitionType}` : ""}`);
  if (kind === "clips") addText(caption, "pre", item.preview);
  if (kind === "clips" || kind === "sessions") addDetails(caption, item, kind, signal);
  if (isImage) container.append(caption);
  return container;
}

async function load() {
  if (loading || locked) return;
  loading = true;
  clearRecords();
  imageRequests = new AbortController();
  for (const control of document.querySelectorAll("#filters input, #filters select, #filters button, #kinds button")) control.disabled = true;
  byId("status").textContent = "Loading...";
  try {
    const query = new URLSearchParams({ kind, q: byId("search").value, sort: byId("sort").value,
      group: byId("group").checked ? "site" : "none", page: String(page), from: byId("from").value, to: byId("to").value });
    const response = await fetch(`/api/records?${query}`, { headers: { Authorization: `Bearer ${token}` },
      credentials: "omit", cache: "no-store" });
    if (!response.ok) throw new Error("Gallery unavailable");
    const data = await response.json();
    if (locked) return;
    page = data.page;
    pages = data.pages;
    updateKinds(data.counts);
    byId("count").textContent = `${data.total} ${kind === "images" ? `image${data.total === 1 ? "" : "s"}` :
      `record${data.total === 1 ? "" : "s"}`}`;
    byId("records").classList.toggle("list", kind !== "images");
    byId("page").textContent = `${page + 1} / ${pages}`;
    byId("previous").disabled = page === 0;
    byId("next").disabled = page + 1 >= pages;
    let site;
    for (const item of data.items) {
      if (byId("group").checked && site !== item.site) {
        site = item.site;
        const heading = document.createElement("h2");
        heading.textContent = site;
        byId("records").append(heading);
      }
      byId("records").append(renderItem(item, imageRequests.signal));
    }
    byId("status").textContent = "Locks after 5 minutes without gallery navigation, or 30 minutes maximum. Site groups may span pages.";
    touch();
  } catch {
    await lock("Could not load the gallery. The view was cleared.");
  } finally {
    loading = false;
    for (const control of document.querySelectorAll("#filters input, #filters select, #filters button, #kinds button")) control.disabled = false;
  }
}

byId("unlock").addEventListener("submit", async (event) => {
  event.preventDefault();
  const code = byId("code").value;
  byId("code").value = "";
  byId("unlock").querySelector("button").disabled = true;
  try {
    const response = await fetch("/unlock", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }), credentials: "omit", cache: "no-store" });
    if (!response.ok) throw new Error("Invalid or already used code. Check the terminal.");
    const data = await response.json();
    token = data.token;
    idleMs = data.idleMs;
    kind = Object.keys(LABELS).find((name) => data.counts[name] > 0) || "history";
    updateKinds(data.counts);
    if (locked) {
      locked = false;
      await lock();
      return;
    }
    sessionTimer = setTimeout(lock, data.remainingMs);
    byId("unlock").hidden = true;
    byId("viewer").hidden = false;
    byId("lock").hidden = false;
    await load();
  } catch (error) {
    byId("status").textContent = error.message;
  } finally {
    byId("unlock").querySelector("button").disabled = false;
  }
});
byId("filters").addEventListener("submit", (event) => {
  event.preventDefault();
  if (byId("from").value && byId("to").value && byId("from").value > byId("to").value) {
    byId("status").textContent = "From date must not be later than To date.";
    return;
  }
  if (!loading) { page = 0; load(); }
});
for (const button of byId("kinds").querySelectorAll("button")) {
  button.addEventListener("click", () => { if (!loading && !locked) { kind = button.dataset.kind; page = 0; load(); } });
}
byId("previous").addEventListener("click", () => { if (!loading && page > 0) { page--; load(); } });
byId("next").addEventListener("click", () => { if (!loading && page + 1 < pages) { page++; load(); } });
byId("lock").addEventListener("click", lock);
addEventListener("pagehide", () => { lock(); });
addEventListener("pageshow", (event) => { if (event.persisted) { locked = true; clearView(); } });
