// The service worker's caching, run against stand-ins for the browser's cache and events.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

const ORIGIN = "https://haven.test";
const listeners = {};
let stored;
let offline;

globalThis.self = { addEventListener: (type, listener) => (listeners[type] = listener), location: new URL(ORIGIN) };
globalThis.caches = {
  open: async (name) => {
    await new Promise((ok) => setTimeout(ok, 5)); // opening takes a moment, and the page reads the response meanwhile
    if (!stored.has(name)) stored.set(name, new Map());
    const entries = stored.get(name);
    const path = (key) => (typeof key === "string" ? key : new URL(key.url).pathname);
    return {
      put: async (key, res) => void entries.set(path(key), await res.text()),
      keys: async () => [...entries.keys()],
      delete: async (key) => entries.delete(path(key)),
    };
  },
  match: async (key) => {
    const path = typeof key === "string" ? key : new URL(key.url).pathname;
    for (const entries of stored.values()) if (entries.has(path)) return new Response(entries.get(path));
  },
};
await import("../public/sw.js");
beforeEach(() => ((stored = new Map()), (offline = false)));

/** What the page gets for `path`, once everything the worker asked to finish has finished. */
async function load(path, mode = "no-cors") {
  globalThis.fetch = async () => {
    if (offline) throw new TypeError("offline");
    return new Response(`body of ${path}`);
  };
  const work = [];
  let answer;
  listeners.fetch({
    request: { url: ORIGIN + path, method: "GET", mode },
    respondWith: (res) => (answer = res),
    waitUntil: (job) => work.push(job),
  });
  const body = await (await answer).text();
  await Promise.all(work);
  return body;
}

const cache = (kind) => [...stored].find(([name]) => name.startsWith(`haven-${kind}-`))?.[1];

test("keeps built assets and pages the page has already read", async () => {
  assert.equal(await load("/_next/static/app.js"), "body of /_next/static/app.js");
  assert.equal(await load("/drive/", "navigate"), "body of /drive/");
  assert.equal(cache("assets").get("/_next/static/app.js"), "body of /_next/static/app.js");
  assert.equal(cache("shell").get("/drive/"), "body of /drive/");
});

test("answers from what it kept when offline", async () => {
  await load("/_next/static/app.js");
  await load("/drive/", "navigate");
  stored.get([...stored.keys()].find((name) => name.startsWith("haven-shell-"))).set("/haven-mark.webp", "the logo"); // as at install
  offline = true;
  assert.equal(await load("/_next/static/app.js"), "body of /_next/static/app.js");
  assert.equal(await load("/drive/", "navigate"), "body of /drive/");
  assert.equal(await load("/haven-mark.webp"), "the logo");
});

test("lets the oldest assets go once there are more than 500", async () => {
  const entries = new Map(Array.from({ length: 500 }, (_, i) => [`/_next/static/${i}.js`, ""]));
  await load("/_next/static/first.js");
  const name = [...stored.keys()][0];
  stored.set(name, entries);
  await load("/_next/static/new.js");
  assert.equal(entries.size, 500);
  assert.equal(entries.has("/_next/static/0.js"), false);
  assert.equal(entries.has("/_next/static/new.js"), true);
});
