// Files: listing (with every version), encrypted uploads, downloads and deletes.

import { DriveError, type Address, type DownloadOptions, type FileEntry, type Hex } from "@haven/types";
import { getAddress, isAddressEqual, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { fileOp, tombOp, writeEntities, type FileRecord } from "../arkiv";
import { randomBytes } from "../crypto";
import type { FileProof } from "../extras";
import { driveOwner } from "../ens";
import { epochAt, isExhausted } from "../epochs";
import { checkFileSize, contentBlob, openContent, storeContent } from "../file-content";
import { MAX_FILE_BYTES } from "../padding";
import { newFileId, openFileMeta, sealFileMeta, type FileMeta, type Roster } from "../records";
import { downloadEncrypted, forEachFolderBlob, normalizeRef, uploadEncrypted } from "../swarm";
import { scheduleOf } from "../validator";
import { madeBy, zkIdentity, type ZkWriteInfo } from "../zk";

import type { ClientCore } from "./core";
import { now, lower, ownerNameOf, type Holding, type FolderKeys, epochKeyFrom } from "./shared";
import { zkFile, zkReady, zkUpload } from "./anonymous";
import { latestRoster, readFolder, readFolderSummary } from "./folder-state";
import { ensureGas } from "./gas";
import { holding } from "./holdings";
import { ring } from "./live";

async function uploaderLabel(h: Holding, creator: Address, roster: Roster | null, owner: () => Promise<Address>): Promise<string> {
  if (isAddressEqual(creator, h.address)) return "you";
  const m = roster && [...roster.managers, ...roster.members].find((r) => isAddressEqual(r.address, creator));
  if (m?.label) return m.label;
  try {
    if (isAddressEqual(await owner(), creator)) {
      const owner = h.ensName ? ownerNameOf(h.ensName) : null;
      return owner ?? "the owner";
    }
  } catch {
    // fall through
  }
  return "private member";
}

export async function entries(
  ctx: ClientCore,
  folder: Address,
  h: Holding,
  fk: FolderKeys,
  select?: "latest" | { fileId: string },
): Promise<FileEntry[]> {
  const byFile = new Map<string, FolderKeys["reading"]["files"]>();
  for (const record of fk.reading.files) {
    if (typeof select === "object" && record.fileId !== select.fileId) continue;
    const revisions = byFile.get(record.fileId);
    if (revisions) revisions.push(record);
    else byFile.set(record.fileId, [record]);
  }
  const out: FileEntry[] = [];
  const needingLabels = [...byFile.values()].some((revisions) => {
    const visible = select === "latest" ? revisions.slice(-1) : revisions;
    return visible.some((r) => !r.zk && !isAddressEqual(r.creator, h.address));
  });
  // Files uploaded by this device or anonymously don't need a roster lookup to name their uploader.
  const roster = needingLabels ? (await latestRoster(ctx, folder, fk, h).catch(() => null))?.roster ?? null : null;
  const labels = new Map<string, string>();
  // The folder's owner, read once for the whole list (it used to be read again for every uploader not in the roster).
  let ownerRead: Promise<Address> | null = null;
  const owner = () => (ownerRead ??= driveOwner(ctx.sepolia(undefined, h.address), folder));
  const me = zkIdentity(h.key, folder);
  for (const revisions of byFile.values()) {
    const first = select === "latest" ? revisions.length - 1 : 0;
    for (let i = first; i < revisions.length; i++) {
      const record = revisions[i]!;
      const key = epochKeyFrom(fk.copies, record.version, record.epoch);
      let meta: FileMeta | null = null;
      if (key) {
        try {
          meta = await openFileMeta(key, record, record.meta);
        } catch {
          meta = null;
        }
      }
      ctx.fileCache.set(lower(record.key), { record, meta });
      const c = lower(record.creator);
      const zk = record.zk;
      // An anonymous entry's creator is our relayer: the proof says only "one of N writers", and only its writer can
      // tell it's theirs.
      const anonymousLabel = zk ? (madeBy(me, { scope: zk.scope.toString(), nullifier: zk.nullifier.toString() }) ? "you (anonymously)" : `anonymous writer (one of ${zk.writers})`) : null;
      if (!anonymousLabel && !labels.has(c)) labels.set(c, await uploaderLabel(h, record.creator, roster, owner));
      out.push({
        fileId: record.fileId,
        folder,
        readable: meta !== null,
        name: meta?.name ?? null,
        mime: meta?.mime ?? null,
        size: meta?.size ?? null,
        version: i + 1,
        epoch: record.epoch,
        uploadedAt: record.createdAt,
        uploadedBy: { address: record.creator, label: anonymousLabel ?? labels.get(c)! },
        swarmRef: record.swarmRef,
        arkivKey: record.key,
      });
    }
  }
  return out;
}

export async function listFiles(ctx: ClientCore, folder: Address): Promise<FileEntry[]> {
  const f = getAddress(folder);
  const h = await holding(ctx, f);
  return (await entries(ctx, f, h, await readFolder(ctx, f, h), "latest")).sort((a, b) => b.uploadedAt - a.uploadedAt);
}

export async function listVersions(ctx: ClientCore, folder: Address, fileId: string): Promise<FileEntry[]> {
  const f = getAddress(folder);
  const h = await holding(ctx, f);
  return (await entries(ctx, f, h, await readFolder(ctx, f, h), { fileId })).sort((a, b) => b.version - a.version);
}

export async function upload(ctx: ClientCore, folder: Address, file: Blob, name: string, onProgress?: (fraction: number) => void): Promise<FileEntry> {
  return put(ctx, folder, file, name, false, onProgress);
}

export async function uploadAnonymously(ctx: ClientCore, folder: Address, file: Blob, name: string, onProgress?: (fraction: number) => void): Promise<FileEntry> {
  return put(ctx, folder, file, name, true, onProgress);
}

/** An upload, signed by the member's key, or anonymous: proved to come from one of the folder's writers (zk.ts). */
async function put(ctx: ClientCore, folder: Address, file: Blob, name: string, anonymous: boolean, onProgress?: (fraction: number) => void): Promise<FileEntry> {
  const f = getAddress(folder);
  checkFileSize(file.size);
  return ctx.receipts.run(anonymous ? `Upload ${name} anonymously` : `Upload ${name}`, async (step) => {
    const h = await holding(ctx, f);
    onProgress?.(0.05);
    const fk = await readFolder(ctx, f, h, step);
    const v = fk.reading.latestVersion;
    const copy = fk.copies.get(v);
    // An anonymous writer could be anyone in the group, so a manager gets no exception during a refresh.
    const manager = copy?.kind === "secret" && !anonymous;
    if (fk.reading.refreshOpen && !manager) throw new DriveError("REFRESH_PENDING");
    if (!copy) throw new DriveError(fk.reading.refreshOpen ? "REFRESH_PENDING" : "NOT_AUTHORIZED");
    const rotation = fk.reading.versions.get(v)!;
    const schedule = scheduleOf(rotation);
    if (isExhausted(schedule, now())) throw new DriveError("REFRESH_PENDING", "This folder's keys need refreshing.");
    const epoch = epochAt(schedule, now());
    const key = epochKeyFrom(fk.copies, v, epoch);
    if (!key) throw new DriveError("EXPIRED");
    step({ kind: "check", label: "Write rule", detail: `latest key version ${v}, epoch ${epoch}${fk.reading.refreshOpen ? ", refresh open (manager)" : ""}`, ok: true });
    // The anonymous path needs no gas: the join, the upload and the entry are all relayed.
    const zk = anonymous ? await zkReady(ctx, h, step) : null;
    if (!zk) await ensureGas(ctx, h, { arkiv: true }, step);

    // A file with the same name becomes a new version of it (numbered after its newest one).
    const existing = (await entries(ctx, f, h, fk))
      .filter((e) => e.readable && e.name === name)
      .reduce<FileEntry | undefined>((newest, e) => (!newest || e.version > newest.version ? e : newest), undefined);
    const fileId = existing?.fileId ?? newFileId();
    const fileKey = randomBytes(32);
    const writer = privateKeyToAccount(h.key);
    const putPart = zk
      ? (bytes: Uint8Array) => zkUpload(ctx, h, zk, bytes, step)
      : (bytes: Uint8Array) => uploadEncrypted(ctx.swarm(), writer, f, bytes, step, h.address);
    onProgress?.(0.25);
    const swarmRef = await storeContent(file, fileKey, putPart, (fraction) => onProgress?.(0.25 + fraction * 0.44));
    onProgress?.(0.7);
    if (file.size > MAX_FILE_BYTES) {
      ctx.clearReadCaches();
      const { reading } = await readFolderSummary(ctx, f, h, step);
      if (reading.latestVersion !== v || (reading.refreshOpen && !manager) ||
          isExhausted(schedule, now()) || epochAt(schedule, now()) !== epoch) {
        throw new DriveError("REFRESH_PENDING", "Folder access changed during the upload. Refresh and try again.");
      }
    }
    const meta: FileMeta = { name, mime: file.type || "application/octet-stream", size: file.size, fileKey };
    const sealed = await sealFileMeta(key, { folder: f, fileId, version: v, epoch, swarmRef }, meta);
    const keys = zk
      ? [await zkFile(ctx, zk, { folder: f, fileId, version: v, epoch, swarmRef, meta: sealed }, step)]
      : (
          await writeEntities(
            ctx.arkivWriter(h.key, step, h.address),
            [fileOp({ folder: f, fileId, version: v, epoch, swarmRef, meta: sealed })],
            "File entry",
            step,
          )
        ).keys;
    if (keys[0]) await ring(ctx, h, fk, { type: "file", arkivKey: keys[0] }, step);
    onProgress?.(1);
    return {
      fileId,
      folder: f,
      readable: true,
      name,
      mime: meta.mime,
      size: meta.size,
      version: (existing?.version ?? 0) + 1,
      epoch,
      uploadedAt: now(),
      uploadedBy: zk ? { address: (await ctx.info()).relayer, label: "you (anonymously)" } : { address: h.address, label: "you" },
      swarmRef,
      arkivKey: keys[0] ?? ("0x" as Hex),
    };
  });
}

export async function fileProof(ctx: ClientCore, file: FileEntry): Promise<FileProof | null> {
  if (!ctx.fileCache.has(lower(file.arkivKey))) await listVersions(ctx, file.folder, file.fileId);
  const record = ctx.fileCache.get(lower(file.arkivKey))?.record;
  const zk = (record as { zk?: ZkWriteInfo } | undefined)?.zk;
  if (!record || !zk) return null;
  const h = await holding(ctx, getAddress(file.folder));
  return {
    arkivKey: record.key,
    root: toHex(zk.root, { size: 32 }),
    nullifier: toHex(zk.nullifier, { size: 32 }),
    writers: zk.writers,
    mine: madeBy(zkIdentity(h.key, h.folder), { scope: zk.scope.toString(), nullifier: zk.nullifier.toString() }),
  };
}

export async function cached(ctx: ClientCore, file: FileEntry) {
  let hit = ctx.fileCache.get(lower(file.arkivKey));
  if (!hit) {
    await listVersions(ctx, file.folder, file.fileId);
    hit = ctx.fileCache.get(lower(file.arkivKey));
  }
  if (!hit || !isAddressEqual(hit.record.folder, file.folder) || hit.record.fileId !== file.fileId) {
    throw new DriveError("NOT_FOUND");
  }
  if (!hit.meta) throw new DriveError("EXPIRED", "This file was added after your access ended.");
  return hit as { record: FileRecord & { createdAt: number }; meta: FileMeta };
}

export async function download(ctx: ClientCore, file: FileEntry, options?: DownloadOptions): Promise<Blob> {
  return ctx.receipts.run("Download file", async (step) => {
    const { meta, record } = await cached(ctx, file);
    const h = await holding(ctx, getAddress(file.folder));
    const get = (ref: Hex) => downloadEncrypted(ctx.swarm(), ref, step, h.address, options);
    return contentBlob(meta, await get(record.swarmRef), get);
  });
}

async function folderRoots(ctx: ClientCore, folder: Address) {
  const f = getAddress(folder);
  const h = await holding(ctx, f);
  const files = await listFiles(ctx, f);
  // Request every distinct public root, even if we cannot decrypt its contents.
  const groups = new Map<Hex, FileEntry[]>();
  for (const file of files) {
    const ref = normalizeRef(file.swarmRef);
    if (!groups.has(ref)) groups.set(ref, []);
    if (file.readable) groups.get(ref)!.push(file);
  }
  const get = (ref: Hex) => downloadEncrypted(ctx.swarm(), ref, undefined, h.address);
  return { files, groups, get, h };
}

export async function* streamFolder(ctx: ClientCore, folder: Address, progress?: (fraction: number) => void) {
  const { groups, get } = await folderRoots(ctx, folder);
  let done = 0;
  for (const [ref, entries] of groups) {
    const root = await get(ref);
    for (const file of entries) {
      const { meta } = await cached(ctx, file);
      yield { name: meta.name, chunks: openContent(meta, root, get) };
    }
    progress?.(++done / groups.size);
  }
}

export async function downloadFolder(ctx: ClientCore, folder: Address, onProgress?: (fraction: number) => void): Promise<Map<string, Blob>> {
  const { files, groups, get, h } = await folderRoots(ctx, folder);
  const opened = new Map<FileEntry, { name: string; blob: Blob }>();
  await forEachFolderBlob(ctx.swarm(), [...groups.keys()], async (ref, sealed) => {
    for (const file of groups.get(ref)!) {
      const { meta } = await cached(ctx, file);
      opened.set(file, { name: meta.name, blob: await contentBlob(meta, sealed, get) });
    }
  }, onProgress, undefined, h.address);

  // Resolve duplicate names in folder order, independent of network completion order.
  const out = new Map<string, Blob>();
  for (const file of files) {
    const entry = opened.get(file);
    if (!entry) continue;
    let name = entry.name;
    for (let i = 1; out.has(name); i++) name = `${entry.name} (${i})`;
    out.set(name, entry.blob);
  }
  return out;
}

export async function deleteFile(ctx: ClientCore, file: FileEntry): Promise<void> {
  const f = getAddress(file.folder);
  await ctx.receipts.run(`Delete ${file.name ?? "file"}`, async (step) => {
    const h = await holding(ctx, f);
    await ensureGas(ctx, h, { arkiv: true }, step);
    await writeEntities(ctx.arkivWriter(h.key, step, h.address), [tombOp({ folder: f, fileId: file.fileId })], "Delete entry", step);
  });
}
