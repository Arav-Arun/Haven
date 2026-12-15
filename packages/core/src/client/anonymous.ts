// Add-on Z1, anonymous uploads (zk.ts): a writer proves with Semaphore that they are one of the folder's writers,
// without saying which. The API relays the join, the upload and the file entry, so no key of theirs signs anything.

import { DriveError, type Address, type Hex } from "@haven/types";
import { getAddress, isAddressEqual, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { txUrl } from "../addresses";
import { sha256 } from "../crypto";
import type { AnonymousWriters } from "../extras";
import { accessOf, roleOf, writerCount } from "../ens";
import { type StepSink } from "../receipts";
import { normalizeRef } from "../swarm";
import { registryHistory } from "../validator";
import { currentWriterGroup, loadZkArtifacts, packProof, proveWrite, zkFileMessage, zkIdentity, zkJoinTypedData, ZK_MIN_WRITERS, zkUploadHeaders, zkUploadMessage, type ZkFileRequest, type ZkFileResponse, type ZkJoinRequest, type ZkJoinResponse } from "../zk";

import type { ClientCore } from "./core";
import { now, type Holding } from "./shared";
import { holding } from "./holdings";

/** This holder's identity and the folder's writer group right now. */
async function zkGroup(ctx: ClientCore, h: Holding, step?: StepSink) {
  const identity = zkIdentity(h.key, h.folder);
  const group = await currentWriterGroup(ctx.arkiv(step, h.address), registryHistory(ctx.sepolia(step, h.address)), ctx.clock, h.folder, now());
  const joined = group.writers.some((w) => isAddressEqual(w.member, h.address) && w.commitment === identity.commitment);
  return { identity, ...group, joined, inGroup: group.leaves.includes(identity.commitment) };
}

/** Puts this holder's commitment in the writer group (relayed, so no gas), and waits until readers see it. */
async function zkJoin(ctx: ClientCore, h: Holding, step: StepSink) {
  let g = await zkGroup(ctx, h, step);
  if (g.joined) return g;
  const commitment = g.identity.commitment.toString();
  const sig = await privateKeyToAccount(h.key).signTypedData(zkJoinTypedData({ folder: h.folder, member: h.address, commitment }));
  const request: ZkJoinRequest = { folder: h.folder, member: h.address, commitment, sig };
  const res = await ctx.api<ZkJoinResponse>("/zk/join", request, step);
  if (res.txHash) step({ kind: "arkiv-tx", label: "Joined the anonymous writer group (relayed)", hash: res.txHash, explorerUrl: txUrl("arkiv", res.txHash), ok: true });
  for (let i = 0; i < 20; i++) {
    g = await zkGroup(ctx, h, step);
    if (g.joined) return g;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new DriveError("NETWORK", "Your join didn't show up on Arkiv in time. Try again in a minute.");
}

/** Joined, with enough writers to hide among, and the proving files loaded: ready to prove. */
export async function zkReady(ctx: ClientCore, h: Holding, step: StepSink) {
  const g = await zkJoin(ctx, h, step);
  if (!g.inGroup) throw new DriveError("NOT_AUTHORIZED", "You can't write to this folder now.");
  if (g.leaves.length < ZK_MIN_WRITERS) {
    throw new DriveError("NOT_AUTHORIZED", `You're the only writer here who has turned on anonymous uploads, so it wouldn't hide anything yet. It needs at least ${ZK_MIN_WRITERS}.`);
  }
  const files = await loadZkArtifacts(async (path) => {
    const res = await ctx.apiFetch(path, { method: "GET" }, step);
    if (!res.ok) throw new DriveError("NETWORK", `Haven API ${path}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  });
  step({ kind: "check", label: "Proving files match their pinned hashes", detail: "Semaphore depth 5 (sha256)", ok: true });
  return { ...g, files, holding: h };
}

export async function zkUpload(ctx: ClientCore, h: Holding, zk: ZkReady, padded: Uint8Array, step: StepSink): Promise<Hex> {
  const time = now();
  const proof = await proveWrite(zk.identity, zk.leaves, zkUploadMessage({ folder: h.folder, bodySha256: toHex(sha256(padded)), time }), zk.files);
  step({ kind: "check", label: "Zero-knowledge proof for the upload", detail: `one of ${zk.leaves.length} writers, no signer`, ok: true });
  const { reference } = await ctx.api<{ reference: string }>("/zk/upload", undefined, step, "POST", {
    method: "POST",
    headers: { "content-type": "application/octet-stream", ...zkUploadHeaders(h.folder, time, proof) },
    body: padded as Uint8Array<ArrayBuffer>,
  });
  const ref = normalizeRef(reference);
  step({ kind: "swarm", label: "Encrypted file stored (anonymous upload)", ref, paddedBytes: padded.length, ok: true });
  return ref;
}

export async function zkFile(
  ctx: ClientCore,
  zk: ZkReady,
  entry: { folder: Address; fileId: string; version: number; epoch: number; swarmRef: Hex; meta: Uint8Array },
  step: StepSink,
): Promise<Hex> {
  const proof = await proveWrite(zk.identity, zk.leaves, zkFileMessage(entry), zk.files);
  step({ kind: "check", label: "Zero-knowledge proof for the file entry", detail: `one of ${zk.leaves.length} writers; root ${proof.merkleTreeRoot.slice(0, 10)}…`, ok: true });
  const request: ZkFileRequest = { ...entry, meta: toHex(entry.meta), proof: toHex(packProof(proof)) };
  const res = await ctx.api<ZkFileResponse>("/zk/file", request, step);
  step({ kind: "arkiv-tx", label: "Anonymous file entry (relayed, proof checked)", hash: res.txHash, explorerUrl: txUrl("arkiv", res.txHash), ok: true });
  return res.entityKey;
}

export async function anonymousWriters(ctx: ClientCore, folder: Address): Promise<AnonymousWriters> {
  const f = getAddress(folder);
  const h = await holding(ctx, f);
  const sepolia = ctx.sepolia(undefined, h.address);
  const [g, a, holders] = await Promise.all([zkGroup(ctx, h), accessOf(sepolia, f, h.address), writerCount(sepolia, f)]);
  const role = roleOf(a.roles);
  const canJoin = a.via === "owner" || role === "editor" || role === "manager";
  return {
    folder: f,
    joined: g.joined,
    canJoin,
    writers: g.leaves.length,
    minimum: ZK_MIN_WRITERS,
    onlyWriter: canJoin && holders === 1,
  };
}

export async function joinAnonymousWriters(ctx: ClientCore, folder: Address): Promise<AnonymousWriters> {
  const f = getAddress(folder);
  await ctx.receipts.run("Turn on anonymous uploads", async (step) => {
    await zkJoin(ctx, await holding(ctx, f), step);
  });
  return anonymousWriters(ctx, f);
}

/** What zkReady returns: joined, enough writers, proving files loaded. */
export type ZkReady = Awaited<ReturnType<typeof zkReady>>;
