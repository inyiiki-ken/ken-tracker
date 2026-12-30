"use client";

import { useEffect } from "react";

/** Registers the service worker so the app is installable on phones. No UI. */
export default function PWARegister() {
  useEffect(() => {
    // A customer's suki card page is not the staff app: nothing to install there.
    if (window.location.pathname.startsWith("/card/")) return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onLoad = () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    };
    if (document.readyState === "complete") onLoad();
    else window.addEventListener("load", onLoad);
    return () => window.removeEventListener("load", onLoad);
  }, []);
  return null;
}
