import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { addToInbox, hasInboxFiles, readInbox, removeFromInbox } from "../src/inbox";

describe("inbox", () => {
  it("keeps files until they're removed", async () => {
    const idb = new IDBFactory();
    expect(await hasInboxFiles(idb)).toBe(false);
    await addToInbox(
      [
        { name: "a.png", type: "image/png", blob: new Blob(["png"]) },
        { name: "b.txt", type: "text/plain", blob: new Blob(["hello"]) },
      ],
      idb,
    );
    expect(await hasInboxFiles(idb)).toBe(true);
    const files = await readInbox(idb);
    expect(await files[1]!.blob.text()).toBe("hello");
    expect(files.map((f) => f.name)).toEqual(["a.png", "b.txt"]);
    await removeFromInbox(files[0]!.id, idb);
    expect((await readInbox(idb)).map((f) => f.name)).toEqual(["b.txt"]);
  });

  it("encrypts names and bytes, migrates legacy files and detects tampering", async () => {
    const idb = new IDBFactory();
    await addToInbox([{ name: "a.txt", type: "text/plain", blob: new Blob(["secret"]) }], idb);
    const db = await request(idb.open("haven-inbox"));
    const store = () => db.transaction("files", "readwrite").objectStore("files");
    const record = await request(store().get(1));
    expect(record.key.extractable).toBe(false);
    expect(record.name).toBeUndefined();
    expect(record.blob).toBeUndefined();
    expect(await record.sealed.text()).not.toContain("secret");
    await request(store().add({ name: "old.txt", type: "text/plain", blob: new Blob(["old"]), at: 1 }));
    expect((await readInbox(idb))[1]!.name).toBe("old.txt");
    expect((await request(store().get(2))).version).toBe(2);
    await request(store().put({ ...record, sealed: new Blob(["changed"]) }, 1));
    await expect(readInbox(idb)).rejects.toThrow();
    db.close();
  });
});

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
