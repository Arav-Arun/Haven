// Holdings: which key this user holds for a folder (own drive K, a room key K_room, or a share's stealth key S).

import { DriveError, type Address } from "@haven/types";
import { getAddress, hexToBytes, isAddressEqual } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { accessOf, driveOwner } from "../ens";
import { ownSealKey, roomKey } from "../keys";

import type { ClientCore } from "./core";
import { STORE, now, lower, json, parse, type Holding, type StoredShare } from "./shared";

export function ownHolding(ctx: ClientCore, folder: Address, ensName?: string): Holding {
  const keys = ctx.requireKeys();
  const h: Holding = {
    folder,
    key: keys.driveKey,
    address: keys.driveAddress,
    seal: ownSealKey(keys.driveKey, folder),
    source: "own",
    ...(ensName ? { ensName } : {}),
  };
  ctx.holdings.set(lower(folder), h);
  return h;
}

export function roomHolding(ctx: ClientCore, folder: Address, n: number, ensName?: string): Holding {
  const key = roomKey(ctx.requireKeys(), n);
  const h: Holding = {
    folder,
    key,
    address: privateKeyToAccount(key).address,
    seal: ownSealKey(key, folder),
    source: "room",
    ...(ensName ? { ensName } : {}),
  };
  ctx.holdings.set(lower(folder), h);
  return h;
}

export async function storedShares(ctx: ClientCore): Promise<StoredShare[]> {
  return parse<StoredShare[]>(await ctx.cfg.storage.get(STORE.shares)) ?? [];
}

/** Writes to the stored share list, one at a time per client, each on a fresh read, so none overwrites another. */
const shareWrites = new WeakMap<ClientCore, Promise<unknown>>();
export function updateStoredShares<T>(ctx: ClientCore, change: (list: StoredShare[]) => T): Promise<T> {
  const run = (shareWrites.get(ctx) ?? Promise.resolve()).then(async () => {
    const list = await storedShares(ctx);
    const result = change(list);
    await ctx.cfg.storage.set(STORE.shares, json(list));
    return result;
  });
  shareWrites.set(ctx, run.catch(() => undefined));
  return run;
}

export function shareHolding(ctx: ClientCore, s: StoredShare): Holding {
  const folder = getAddress(s.folder);
  const h: Holding = {
    folder,
    key: s.sk,
    address: privateKeyToAccount(s.sk).address,
    seal: hexToBytes(s.mk),
    source: "share",
  };
  ctx.holdings.set(lower(folder), h);
  return h;
}

/** The key the user holds for a folder: own drive, a room, or a share. */
export async function holding(ctx: ClientCore, folder: Address): Promise<Holding> {
  const hit = ctx.holdings.get(lower(folder));
  if (hit) return hit;
  for (const s of await storedShares(ctx)) if (isAddressEqual(s.folder, folder)) return shareHolding(ctx, s);
  // Owned folders and rooms: the registry's owner is K or one of the K_room keys.
  const owner = await driveOwner(ctx.sepolia(), folder);
  const keys = ctx.requireKeys();
  if (isAddressEqual(owner, keys.driveAddress)) return ownHolding(ctx, folder);
  const rooms = parse<number>(await ctx.cfg.storage.get(STORE.rooms)) ?? 0;
  for (let n = 0; n <= rooms + 2; n++) {
    if (isAddressEqual(owner, privateKeyToAccount(roomKey(keys, n)).address)) return roomHolding(ctx, folder, n);
  }
  // A subfolder that inherits a folder shared with us: the same member address holds a role there too.
  for (const s of await storedShares(ctx)) {
    const address = privateKeyToAccount(s.sk).address;
    const a = await accessOf(ctx.sepolia(undefined, address), folder, address).catch(() => null);
    if (a && a.roles !== 0n) return adoptInherited(ctx, folder, s);
  }
  throw new DriveError("NOT_AUTHORIZED", "You don't hold a key for this folder.");
}

/** Keeps the parent share's member key for an inheriting subfolder, so it's found again without a lookup. */
async function adoptInherited(ctx: ClientCore, folder: Address, from: StoredShare): Promise<Holding> {
  await updateStoredShares(ctx, (list) => {
    if (!list.some((x) => isAddressEqual(x.folder, folder))) list.push({ folder: getAddress(folder), sk: from.sk, mk: from.mk, seen: now() });
  });
  return shareHolding(ctx, { folder: getAddress(folder), sk: from.sk, mk: from.mk, seen: now() });
}
