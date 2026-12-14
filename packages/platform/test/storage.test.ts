import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { createExtensionStorage, createMemoryStorage, createWebStorage } from "../src";

const bytes = (...n: number[]) => new Uint8Array(n);

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

describe("storage adapters", () => {
  it("memory store round-trips and copies values", async () => {
    const s = createMemoryStorage();
    const v = bytes(1, 2, 3);
    await s.set("k", v);
    v[0] = 9;
    expect(await s.get("k")).toEqual(bytes(1, 2, 3));
    await s.delete("k");
    expect(await s.get("k")).toBeNull();
  });

  it("web store encrypts at rest and round-trips", async () => {
    const idb = new IDBFactory();
    const s = createWebStorage({ idb, dbName: "t" });
    await s.set("seed", bytes(7, 7, 7, 7));
    expect(await s.get("seed")).toEqual(bytes(7, 7, 7, 7));
    const db = await request(idb.open("t"));
    const raw = await request(db.transaction("values").objectStore("values").get("seed"));
    expect(raw.version).toBe(2);
    expect(raw.sealed.length).toBe(12 + 4 + 16);
    await request(db.transaction("values", "readwrite").objectStore("values").put(raw, "another"));
    await expect(s.get("another")).rejects.toThrow();
    await s.delete("seed");
    expect(await s.get("seed")).toBeNull();
  });

  it("shares a single wrapping key when two tabs create their first records together", async () => {
    const idb = new IDBFactory();
    await Promise.all([createWebStorage({ idb }).set("a", bytes(1)), createWebStorage({ idb }).set("b", bytes(2))]);
    const reopened = createWebStorage({ idb });
    expect(await reopened.get("a")).toEqual(bytes(1));
    expect(await reopened.get("b")).toEqual(bytes(2));
  });

  it("opens legacy records and upgrades them on write", async () => {
    const idb = new IDBFactory();
    const store = createWebStorage({ idb });
    await store.set("first", bytes(1));
    const db = await request(idb.open("haven"));
    const key = await request(db.transaction("meta").objectStore("meta").get("wrapping-key"));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes(5));
    const values = () => db.transaction("values", "readwrite").objectStore("values");
    await request(values().put(new Uint8Array([...iv, ...new Uint8Array(data)]), "old"));
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    const strict = vi.spyOn(crypto.subtle, "decrypt").mockImplementation((algorithm, key, data) => {
      if (typeof algorithm === "object" && "additionalData" in algorithm && algorithm.additionalData === undefined) {
        return Promise.reject(new TypeError("additionalData must be a BufferSource when supplied"));
      }
      return decrypt(algorithm, key, data);
    });
    try {
      expect(await store.get("old")).toEqual(bytes(5));
      expect(strict.mock.calls[0]?.[0]).not.toHaveProperty("additionalData");
    } finally {
      strict.mockRestore();
    }
    await store.set("old", bytes(6));
    expect((await request(values().get("old"))).version).toBe(2);
    expect(await store.get("old")).toEqual(bytes(6));
  });

  it("extension store uses the given chrome.storage area", async () => {
    const data: Record<string, unknown> = {};
    const area = {
      get: async (k: string) => ({ [k]: data[k] }),
      set: async (items: Record<string, unknown>) => void Object.assign(data, items),
      remove: async (k: string) => void delete data[k],
    };
    const s = createExtensionStorage({ area });
    await s.set("seed", bytes(1, 255));
    expect(await s.get("seed")).toEqual(bytes(1, 255));
    expect(Object.keys(data)).toEqual(["haven:seed"]);
  });
});
