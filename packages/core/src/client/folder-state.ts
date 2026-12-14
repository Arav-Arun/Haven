// Folder state: reading a folder's records from Arkiv, validating them, opening my key copies, and writing new key
// versions. Reads are cached for a few seconds, because a page and the action that follows it need the same records.

import { DriveError, type AccessVia, type Address, type Folder, type Hex } from "@haven/types";
import { bytesToHex, getAddress, hexToBytes } from "viem";

import { keyCopyOp, listFiles as arkivListFiles, listKeyCopies, listRefreshes, listRosters, listRotations, listTombs, listZkFiles, listZkJoins, rosterOp, rotationOp, writeEntities, type CreateOp, type RosterRecord } from "../arkiv";
import { randomBytes } from "../crypto";
import { accessOf, roleBits, roleOf, type SepoliaReader } from "../ens";
import { chainHead, EpochKeyChain, epochIndexForUntil, epochSecondsFor, rosterKey, type EpochSchedule } from "../epochs";
import { openKeyCopy, sealKeyCopy, type KeyCopy } from "../keycopies";
import { type StepSink } from "../receipts";
import { openFolderName, openRoster, sealFolderName, sealRoster, type Roster, type RosterMember } from "../records";

import type { ClientCore } from "./core";
import { now, lower, kindOf, type FolderInfo, type Holding, type FolderKeys, epochKeyFrom } from "./shared";
import { holding, storedShares, updateStoredShares } from "./holdings";

function readFolderBase(reader: ReturnType<ClientCore["arkiv"]>, folder: Address, holder: Address) {
  return Promise.all([
    listRotations(reader, folder),
    listRefreshes(reader, folder),
    listKeyCopies(reader, folder, holder),
  ]);
}

export type FolderBase = Awaited<ReturnType<typeof readFolderBase>>;

function folderBase(ctx: ClientCore, folder: Address, h: Holding, step?: StepSink): Promise<FolderBase> {
  const key = `${lower(folder)}:${lower(h.address)}`;
  const hit = ctx.folderBases.get(key);
  if (hit && now() - hit.at < READ_CACHE_S) return hit.result;
  const entry = { at: now(), result: readFolderBase(ctx.arkiv(step, h.address), folder, h.address) };
  ctx.folderBases.set(key, entry);
  void entry.result.catch(() => {
    if (ctx.folderBases.get(key) === entry) ctx.folderBases.delete(key);
  });
  return entry.result;
}

/** How long a folder's records, once read, are reused before being read again. */
const READ_CACHE_S = 15;

/**
 * A folder's records, read once and kept for a few seconds: a folder page and the action that follows (share,
 * upload, members) each needed them, so the same seven Arkiv queries went through the private network several times.
 * Fewer requests is faster and leaks less. Any Arkiv write by this client, and the end of every action, clears it.
 */
export async function readFolder(ctx: ClientCore, folder: Address, h: Holding, step?: StepSink): Promise<FolderKeys> {
  const key = `${lower(folder)}:${lower(h.address)}`;
  const hit = ctx.folderReads.get(key);
  if (hit && now() - hit.at < READ_CACHE_S) return hit.keys;
  const keys = readFolderFresh(ctx, folder, h, step);
  ctx.folderReads.set(key, { at: now(), keys });
  void keys.catch(() => {
    if (ctx.folderReads.get(key)?.keys === keys) ctx.folderReads.delete(key);
  });
  return keys;
}

async function readFolderFresh(ctx: ClientCore, folder: Address, h: Holding, step?: StepSink): Promise<FolderKeys> {
  const reader = ctx.arkiv(step, h.address);
  const [[rotations, refreshes, copies], files, tombs, zkFiles, zkJoins] = await Promise.all([
    folderBase(ctx, folder, h, step),
    arkivListFiles(reader, folder),
    listTombs(reader, folder),
    listZkFiles(reader, folder),
    listZkJoins(reader, folder),
  ]);
  const validator = ctx.validator(step, h.address);
  const reading = await validator.folder({
    folder,
    rotations: rotations.records,
    refreshes: refreshes.records,
    files: files.records,
    tombs: tombs.records,
    zk: { files: zkFiles.records, joins: zkJoins.records },
    malformed: rotations.malformed + refreshes.malformed + files.malformed + tombs.malformed + zkFiles.malformed + zkJoins.malformed,
  });
  return openFolderKeys(ctx, folder, h, reading, copies.records, step);
}

/**
 * What a folder list needs (its name, version, refresh state) without its files: rotations, refresh requests and my
 * key copies. Shares the underlying lookups with a full read without waiting on file history.
 */
export async function readFolderSummary(ctx: ClientCore, folder: Address, h: Holding, step?: StepSink): Promise<FolderKeys> {
  const key = `${lower(folder)}:${lower(h.address)}`;
  const hit = ctx.folderSummaries.get(key);
  if (hit && now() - hit.at < READ_CACHE_S) return hit.keys;
  const keys = (async () => {
    const [rotations, refreshes, copies] = await folderBase(ctx, folder, h, step);
    // The validator derives versions and refresh state from rotations and refreshes only; files don't enter into it.
    const reading = await ctx.validator(step, h.address).folder({
      folder,
      rotations: rotations.records,
      refreshes: refreshes.records,
      files: [],
      tombs: [],
      zk: { files: [], joins: [] },
      malformed: rotations.malformed + refreshes.malformed,
    });
    return openFolderKeys(ctx, folder, h, reading, copies.records, step);
  })();
  ctx.folderSummaries.set(key, { at: now(), keys });
  void keys.catch(() => {
    if (ctx.folderSummaries.get(key)?.keys === keys) ctx.folderSummaries.delete(key);
  });
  return keys;
}

/**
 * A member's opened key copies, kept on the device and merged back in: their Arkiv copy leaves when their access ends,
 * and without this the files they could already read would lock too. Only keys they were given are kept.
 */
async function keepCopies(ctx: ClientCore, folder: Address, mine: Map<number, KeyCopy>): Promise<void> {
  const share = (await storedShares(ctx)).find((s) => lower(s.folder) === lower(folder));
  if (!share) return;
  for (const c of share.copies ?? []) {
    if (mine.has(c.version)) continue;
    const key = hexToBytes(c.key);
    mine.set(c.version, c.kind === "secret" ? { kind: "secret", version: c.version, key } : { kind: "epoch", version: c.version, index: c.index!, key });
  }
  const known = new Set((share.copies ?? []).map((c) => `${c.version}:${c.kind}:${c.index ?? ""}`));
  const fresh = [...mine.values()].filter((c) => !known.has(`${c.version}:${c.kind}:${c.kind === "epoch" ? c.index : ""}`));
  if (!fresh.length) return;
  await updateStoredShares(ctx, (list) => {
    const s = list.find((x) => lower(x.folder) === lower(folder));
    if (!s) return;
    // One copy per version: a later one for the same version (a renewed share) has a later end, so it replaces it.
    const byVersion = new Map((s.copies ?? []).map((c) => [c.version, c]));
    for (const c of fresh) {
      byVersion.set(c.version, { kind: c.kind, version: c.version, ...(c.kind === "epoch" ? { index: c.index } : {}), key: bytesToHex(c.key) });
    }
    s.copies = [...byVersion.values()];
  });
}

async function openFolderKeys(
  ctx: ClientCore,
  folder: Address,
  h: Holding,
  reading: FolderKeys["reading"],
  copyRecords: Awaited<ReturnType<typeof listKeyCopies>>["records"],
  step?: StepSink,
): Promise<FolderKeys> {
  const checked = await ctx.validator(step, h.address).shareRecords(copyRecords);
  const mine = new Map<number, KeyCopy>();
  for (const c of checked.valid) {
    try {
      mine.set(c.version, await openKeyCopy(h.seal, folder, c.version, c.sealed));
    } catch {
      // a copy for someone else's material, or tampered: ignore
    }
  }
  if (h.source === "share") await keepCopies(ctx, folder, mine);
  // The name: from the newest version whose epoch 0 I can open.
  let info: FolderInfo | null = null;
  let displayName = "";
  for (const v of [...reading.versions.keys()].sort((a, b) => b - a)) {
    const key = epochKeyFrom(mine, v, 0);
    if (!key) continue;
    try {
      const raw = await openFolderName(key, folder, v, reading.versions.get(v)!.name);
      try {
        const parsed = JSON.parse(raw) as FolderInfo;
        info = parsed;
        displayName = parsed.d;
      } catch {
        displayName = raw;
      }
      break;
    } catch {
      // try an older version
    }
  }
  return { reading, copies: mine, info, displayName };
}

export async function toFolder(
  ctx: ClientCore,
  folder: Address,
  h: Holding,
  fk: FolderKeys,
  step?: StepSink,
  access?: Awaited<ReturnType<typeof accessOf>>,
): Promise<Folder> {
  const a = access ?? (await accessOf(ctx.sepolia(step, h.address), folder, h.address));
  const role = roleOf(a.roles);
  const ensName = fk.info?.e ?? h.ensName ?? "";
  if (fk.info?.e) h.ensName = fk.info.e;
  return {
    registry: folder,
    ensName,
    displayName: fk.displayName || "Untitled",
    kind: ensName ? kindOf(ensName) : "drive",
    parent: fk.info?.p ?? null,
    inherit: fk.info?.i === 1,
    myAccess:
      a.via === "owner"
        ? { role: "owner", until: null, via: "owner" }
        : role
          ? { role, until: a.until, via: (a.via ?? "direct") as AccessVia }
          : null,
    version: fk.reading.latestVersion,
    refreshPending: fk.reading.refreshOpen,
  };
}

/**
 * A folder this client has just made: everything is known from what it wrote, so nothing is read back from Arkiv
 * (that read-back, through a private network, was most of the wait after creating something).
 */
export function freshFolder(ctx: ClientCore, registry: Address, ensName: string, displayName: string, parent: Address | null, inherit: boolean): Folder {
  const folder: Folder = {
    registry,
    ensName,
    displayName,
    kind: kindOf(ensName),
    parent,
    inherit,
    myAccess: { role: "owner", until: null, via: "owner" },
    version: 1,
    refreshPending: false,
  };
  // Listed right away: the chain's log index can lag a new registration by a few blocks.
  const list = folder.kind === "room" ? "rooms" : folder.kind === "group" ? "groups" : parent ? lower(parent) : "root";
  ctx.recent.set(lower(registry), { list, folder, at: now() });
  return folder;
}

export async function getFolder(ctx: ClientCore, folder: Address): Promise<Folder> {
  const f = getAddress(folder);
  const h = await holding(ctx, f);
  const [summary, access] = await Promise.all([
    readFolderSummary(ctx, f, h),
    accessOf(ctx.sepolia(undefined, h.address), f, h.address),
  ]);
  return toFolder(ctx, f, h, summary, undefined, access);
}

/** Reuse one hash chain for every member of a version, including members with the same expiry. */
export async function memberCopyOp(
  folder: Address, version: number, secret: Uint8Array, chain: EpochKeyChain, schedule: EpochSchedule, m: RosterMember,
): Promise<CreateOp | null> {
  let copy: KeyCopy;
  if (m.role === "manager") copy = { kind: "secret", version, key: secret };
  else {
    const index = epochIndexForUntil(schedule, m.until);
    if (index === null) return null;
    copy = { kind: "epoch", version, index, key: chain.key(index) };
  }
  return keyCopyOp({ folder, recipient: m.address, version, sealed: await sealKeyCopy(m.memberKey, folder, copy), until: m.until });
}

/** A roster may predate a revocation or a shorter grant. Never issue a new key from it alone. */
export async function rotationRecipients(reader: SepoliaReader, folder: Address, roster: Roster, at: number): Promise<Roster> {
  const people = [...roster.managers, ...roster.members].filter((m) => m.until === null || m.until > at);
  const live = await Promise.all(people.map((m) => accessOf(reader, folder, m.address)));
  const keep: typeof people = [];
  for (const [i, member] of people.entries()) {
    const access = live[i]!;
    if (!access.roles || (access.until !== null && access.until <= at)) continue;
    const required = roleBits(member.role);
    if ((access.roles & required) !== required) {
      throw new DriveError("NOT_AUTHORIZED", "Folder roles have changed. Reload the member list before rotating keys.");
    }
    const until = access.until !== null && (member.until === null || access.until < member.until) ? access.until : member.until;
    keep.push({ ...member, until });
  }
  return { ...roster, managers: keep.filter((m) => m.role === "manager"), members: keep.filter((m) => m.role !== "manager") };
}

/** Writes a folder version: a new secret, its rotation (with the sealed name), roster and every key copy. */
export async function writeVersion(
  ctx: ClientCore,
  h: Holding,
  p: { version: number; info: FolderInfo; roster: Roster; label: string },
  step: StepSink,
): Promise<Hex[]> {
  const t0 = now();
  const roster = p.version === 1 ? p.roster : await rotationRecipients(ctx.sepolia(step, h.address), h.folder, p.roster, t0);
  const schedule: EpochSchedule = { t0, epochSeconds: epochSecondsFor(ctx.cfg.demoMode) };
  const fs = randomBytes(32);
  const chain = new EpochKeyChain(chainHead(fs));
  const ops: CreateOp[] = [
    rotationOp({
      folder: h.folder,
      version: p.version,
      t0,
      epochLength: schedule.epochSeconds,
      name: await sealFolderName(chain.key(0), h.folder, p.version, JSON.stringify(p.info)),
    }),
    rosterOp({ folder: h.folder, version: p.version, ...(await sealRoster(rosterKey(fs), h.folder, p.version, roster)) }),
    keyCopyOp({
      folder: h.folder,
      recipient: h.address,
      version: p.version,
      sealed: await sealKeyCopy(h.seal, h.folder, { kind: "secret", version: p.version, key: fs }),
      until: null,
    }),
  ];
  for (const m of [...roster.managers, ...roster.members]) {
    if (m.until !== null && m.until <= t0) continue;
    const op = await memberCopyOp(h.folder, p.version, fs, chain, schedule, m);
    if (op) ops.push(op);
  }
  return (await writeEntities(ctx.arkivWriter(h.key, step, h.address), ops, p.label, step)).keys;
}

export async function latestRoster(ctx: ClientCore, folder: Address, fk: FolderKeys, h: Holding): Promise<{ roster: Roster; version: number } | null> {
  const v = fk.reading.latestVersion;
  const copy = fk.copies.get(v);
  if (!copy || copy.kind !== "secret") return null;
  const rosters = await listRosters(ctx.arkiv(undefined, h.address), folder);
  const valid = (await ctx.validator(undefined, h.address).shareRecords(rosters.records)).valid
    .filter((r: RosterRecord) => r.version === v)
    .sort((a, b) => Number(b.createdAtBlock - a.createdAtBlock));
  for (const r of valid) {
    try {
      return { roster: await openRoster(rosterKey(copy.key), folder, v, r), version: v };
    } catch {
      // not openable: try the next
    }
  }
  return { roster: { managers: [], members: [] }, version: v };
}

export async function managed(ctx: ClientCore, f: Address, step?: StepSink) {
  const h = await holding(ctx, f);
  const fk = await readFolderSummary(ctx, f, h, step);
  const current = await latestRoster(ctx, f, fk, h);
  if (!current) throw new DriveError("NOT_AUTHORIZED", "Only managers can change who has access.");
  return { h, fk, current };
}
