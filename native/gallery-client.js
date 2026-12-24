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
const imageUrls = new Set();
let imageRequests;

function clearImages() {
  imageRequests?.abort();
  for (const image of byId("images").querySelectorAll("img")) image.removeAttribute("src");
  byId("images").replaceChildren();
  for (const url of imageUrls) URL.revokeObjectURL(url);
  imageUrls.clear();
}

function clearView() {
  clearTimeout(idleTimer);
  clearTimeout(sessionTimer);
  clearImages();
  byId("viewer").hidden = true;
  byId("unlock").hidden = true;
  byId("lock").hidden = true;
  byId("search").value = "";
  byId("code").value = "";
  byId("count").textContent = "";
  byId("page").textContent = "";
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

async function load() {
  if (loading || locked) return;
  loading = true;
  clearImages();
  imageRequests = new AbortController();
  byId("status").textContent = "Loading...";
  try {
    const query = new URLSearchParams({ q: byId("search").value, sort: byId("sort").value,
      group: byId("group").checked ? "site" : "none", page: String(page) });
    const response = await fetch(`/api/images?${query}`, { headers: { Authorization: `Bearer ${token}` },
      credentials: "omit", cache: "no-store" });
    if (!response.ok) throw new Error("Gallery unavailable");
    const data = await response.json();
    if (locked) return;
    page = data.page;
    pages = data.pages;
    byId("count").textContent = `${data.total} image${data.total === 1 ? "" : "s"}`;
    byId("page").textContent = `${page + 1} / ${pages}`;
    byId("previous").disabled = page === 0;
    byId("next").disabled = page + 1 >= pages;
    let site;
    for (const item of data.items) {
      if (byId("group").checked && site !== item.site) {
        site = item.site;
        const heading = document.createElement("h2");
        heading.textContent = site;
        byId("images").append(heading);
      }
      const figure = document.createElement("figure");
      const image = document.createElement("img");
      image.alt = item.title || "Image clip";
      image.addEventListener("error", () => {
        if (!locked && image.isConnected) lock("Could not display an image. The view was cleared.");
      });
      const caption = document.createElement("figcaption");
      const title = document.createElement("strong");
      title.textContent = item.title;
      const url = document.createElement("p");
      url.textContent = item.url;
      const details = document.createElement("p");
      details.textContent = `${new Date(item.timestamp).toLocaleString()} - ${item.width} x ${item.height}`;
      caption.append(title, url, details);
      figure.append(image, caption);
      byId("images").append(figure);
      loadImage(image, item.id, imageRequests.signal);
    }
    byId("status").textContent = "Locks after 5 minutes without gallery navigation, or 30 minutes maximum. Site groups may span pages.";
    touch();
  } catch {
    await lock("Could not load the gallery. The view was cleared.");
  } finally {
    loading = false;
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
byId("filters").addEventListener("submit", (event) => { event.preventDefault(); page = 0; load(); });
byId("previous").addEventListener("click", () => { if (!loading && page > 0) { page--; load(); } });
byId("next").addEventListener("click", () => { if (!loading && page + 1 < pages) { page++; load(); } });
byId("lock").addEventListener("click", lock);
addEventListener("pagehide", () => { lock(); });
addEventListener("pageshow", (event) => { if (event.persisted) { locked = true; clearView(); } });
