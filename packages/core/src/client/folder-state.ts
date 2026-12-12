// Folder state: reading a folder's records from Arkiv, validating them, opening my key copies, and writing new key
// versions. Reads are cached for a few seconds, because a page and the action that follows it need the same records.

import { DriveError, type AccessVia, type Address, type Folder, type Hex } from "@haven/types";
import { bytesToHex, getAddress, hexToBytes } from "viem";

import { keyCopyOp, listFiles as arkivListFiles, listKeyCopies, listRefreshes, listRosters, listRotations, listTombs, listZkFiles, listZkJoins, rosterOp, rotationOp, writeEntities, type CreateOp, type RosterRecord } from "../arkiv";
import { randomBytes } from "../crypto";
import { accessOf, roleOf } from "../ens";
import { chainHead, deriveEpochKey, epochKeyFor, epochSecondsFor, rosterKey, type EpochSchedule } from "../epochs";
import { openKeyCopy, sealKeyCopy, type KeyCopy } from "../keycopies";
import { type StepSink } from "../receipts";
import { openFolderName, openRoster, sealFolderName, sealRoster, type Roster } from "../records";

import type { ClientCore } from "./core";
import { now, lower, kindOf, type FolderInfo, type Holding, type FolderKeys, epochKeyFrom } from "./shared";
import { holding, storedShares, updateStoredShares } from "./holdings";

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
  keys.catch(() => ctx.folderReads.delete(key));
  return keys;
}

async function readFolderFresh(ctx: ClientCore, folder: Address, h: Holding, step?: StepSink): Promise<FolderKeys> {
  const reader = ctx.arkiv(step, h.address);
  const [rotations, refreshes, files, tombs, copies, zkFiles, zkJoins] = await Promise.all([
    listRotations(reader, folder),
    listRefreshes(reader, folder),
    arkivListFiles(reader, folder),
    listTombs(reader, folder),
    listKeyCopies(reader, folder, h.address),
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
 * key copies, validated exactly as in a full read. A fresh full read is reused when there is one. Not stored in the
 * full-read cache, since it has no files.
 */
export async function readFolderSummary(ctx: ClientCore, folder: Address, h: Holding): Promise<FolderKeys> {
  const key = `${lower(folder)}:${lower(h.address)}`;
  const full = ctx.folderReads.get(key);
  if (full && now() - full.at < READ_CACHE_S) return full.keys;
  const hit = ctx.folderSummaries.get(key);
  if (hit && now() - hit.at < READ_CACHE_S) return hit.keys;
  const keys = (async () => {
    const reader = ctx.arkiv(undefined, h.address);
    const [rotations, refreshes, copies] = await Promise.all([
      listRotations(reader, folder),
      listRefreshes(reader, folder),
      listKeyCopies(reader, folder, h.address),
    ]);
    // The validator derives versions and refresh state from rotations and refreshes only; files don't enter into it.
    const reading = await ctx.validator(undefined, h.address).folder({
      folder,
      rotations: rotations.records,
      refreshes: refreshes.records,
      files: [],
      tombs: [],
      zk: { files: [], joins: [] },
      malformed: rotations.malformed + refreshes.malformed,
    });
    return openFolderKeys(ctx, folder, h, reading, copies.records);
  })();
  ctx.folderSummaries.set(key, { at: now(), keys });
  keys.catch(() => ctx.folderSummaries.delete(key));
  return keys;
}

/** Validates my key copies, opens them, and reads the folder's name from the newest version I can open. */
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
  return toFolder(ctx, f, h, await readFolder(ctx, f, h));
}

/** Writes a folder version: a new secret, its rotation (with the sealed name), roster and every key copy. */
export async function writeVersion(
  ctx: ClientCore,
  h: Holding,
  p: { version: number; info: FolderInfo; roster: Roster; label: string },
  step: StepSink,
): Promise<Hex[]> {
  const t0 = now();
  const schedule: EpochSchedule = { t0, epochSeconds: epochSecondsFor(ctx.cfg.demoMode) };
  const fs = randomBytes(32);
  const head = chainHead(fs);
  const ops: CreateOp[] = [
    rotationOp({
      folder: h.folder,
      version: p.version,
      t0,
      epochLength: schedule.epochSeconds,
      name: await sealFolderName(deriveEpochKey(head, 0), h.folder, p.version, JSON.stringify(p.info)),
    }),
    rosterOp({ folder: h.folder, version: p.version, ...(await sealRoster(rosterKey(fs), h.folder, p.version, p.roster)) }),
    keyCopyOp({
      folder: h.folder,
      recipient: h.address,
      version: p.version,
      sealed: await sealKeyCopy(h.seal, h.folder, { kind: "secret", version: p.version, key: fs }),
      until: null,
    }),
  ];
  for (const m of [...p.roster.managers, ...p.roster.members]) {
    if (m.until !== null && m.until <= t0) continue;
    const copy: KeyCopy | null =
      m.role === "manager"
        ? { kind: "secret", version: p.version, key: fs }
        : (() => {
            const e = epochKeyFor(head, schedule, m.until);
            return e ? { kind: "epoch" as const, version: p.version, ...e } : null;
          })();
    if (!copy) continue;
    ops.push(
      keyCopyOp({ folder: h.folder, recipient: m.address, version: p.version, sealed: await sealKeyCopy(m.memberKey, h.folder, copy), until: m.until }),
    );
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
  const fk = await readFolder(ctx, f, h, step);
  const current = await latestRoster(ctx, f, fk, h);
  if (!current) throw new DriveError("NOT_AUTHORIZED", "Only managers can change who has access.");
  return { h, fk, current };
}
