import type { KeyValueStore } from "@haven/types";

/** In-memory store, for tests and "Try it". */
export function createMemoryStorage(): KeyValueStore {
  const map = new Map<string, Uint8Array>();
  return {
    async get(key) {
      const v = map.get(key);
      return v ? v.slice() : null;
    },
    async set(key, value) {
      map.set(key, value.slice());
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * IndexedDB store. Every value is encrypted with AES-GCM under a non-extractable key that also
 * lives in IndexedDB. Code running on this origin can still use that key. New records authenticate
 * the database and entry names. Existing IV-prefixed records upgrade on their next write.
 */
export function createWebStorage(opts: { dbName?: string; idb?: IDBFactory } = {}): KeyValueStore {
  const factory = opts.idb ?? globalThis.indexedDB;
  const dbName = opts.dbName ?? "haven";
  let dbPromise: Promise<IDBDatabase> | null = null;
  let keyPromise: Promise<CryptoKey> | null = null;

  const db = () =>
    (dbPromise ??= new Promise((resolve, reject) => {
      const req = factory.open(dbName, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("values");
        req.result.createObjectStore("meta");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));

  const store = async (name: "values" | "meta", mode: IDBTransactionMode) =>
    (await db()).transaction(name, mode).objectStore(name);

  // Request success can precede a failed transaction (for example, when out of storage).
  const commit = (req: IDBRequest) => new Promise<void>((resolve, reject) => {
    const tx = req.transaction!;
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(req.error ?? tx.error ?? new Error("Storage write aborted"));
  });

  const readKey = async (): Promise<CryptoKey | undefined> =>
    idbRequest((await store("meta", "readonly")).get("wrapping-key"));

  async function loadKey(): Promise<CryptoKey> {
    const existing = await readKey();
    if (existing) return existing;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    try {
      await commit((await store("meta", "readwrite")).add(key, "wrapping-key"));
      return key;
    } catch (error) {
      // Another tab can win the first-use race while we generate a key. Never replace its key.
      if ((error as DOMException).name === "ConstraintError") {
        const winner = await readKey();
        if (winner) return winner;
      }
      throw error;
    }
  }

  const wrappingKey = () => (keyPromise ??= loadKey().catch((error) => {
    keyPromise = null;
    throw error;
  }));
  const context = (key: string) => new TextEncoder().encode(JSON.stringify(["haven", dbName, key, 2]));

  return {
    async get(key) {
      const raw = await idbRequest((await store("values", "readonly")).get(key));
      if (raw === undefined) return null;
      const legacy = raw instanceof Uint8Array;
      const sealed = legacy ? raw : raw?.version === 2 ? raw.sealed : null;
      if (!(sealed instanceof Uint8Array) || sealed.length < 28) throw new Error("Invalid stored record");
      const params: AesGcmParams = { name: "AES-GCM", iv: sealed.slice(0, 12) };
      // Legacy records were sealed without associated data. Omit the field entirely.
      if (!legacy) params.additionalData = context(key);
      const plain = await crypto.subtle.decrypt(params, await wrappingKey(), sealed.subarray(12) as BufferSource);
      return new Uint8Array(plain);
    },
    async set(key, value) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const params = { name: "AES-GCM", iv, additionalData: context(key) };
      const data = await crypto.subtle.encrypt(params, await wrappingKey(), value as BufferSource);
      const sealed = new Uint8Array(12 + data.byteLength);
      sealed.set(iv);
      sealed.set(new Uint8Array(data), 12);
      await commit((await store("values", "readwrite")).put({ version: 2, sealed }, key));
    },
    async delete(key) {
      await commit((await store("values", "readwrite")).delete(key));
    },
  };
}

/** The subset of chrome.storage we use, so we don't depend on @types/chrome. */
interface ChromeStorageArea {
  get(keys: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string): Promise<void>;
}

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * Extension store. Session storage (default) lives in memory and is cleared when the browser
 * closes. `persist: true` uses local storage so the user stays signed in, at the cost of keys
 * sitting on disk in the browser profile.
 */
export function createExtensionStorage(opts: { persist?: boolean; area?: ChromeStorageArea } = {}): KeyValueStore {
  const chromeGlobal = (globalThis as unknown as { chrome?: { storage: { session: ChromeStorageArea; local: ChromeStorageArea } } })
    .chrome;
  const area = opts.area ?? (opts.persist ? chromeGlobal?.storage.local : chromeGlobal?.storage.session);
  if (!area) throw new Error("chrome.storage is not available here");
  const prefix = "haven:";
  return {
    async get(key) {
      const v = (await area.get(prefix + key))[prefix + key];
      return typeof v === "string" ? fromB64(v) : null;
    },
    async set(key, value) {
      await area.set({ [prefix + key]: toB64(value) });
    },
    async delete(key) {
      await area.remove(prefix + key);
    },
  };
}
