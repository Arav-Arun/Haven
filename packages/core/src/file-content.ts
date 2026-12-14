import { DriveError, type Hex } from "@haven/types";
import { utf8 } from "./crypto";
import { decryptPadded, encryptPadded, MAX_FILE_BYTES, paddedSize } from "./padding";
import type { FileMeta } from "./records";
import { normalizeRef } from "./swarm";

export const MAX_TRANSFER_BYTES = 256 * 1024 * 1024;
// Leave space for the length, nonce and authentication tag in a 4 MiB bucket.
const PART = 4 * 1024 * 1024 - 32;
const context = (size: number, index: number | "manifest") => utf8(`haven/parts/v1/${size}/${index}`);
type FetchPart = (ref: Hex) => Promise<Uint8Array>;

export function checkFileSize(size: number) {
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_TRANSFER_BYTES) {
    throw new DriveError("TOO_LARGE", "Choose a file up to 256 MiB.");
  }
}

/** Preserve the original format through 25 MiB. Larger files have one encrypted index as their root. */
export async function storeContent(file: Blob, key: Uint8Array, put: (bytes: Uint8Array) => Promise<Hex>, progress?: (fraction: number) => void) {
  checkFileSize(file.size);
  if (file.size <= MAX_FILE_BYTES) return put(await encryptPadded(key, new Uint8Array(await file.arrayBuffer())));
  const refs: Hex[] = [];
  for (let start = 0; start < file.size; start += PART) {
    const data = new Uint8Array(await file.slice(start, start + PART).arrayBuffer());
    const bytes = await encryptPadded(key, data, context(file.size, refs.length));
    refs.push(normalizeRef(await put(bytes)));
    progress?.((start + data.length) / file.size);
  }
  return put(await encryptPadded(key, utf8(JSON.stringify(refs)), context(file.size, "manifest")));
}

/** A consumer must finish writing one authenticated part before requesting the next. */
export async function* openContent({ size, fileKey }: FileMeta, root: Uint8Array, get: FetchPart) {
  checkFileSize(size);
  if (size <= MAX_FILE_BYTES) {
    const data = await decryptPadded(fileKey, root);
    if (data.length !== size) throw new Error("File size mismatch");
    yield data;
    return;
  }
  if (root.length !== paddedSize(0)) throw new Error("Invalid index size");
  const index = await decryptPadded(fileKey, root, context(size, "manifest"));
  const list: unknown = JSON.parse(new TextDecoder().decode(index));
  if (!Array.isArray(list) || list.length !== Math.ceil(size / PART)) throw new Error("Invalid part count");
  const refs = list.map(normalizeRef);
  for (const [i, ref] of refs.entries()) {
    const expected = Math.min(PART, size - i * PART);
    const sealed = await get(ref);
    if (sealed.length !== paddedSize(expected)) throw new Error("Invalid encrypted part size");
    const data = await decryptPadded(fileKey, sealed, context(size, i));
    if (data.length !== expected) throw new Error("File part size mismatch");
    yield data;
  }
}

export async function contentBlob(meta: FileMeta, root: Uint8Array, get: FetchPart) {
  const parts: BlobPart[] = [];
  for await (const data of openContent(meta, root, get)) parts.push(new Blob([data as BlobPart]));
  return new Blob(parts, { type: meta.mime });
}
