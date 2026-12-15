// Android shares are encrypted before the worker parks them in the browser inbox.
import { addToInbox } from "./inbox.js";

const VERSION = "8";
const SHELL = `haven-shell-${VERSION}`;
const ASSETS = `haven-assets-${VERSION}`;
const PAGES = ["/", "/drive/", "/rooms/", "/shared/", "/groups/", "/settings/", "/onboarding/", "/l/", "/public/"];
const FILES = ["/manifest.webmanifest", "/favicon.png?v=8", "/icon-192.png", "/icon-512.png", "/haven-mark.webp", "/anon-rpc-iframe.html", "/anon-rpc-iframe.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll([...PAGES, ...FILES]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => /^haven-(shell|assets)-/.test(k) && k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// ---- Share target: files shared from another app land in IndexedDB, then the drive opens to pick a folder ----

async function receiveShare(request) {
  const form = await request.formData();
  const files = form.getAll("files").filter((file) => file instanceof File && file.size > 0);
  const redirect = new URL("/drive/", self.location.origin);
  if (files.some((file) => file.size > 25 * 1024 * 1024)) {
    return new Response("Haven accepts files up to 25 MiB each. Choose smaller files and share again.", { status: 413 });
  }
  if (files.length) {
    await addToInbox(files.map((blob) => ({ name: blob.name, type: blob.type, blob })));
    redirect.searchParams.set("shared", String(files.length));
  }
  return Response.redirect(redirect, 303);
}

// ---- Fetch ----

/** Built assets kept for offline use. One build has about 220, so this covers it and lets older builds' files go. */
const MAX_ASSETS = 500;

/**
 * Saves a copy of a response the page is about to read. Copied at once, since a response can't be copied after reading
 * starts, and waitUntil keeps the worker running until the copy is stored.
 */
function keep(event, cacheName, key, res) {
  const copy = res.clone();
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      await cache.put(key, copy);
      if (cacheName !== ASSETS) return;
      const keys = await cache.keys(); // oldest first
      await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_ASSETS)).map((k) => cache.delete(k)));
    })(),
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.method === "POST" && url.pathname === "/share-target/") {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== "GET") return;

  // Pages: network first so a new deploy shows at once; the cached shell when offline.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && PAGES.includes(url.pathname)) keep(event, SHELL, url.pathname, res);
          return res;
        })
        .catch(async () => (await caches.match(url.pathname)) ?? (await caches.match("/drive/")) ?? Response.error()),
    );
    return;
  }

  // Built assets have content hashes in their names, so a cached copy is always right.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ??
          fetch(req).then((res) => {
            if (res.ok) keep(event, ASSETS, req, res);
            return res;
          }),
      ),
    );
    return;
  }

  // The logo, icons and manifest saved at install: network first, the saved copy when offline.
  if (FILES.includes(url.pathname + url.search)) {
    event.respondWith(fetch(req).catch(async () => (await caches.match(req)) ?? Response.error()));
  }
});
