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
          if (res.ok && PAGES.includes(url.pathname)) caches.open(SHELL).then((c) => c.put(url.pathname, res.clone()));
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
            if (res.ok) caches.open(ASSETS).then((c) => c.put(req, res.clone()));
            return res;
          }),
      ),
    );
  }
});
