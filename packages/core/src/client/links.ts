// Share links (an ENS subname that expires, plus a sealed bundle on Arkiv) and mounts (aliasing a shared folder
// into your own tree).

import { DriveError, type Address, type DownloadOptions, type FileEntry, type Hex, type ShareLink, type Timestamp } from "@haven/types";
import { getAddress, hexToBytes, toHex } from "viem";

import { linkOp, listLinks, writeEntities } from "../arkiv";
import { randomBytes } from "../crypto";
import { createLinkName, labelId, mountFolder } from "../ens";
import { driveRegistryAbi } from "../generated";
import { checkUserLabel, nameNode } from "../naming";
import { contentBlob } from "../file-content";
import { openLinkBundle, sealLinkBundle } from "../records";
import { downloadEncrypted } from "../swarm";

import type { ClientCore } from "./core";
import { now } from "./shared";
import { cached } from "./files";
import { getFolder } from "./folder-state";
import { ensureGas } from "./gas";
import { holding } from "./holdings";

export async function createLink(ctx: ClientCore, file: FileEntry, expiresAt: Timestamp): Promise<ShareLink> {
  const f = getAddress(file.folder);
  return ctx.receipts.run(`Link to ${file.name ?? "file"}`, async (step) => {
    const h = await holding(ctx, f);
    if (h.source === "share") throw new DriveError("NOT_AUTHORIZED", "Only the folder's owner can make links.");
    const { meta, record } = await cached(ctx, file);
    const folderName = h.ensName ?? (await getFolder(ctx, f)).ensName;
    await ensureGas(ctx, h, { sepolia: true, arkiv: true }, step);
    const { label } = await createLinkName(ctx.sepoliaWriter(h.key, step, h.address), { folder: f, owner: h.address, expiresAt }, step);
    const ensName = `${label}.${folderName}`;
    const node = nameNode(ensName);
    const secret = randomBytes(32);
    const bundle = await sealLinkBundle(secret, node, { ...meta, folder: f, fileId: record.fileId, swarmRef: record.swarmRef });
    await writeEntities(ctx.arkivWriter(h.key, step, h.address), [linkOp({ link: node, folder: f, bundle, expiresAt })], "Link entry", step);
    const url = `${ctx.cfg.appOrigin.replace(/\/+$/, "")}/l/?n=${encodeURIComponent(ensName)}#${toHex(secret).slice(2)}`;
    return { url, ensName, expiresAt };
  });
}

export async function prepareLink(ctx: ClientCore, url: string): Promise<{ file: FileEntry; expiresAt: Timestamp; download: (options?: DownloadOptions) => Promise<Blob> }> {
  const u = new URL(url);
  const ensName = u.searchParams.get("n") ?? "";
  const secretHex = u.hash.replace(/^#/, "");
  if (!ensName || !/^[0-9a-f]{64}$/i.test(secretHex)) throw new DriveError("NOT_FOUND", "This link is incomplete.");
  const node = nameNode(ensName);
  const records = await listLinks(ctx.arkiv(), node);
  const valid = (await ctx.validator().shareRecords(records.records)).valid;
  const record = valid[valid.length - 1];
  if (!record) throw new DriveError("NOT_FOUND", "This link has ended or doesn't exist.");
  const label = ensName.split(".")[0]!;
  const expiry = await ctx.sepolia().readContract({ address: record.folder, abi: driveRegistryAbi, functionName: "getExpiry", args: [labelId(label)] });
  if (Number(expiry) <= now()) throw new DriveError("EXPIRED", "This link has ended.");
  const bundle = await openLinkBundle(hexToBytes(`0x${secretHex}`), node, record.bundle);
  const expiresAt = Number(expiry);
  return {
    file: {
      fileId: bundle.fileId,
      folder: bundle.folder,
      readable: true,
      name: bundle.name,
      mime: bundle.mime,
      size: bundle.size,
      version: 1,
      epoch: 0,
      uploadedAt: record.createdAt,
      uploadedBy: { address: record.creator, label: "the sharer" },
      swarmRef: bundle.swarmRef,
      arkivKey: record.key,
    },
    expiresAt,
    async download(options) {
      if (expiresAt <= now()) throw new DriveError("EXPIRED", "This link has ended.");
      const get = (ref: Hex) => downloadEncrypted(ctx.swarm(), ref, undefined, undefined, options);
      return contentBlob(bundle, await get(bundle.swarmRef), get);
    },
  };
}

export async function openLink(ctx: ClientCore, url: string): Promise<{ file: FileEntry; blob: Blob }> {
  const link = await prepareLink(ctx, url);
  return { file: link.file, blob: await link.download() };
}

export async function mount(ctx: ClientCore, folder: Address, label: string): Promise<void> {
  const keys = ctx.requireKeys();
  if (!ctx.driveRoot) throw new DriveError("NOT_SIGNED_IN", "Claim a name first.");
  const f = getAddress(folder);
  const target = await getFolder(ctx, f);
  if (target.kind === "room") throw new DriveError("NOT_AUTHORIZED", "Rooms can't be mounted: it would publish a link to you.");
  await ctx.receipts.run(`Mount ${target.displayName}`, async (step) => {
    checkUserLabel(label);
    await ensureGas(ctx, { folder: ctx.driveRoot!, key: keys.driveKey, address: keys.driveAddress, seal: new Uint8Array(32), source: "own" }, { sepolia: true }, step);
    await mountFolder(ctx.sepoliaWriter(keys.driveKey, step), { driveRoot: ctx.driveRoot!, owner: keys.driveAddress, label, target: f }, step);
  });
}
