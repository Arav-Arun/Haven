"use client";

/** Registers the service worker in production builds (in development it would cache stale code). */
export function registerServiceWorker() {
  if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js", { scope: "/", type: "module" }).catch(() => {
    // The app works without it; only offline start and the share target need it.
  });
}

// Files shared into the app from Android's share sheet are parked by sw.js in the inbox from @haven/platform.
export { readInbox as readSharedFiles, removeFromInbox as removeSharedFile } from "@haven/platform";
export type { InboxFile as SharedFile } from "@haven/platform";
