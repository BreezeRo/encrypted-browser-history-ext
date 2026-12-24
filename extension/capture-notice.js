"use strict";

function showCaptureNotice(message) {
  const notice = document.createElement("div");
  notice.style.cssText = "all:initial!important;position:fixed!important;top:12px!important;right:12px!important;z-index:2147483647!important;background:#222!important;color:#fff!important;padding:10px!important;font:14px system-ui!important;pointer-events:none!important";
  notice.setAttribute("role", "status");
  notice.textContent = message;
  document.documentElement.append(notice);
  setTimeout(() => notice.remove(), 6000);
}
