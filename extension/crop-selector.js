"use strict";

(() => {
  chrome.runtime.sendMessage({ type: "image-crop-register" }, (registration) => {
  if (chrome.runtime.lastError || !registration?.ok || typeof registration.token !== "string") {
    const notice = document.createElement("div");
    notice.style.cssText = "all:initial!important;position:fixed!important;top:12px!important;right:12px!important;z-index:2147483647!important;background:#222!important;color:#fff!important;padding:10px!important;font:14px system-ui!important";
    notice.textContent = "Could not start image capture. Check Management.";
    document.documentElement.append(notice);
    setTimeout(() => notice.remove(), 6000);
    return;
  }
  const token = registration.token;
  const heartbeat = setInterval(() => {
    chrome.runtime.sendMessage({ type: "image-crop-heartbeat", token }, (response) => {
      if (chrome.runtime.lastError || !response?.ok) finish(null, true);
    });
  }, 20000);
  const host = document.createElement("div");
  host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;display:block!important;pointer-events:auto!important";
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    .overlay { position:fixed;inset:0;cursor:crosshair;background:rgba(0,0,0,.24); }
    .selection { position:fixed;border:2px solid #fff;box-shadow:0 0 0 1px #222;display:none;pointer-events:none;box-sizing:border-box; }
    .hint { position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#222;color:#fff;padding:8px 12px;border-radius:5px;font:14px system-ui;pointer-events:none; }
  `;
  const overlay = document.createElement("div");
  overlay.className = "overlay";
  const selection = document.createElement("div");
  selection.className = "selection";
  const hint = document.createElement("div");
  hint.className = "hint";
  hint.textContent = "Drag to select. Press Escape to cancel.";
  overlay.append(selection, hint);
  root.append(style, overlay);
  let start;
  let finished = false;
  const initial = { width: innerWidth, height: innerHeight, scrollX, scrollY, dpr: devicePixelRatio };

  function finish(rect, interrupted = false) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    clearInterval(heartbeat);
    removeEventListener("keydown", onKey, true);
    removeEventListener("resize", interrupt, true);
    removeEventListener("scroll", interrupt, true);
    document.removeEventListener("visibilitychange", onVisibility, true);
    host.remove();
    const send = () => chrome.runtime.sendMessage({ type: "image-crop-complete", token, selection: rect }, (response) => {
      const error = chrome.runtime.lastError;
      if (!rect && !error && !interrupted) return;
      const notice = document.createElement("div");
      notice.style.cssText = "all:initial!important;position:fixed!important;top:12px!important;right:12px!important;z-index:2147483647!important;background:#222!important;color:#fff!important;padding:10px!important;font:14px system-ui!important";
      notice.textContent = interrupted ? "Image selection was interrupted. Start a new selection." :
        error ? "Image clip could not be confirmed. Check Management." :
        response?.ok ? "Encrypted image clip saved." : response?.error || "Image clip could not be confirmed. Check Management.";
      document.documentElement.append(notice);
      setTimeout(() => notice.remove(), 6000);
    });
    if (rect) requestAnimationFrame(() => requestAnimationFrame(send));
    else send();
  }

  function cancel() { finish(null); }
  function interrupt() { finish(null, true); }
  function onKey(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    }
  }
  function onVisibility() { if (document.hidden) interrupt(); }
  overlay.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.stopPropagation();
    start = { x: event.clientX, y: event.clientY };
    overlay.setPointerCapture(event.pointerId);
  });
  overlay.addEventListener("pointermove", (event) => {
    if (!start) return;
    const x = Math.min(start.x, event.clientX);
    const y = Math.min(start.y, event.clientY);
    selection.style.cssText = `display:block;left:${x}px;top:${y}px;width:${Math.abs(event.clientX - start.x)}px;height:${Math.abs(event.clientY - start.y)}px`;
  });
  overlay.addEventListener("pointerup", (event) => {
    if (!start) return;
    event.preventDefault();
    event.stopPropagation();
    const x = Math.min(start.x, event.clientX);
    const y = Math.min(start.y, event.clientY);
    const width = Math.abs(event.clientX - start.x);
    const height = Math.abs(event.clientY - start.y);
    if (width < 2 || height < 2) {
      start = null;
      selection.style.display = "none";
      return;
    }
    finish({ x, y, width, height, viewport: initial });
  });
  overlay.addEventListener("pointercancel", interrupt);
  addEventListener("keydown", onKey, true);
  addEventListener("resize", interrupt, true);
  addEventListener("scroll", interrupt, true);
  document.addEventListener("visibilitychange", onVisibility, true);
  const timer = setTimeout(interrupt, 60000);
  document.documentElement.append(host);
  });
})();
