// Shared with me: finding the welcome notes addressed to this user's keys, and listing those folders.

import { type IncomingShare, type Role, type Timestamp } from "@haven/types";
import { toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { listWelcomes, weekBucket } from "../arkiv";
import { accessOf, roleOf } from "../ens";
import { driveRegistryAbi } from "../generated";
import { openWelcome } from "../stealth";

import type { ClientCore } from "./core";
import { STORE, json, lower, now, ownerNameOf, parse, kindOf, type StoredShare } from "./shared";
import { readFolderSummary, toFolder } from "./folder-state";
import { shareHolding, storedShares, updateStoredShares } from "./holdings";

/** Weeks of welcome notes "Shared with me" reads each time, so a share given again or changed is noticed. */
const RECENT_WEEKS = 8;
/** Arkiv keeps a welcome note for at most 182 days, so a device's first look goes back over all of them. */
const ALL_WEEKS = 26;

/** What a share can do now, from least (its access ended) to most. */
const RANK: (Role | null)[] = [null, "viewer", "editor", "manager"];

/**
 * The share to use for one folder out of `options` (newest first). Every share has its own address, so someone removed
 * and added back, or given another role, has several, and only the chain says which of them works: the one with the
 * most access now, or the newest when they're equal. Null when the chain can't be read.
 */
async function bestShare(ctx: ClientCore, options: StoredShare[]): Promise<StoredShare | null> {
  if (options.length === 1) return options[0]!;
  try {
    const ranks = await Promise.all(options.map(async (s) => {
      const { address } = privateKeyToAccount(s.sk);
      return RANK.indexOf(roleOf((await accessOf(ctx.sepolia(undefined, address), s.folder, address)).roles));
    }));
    return options[ranks.indexOf(Math.max(...ranks))]!;
  } catch {
    return null;
  }
}

/** Opens this user's welcome notes from `buckets` and keeps, for each folder, the share that works now. */
async function collectShares(ctx: ClientCore, buckets: number[]): Promise<StoredShare[]> {
  const keys = ctx.requireKeys();
  const welcomes = await listWelcomes(ctx.arkiv(), buckets);
  const held = new Map((await storedShares(ctx)).map((s) => [lower(s.folder), s]));
  // Opening a note is local work; checking who wrote it costs network reads. So every note is tried first, and only
  // the ones that open (ours) and aren't the share already held are checked, before anything is kept.
  const opened = new Map<string, { sk: Hex; mk: Hex }>();
  const candidates: typeof welcomes.records = [];
  for (const w of welcomes.records) {
    const note = await openWelcome({
      spendingPrivateKey: keys.spendingPrivateKey,
      folder: w.folder,
      note: { ephemeralPublicKey: w.ephemeralPub, sealedMemberKey: w.sealedMemberKey },
    });
    if (!note || note.stealthPrivateKey === held.get(lower(w.folder))?.sk) continue;
    opened.set(lower(w.key), { sk: note.stealthPrivateKey, mk: toHex(note.memberKey) });
    candidates.push(w);
  }
  const valid = candidates.length ? (await ctx.validator().shareRecords(candidates)).valid : [];
  const byFolder = new Map<string, StoredShare[]>();
  for (const w of valid) {
    const id = lower(w.folder);
    const current = held.get(id);
    if (!byFolder.has(id)) byFolder.set(id, current ? [current] : []);
    byFolder.get(id)!.push({ folder: w.folder, ...opened.get(lower(w.key))!, seen: w.createdAt });
  }
  const chosen: StoredShare[] = [];
  for (const [id, options] of byFolder) {
    options.sort((a, b) => b.seen - a.seen);
    const best = (await bestShare(ctx, options)) ?? held.get(id) ?? options[0]!;
    if (best !== held.get(id)) chosen.push(best);
  }
  if (!chosen.length) return storedShares(ctx);
  return updateStoredShares(ctx, (list) => {
    for (const { folder, sk, mk, seen } of chosen) {
      const old = list.find((s) => lower(s.folder) === lower(folder));
      if (!old) {
        list.push({ folder, sk, mk, seen });
        continue;
      }
      // Subfolders that follow a folder borrow its key (adoptInherited) and are listed after it, so they move with it;
      // a subfolder getting a share of its own moves alone. What's remembered about each folder stays: its name, and
      // the key copies that open its older files.
      const users = list.filter((s) => s.sk === old.sk);
      for (const s of users[0] === old ? users : [old]) {
        Object.assign(s, { sk, mk });
        ctx.holdings.delete(lower(s.folder));
      }
      old.seen = seen;
    }
    return list;
  });
}

/**
 * The first week this device still has to read welcome notes from: all of them until one full look has worked, then
 * the recent weeks, or further back if it has been away for longer.
 */
async function scanFrom(ctx: ClientCore, week: number): Promise<number> {
  const scanned = parse<number>(await ctx.cfg.storage.get(STORE.scanned));
  return scanned === null ? week - ALL_WEEKS : Math.max(week - ALL_WEEKS, Math.min(scanned, week - RECENT_WEEKS));
}

export async function sharedWithMe(ctx: ClientCore, opts?: { since?: Timestamp }): Promise<IncomingShare[]> {
  const keys = ctx.requireKeys();
  const week = weekBucket(now());
  const from = opts?.since === undefined ? await scanFrom(ctx, week) : Math.max(week - ALL_WEEKS, weekBucket(opts.since));
  const stored = await collectShares(ctx, Array.from({ length: week - from + 1 }, (_, i) => week - i));
  if (opts?.since === undefined && ctx.keys === keys) await ctx.cfg.storage.set(STORE.scanned, json(week));
  const since = opts?.since ?? 0;
  const wanted = stored.filter((s) => s.seen >= since);
  // Three at a time, each tried again on a slow moment; a share that still can't be read stays listed instead of
  // vanishing (a burst of parallel reads through a mixnet is what failed).
  const one = async (s: StoredShare): Promise<IncomingShare | null> => {
    const h = shareHolding(ctx, s);
    for (let attempt = 0; ; attempt++) {
      try {
        const [keys, access] = await Promise.all([
          readFolderSummary(ctx, h.folder, h),
          accessOf(ctx.sepolia(undefined, h.address), h.folder, h.address),
        ]);
        let folder = await toFolder(ctx, h.folder, h, keys, undefined, access);
        if (keys.displayName) {
          if (s.name !== keys.displayName || (folder.ensName && s.ensName !== folder.ensName)) {
            s.name = keys.displayName;
            if (folder.ensName) s.ensName = folder.ensName;
            remembered = true;
          }
        } else if (s.name) {
          const ensName = folder.ensName || s.ensName || "";
          folder = { ...folder, displayName: s.name, ensName, kind: ensName ? kindOf(ensName) : folder.kind };
        }
        const history = access.roles ? null : await ctx.sepolia(undefined, h.address).readContract({
          address: h.folder,
          abi: driveRegistryAbi,
          functionName: "historyOf",
          args: [h.address],
        });
        const last = history?.[history.length - 1];
        const role: Role = roleOf(access.roles) ?? (last ? roleOf(last.roles) : null) ?? "viewer";
        const until = access.roles ? access.until : last ? (last.endedAt ? Number(last.endedAt) : Number(last.until)) : null;
        return {
          folder,
          sharedBy: folder.kind === "room" ? "unlinked room" : (ownerNameOf(folder.ensName) ?? "a Haven user"),
          role,
          until,
          firstSeenAt: s.seen,
        };
      } catch {
        if (attempt >= 2) {
          const ensName = h.ensName ?? s.ensName ?? "";
          return {
            folder: {
              registry: h.folder,
              ensName,
              displayName: s.name ?? "Couldn't load its name, open to retry",
              kind: ensName ? kindOf(ensName) : "drive",
              parent: null,
              inherit: false,
              myAccess: null,
              version: 1,
              refreshPending: false,
            },
            sharedBy: "a Haven user",
            role: "viewer",
            until: null,
            firstSeenAt: s.seen,
          };
        }
        await new Promise((ok) => setTimeout(ok, 1500 * (attempt + 1)));
      }
    }
  };
  let remembered = false;
  const shares: (IncomingShare | null)[] = new Array(wanted.length).fill(null);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(3, wanted.length) }, async () => {
      while (next < wanted.length) {
        const i = next++;
        shares[i] = await one(wanted[i]!);
      }
    }),
  );
  if (remembered) {
    await updateStoredShares(ctx, (list) => {
      for (const x of list) {
        const seen = stored.find((s) => lower(s.folder) === lower(x.folder));
        if (seen?.name) Object.assign(x, { name: seen.name, ...(seen.ensName ? { ensName: seen.ensName } : {}) });
      }
    });
  }
  return shares.filter((s): s is IncomingShare => s !== null).sort((a, b) => b.firstSeenAt - a.firstSeenAt);
}
