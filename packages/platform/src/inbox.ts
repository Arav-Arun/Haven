/** Device-local Android shares. The service worker uses this module too. Pending files belong
 * to this browser profile until the user uploads or discards them. */
export interface InboxFile {
  id: IDBValidKey;
  name: string;
  type: string;
  blob: Blob;
  at: number;
}

type Incoming = Pick<InboxFile, "name" | "type" | "blob">;
type Pending = { version: 2; key: CryptoKey; iv: Uint8Array<ArrayBuffer>; sealed: Blob; at: number };
const STORE = "files";
const context = new TextEncoder().encode("haven-inbox-v2");

function open(idb: IDBFactory = globalThis.indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open("haven-inbox", 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function seal(file: Incoming, at: number): Promise<Pending> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = JSON.stringify([file.name, file.type]) + "\n";
  const data = await new Blob([header, file.blob]).arrayBuffer();
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: context }, key, data);
  return { version: 2, key, iv, sealed: new Blob([encrypted]), at };
}

async function unseal(id: IDBValidKey, record: Pending): Promise<InboxFile> {
  const { key, iv, sealed, at } = record;
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: context }, key, await sealed.arrayBuffer());
  const split = new Uint8Array(data).indexOf(10);
  if (split < 0) throw new Error("Invalid shared file");
  const [name, type] = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 0, split)));
  return { id, name, type, at, blob: new Blob([new Uint8Array(data, split + 1)], { type }) };
}

function write(db: IDBDatabase, apply: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    apply(tx.objectStore(STORE));
  });
}

export async function addToInbox(files: Incoming[], idb?: IDBFactory): Promise<void> {
  // Encrypt one at a time outside the transaction, then persist the whole batch together.
  const records: Pending[] = [];
  for (const file of files) records.push(await seal(file, Date.now()));
  const db = await open(idb);
  try {
    await write(db, (store) => records.forEach((record) => store.add(record)));
  } finally {
    db.close();
  }
}

/** Check for waiting files without reading names or decrypting contents. */
export async function hasInboxFiles(idb?: IDBFactory): Promise<boolean> {
  const db = await open(idb);
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const count = db.transaction(STORE).objectStore(STORE).count();
      count.onsuccess = () => resolve(count.result > 0);
      count.onerror = () => reject(count.error);
    });
  } finally {
    db.close();
  }
}

export async function readInbox(idb?: IDBFactory): Promise<InboxFile[]> {
  const db = await open(idb);
  try {
    const rows: [IDBValidKey, Pending | Omit<InboxFile, "id">][] = [];
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        rows.push([cursor.key, cursor.value]);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    const out: InboxFile[] = [];
    for (const [id, row] of rows) {
      if ("version" in row) {
        out.push(await unseal(id, row));
      } else {
        // Migrate old shares only if another tab hasn't already saved and removed them.
        const encrypted = await seal(row, row.at);
        await write(db, (store) => {
          const found = store.getKey(id);
          found.onsuccess = () => { if (found.result !== undefined) store.put(encrypted, id); };
        });
        out.push({ ...row, id });
      }
    }
    return out;
  } finally {
    db.close();
  }
}

export async function removeFromInbox(id: IDBValidKey, idb?: IDBFactory): Promise<void> {
  const db = await open(idb);
  try {
    await write(db, (store) => store.delete(id));
  } finally {
    db.close();
  }
}
