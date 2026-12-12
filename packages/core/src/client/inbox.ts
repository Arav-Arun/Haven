// Shared with me: finding the welcome notes addressed to this user's keys, and listing those folders.

import { type IncomingShare, type Role, type Timestamp } from "@haven/types";
import { toHex } from "viem";

import { listWelcomes, weekBucket } from "../arkiv";
import { accessOf, roleOf } from "../ens";
import { driveRegistryAbi } from "../generated";
import { openWelcome } from "../stealth";

import type { ClientCore } from "./core";
import { now, lower, ownerNameOf, kindOf, type StoredShare } from "./shared";
import { readFolderSummary, toFolder } from "./folder-state";
import { shareHolding, storedShares, updateStoredShares } from "./holdings";

/** How many weeks of welcome notes "Shared with me" scans on a first look. */
const WELCOME_WEEKS = 8;

export async function sharedWithMe(ctx: ClientCore, opts?: { since?: Timestamp }): Promise<IncomingShare[]> {
  const keys = ctx.requireKeys();
  const t = now();
  const from = weekBucket(opts?.since ?? t - WELCOME_WEEKS * 7 * 86_400);
  const buckets = Array.from({ length: Math.min(weekBucket(t) - from + 1, 26) }, (_, i) => weekBucket(t) - i);
  const welcomes = await listWelcomes(ctx.arkiv(), buckets);
  const stored = await storedShares(ctx);
  const known = new Set(stored.map((s) => lower(s.folder)));
  // Opening a note is local work; checking who wrote it costs network reads. So every note is tried first, and only
  // the ones that open (ours) are checked. The same check runs on the same notes before anything is kept, but it no
  // longer grows with every share anyone has made.
  const mine = new Map<string, NonNullable<Awaited<ReturnType<typeof openWelcome>>>>();
  const candidates: typeof welcomes.records = [];
  for (const w of welcomes.records) {
    if (known.has(lower(w.folder))) continue;
    const opened = await openWelcome({
      spendingPrivateKey: keys.spendingPrivateKey,
      folder: w.folder,
      note: { ephemeralPublicKey: w.ephemeralPub, sealedMemberKey: w.sealedMemberKey },
    });
    if (!opened) continue;
    mine.set(lower(w.key), opened);
    candidates.push(w);
  }
  const valid = candidates.length ? (await ctx.validator().shareRecords(candidates)).valid : [];
  const found: StoredShare[] = [];
  for (const w of valid) {
    const opened = mine.get(lower(w.key));
    if (!opened || known.has(lower(w.folder))) continue;
    found.push({ folder: w.folder, sk: opened.stealthPrivateKey, mk: toHex(opened.memberKey), seen: w.createdAt });
    known.add(lower(w.folder));
  }
  if (found.length) {
    await updateStoredShares(ctx, (list) => {
      for (const f of found) if (!list.some((x) => lower(x.folder) === lower(f.folder))) list.push(f);
    });
    stored.push(...found);
  }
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
