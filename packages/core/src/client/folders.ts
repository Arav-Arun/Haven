// Folders, groups and rooms: listing them, and creating them (an ENSv2 registry per folder plus its first key version).

import { DriveError, type Address, type Folder, type IncomingShare } from "@haven/types";
import { getAddress, isAddressEqual } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { compatibleImplementation, requireDeployed } from "../addresses";
import { solveRoomPow, type RoomResponse } from "../api";
import { accessOf, createFolder as ensCreateFolder, randomLabel } from "../ens";
import { toDriveError } from "../errors";
import { ownSealKey, roomKey } from "../keys";

import type { ClientCore } from "./core";
import { STORE, now, lower, json, parse, kindOf, type Holding } from "./shared";
import { freshFolder, getFolder, readFolderSummary, toFolder, writeVersion } from "./folder-state";
import { ensureGas, topUpLater } from "./gas";
import { holding, ownHolding, roomHolding } from "./holdings";
import { sharedWithMe } from "./inbox";
import { syncInherited } from "./inherit";

/** The user's rooms, found by their keys: room n is owned by K_room[n], and n counts up from 0. */
async function ownRooms(ctx: ClientCore, fresh = false): Promise<{ registry: Address; holding: Holding }[]> {
  const keys = ctx.requireKeys();
  const byOwner = new Map((await ctx.children(requireDeployed("roomsRegistry"), fresh)).filter((c) => c.registry).map((c) => [lower(c.owner), c]));
  const rooms: { registry: Address; holding: Holding }[] = [];
  for (let n = 0; ; n++) {
    const c = byOwner.get(lower(privateKeyToAccount(roomKey(keys, n)).address));
    if (!c) break;
    rooms.push({ registry: c.registry!, holding: roomHolding(ctx, c.registry!, n, `${c.label}.rooms.haven.eth`) });
  }
  if (ctx.keys === keys) await countRooms(ctx, rooms.length);
  return rooms;
}

/**
 * How many room keys are in use, as far as this device knows. It only goes up: the chain's log index can lag behind a
 * room just made, and counting that room's key as free would give the next room the same key.
 */
async function countRooms(ctx: ClientCore, atLeast: number): Promise<number> {
  const known = parse<number>(await ctx.cfg.storage.get(STORE.rooms)) ?? 0;
  if (atLeast > known) await ctx.cfg.storage.set(STORE.rooms, json(atLeast));
  return Math.max(atLeast, known);
}

export async function listFolders(
  ctx: ClientCore,
  parent: Address | "root" | "rooms" | "groups",
  onProgress?: (folders: Folder[]) => void,
): Promise<Folder[]> {
  const keys = ctx.requireKeys();
  const found: { registry: Address; holding: Holding }[] = [];
  if (parent === "rooms") {
    found.push(...(await ownRooms(ctx)));
  } else {
    const registry = parent === "root" || parent === "groups" ? ctx.driveRoot : getAddress(parent);
    if (!registry) return [];
    const prefix = parent === "groups" ? "g-" : "f-";
    const parentName = parent === "root" || parent === "groups" ? ctx.ensName : (await holding(ctx, registry)).ensName;
    for (const c of await ctx.children(registry)) {
      if (!c.registry || !c.label.startsWith(prefix)) continue;
      const name = parentName ? `${c.label}.${parentName}` : undefined;
      if (isAddressEqual(c.owner, keys.driveAddress)) found.push({ registry: c.registry, holding: ownHolding(ctx, c.registry, name) });
      else {
        const h = ctx.holdings.get(lower(c.registry)) ?? (await holding(ctx, c.registry).catch(() => null));
        if (h) {
          if (name && !h.ensName) h.ensName = name;
          found.push({ registry: c.registry, holding: h });
        }
      }
    }
  }
  // A few at a time, each tried again on a slow moment: a burst of parallel reads through a mixnet is what used to
  // fail, and a folder that failed used to vanish from the list. One that still can't be read stays listed.
  const read = async ({ registry, holding: h }: { registry: Address; holding: Holding }): Promise<Folder | null> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const [summary, access] = await Promise.all([
          readFolderSummary(ctx, registry, h),
          accessOf(ctx.sepolia(undefined, h.address), registry, h.address),
        ]);
        return await toFolder(ctx, registry, h, summary, undefined, access);
      } catch (e) {
        if (attempt >= 2) {
          const ensName = h.ensName ?? "";
          return {
            registry,
            ensName,
            displayName: "Couldn't load its name, open to retry",
            kind: ensName ? kindOf(ensName) : "drive",
            parent: parent === "root" || parent === "rooms" || parent === "groups" ? null : getAddress(parent),
            inherit: false,
            myAccess: h.source === "share" ? null : { role: "owner", until: null, via: "owner" },
            version: 1,
            refreshPending: false,
          };
        }
        if (toDriveError(e).code === "NOT_FOUND") return null; // created, first version not written yet
        await new Promise((ok) => setTimeout(ok, 1500 * (attempt + 1)));
      }
    }
  };
  const folders: (Folder | null)[] = new Array(found.length).fill(null);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(3, found.length) }, async () => {
      while (next < found.length) {
        const i = next++;
        folders[i] = await read(found[i]!);
        if (onProgress && folders[i]?.version) onProgress(folders.filter((folder): folder is Folder => !!folder && folder.version > 0));
      }
    }),
  );
  const listed = folders.filter((f): f is Folder => f !== null && f.version > 0);
  // Groups someone added you to arrive as shares (the same scan as "Shared with me" finds them): list them too.
  if (parent === "groups") {
    for (const s of await sharedWithMe(ctx).catch(() => [] as IncomingShare[])) {
      if (s.folder.kind === "group" && !listed.some((f) => isAddressEqual(f.registry, s.folder.registry))) listed.push(s.folder);
    }
  }
  // Folders made here in the last ten minutes that the chain's log index hasn't caught up with yet.
  const list = parent === "root" || parent === "rooms" || parent === "groups" ? parent : lower(parent);
  for (const [id, r] of ctx.recent) {
    if (now() - r.at > 600) ctx.recent.delete(id);
    else if (r.list === list && !listed.some((f) => lower(f.registry) === id)) listed.unshift(r.folder);
  }
  return listed;
}

export async function createFolder(ctx: ClientCore, parent: Address | "root", displayName: string, opts?: { inherit?: boolean }): Promise<Folder> {
  return makeFolder(ctx, parent, displayName, "f", opts);
}

export async function createGroup(ctx: ClientCore, displayName: string): Promise<Folder> {
  return makeFolder(ctx, "root", displayName, "g");
}

async function makeFolder(ctx: ClientCore, parent: Address | "root", displayName: string, prefix: "f" | "g", opts?: { inherit?: boolean }) {
  const keys = ctx.requireKeys();
  if (!ctx.driveRoot || !ctx.ensName) throw new DriveError("NOT_SIGNED_IN", "Claim a name first.");
  // Only a subfolder can inherit: the drive root has no members of its own.
  const inherit = parent !== "root" && prefix === "f" && opts?.inherit === true;
  const parentRegistry = parent === "root" ? ctx.driveRoot : getAddress(parent);
  const parentHolding = parent === "root" ? null : await holding(ctx, parentRegistry);
  const parentName = parent === "root" ? ctx.ensName : (parentHolding?.ensName ?? (await getFolder(ctx, parentRegistry)).ensName);
  if (!parentName) throw new DriveError("NOT_FOUND", "Unknown parent folder.");
  // A folder inside a room is made, and owned, by that room's key K_room: K holds no role in a room, and using it
  // would tie the room to your name. Everywhere else, by K.
  const room = parentHolding?.source === "room" ? parentHolding : null;
  return ctx.receipts.run(prefix === "g" ? `New group "${displayName}"` : `New folder "${displayName}"`, async (step) => {
    const k: Holding = { folder: parentRegistry, key: keys.driveKey, address: keys.driveAddress, seal: new Uint8Array(32), source: "own" };
    const payer = room ? { ...room, folder: parentRegistry } : { ...k, folder: ctx.driveRoot! };
    await ensureGas(ctx, payer, { sepolia: true, arkiv: true }, step);
    const label = randomLabel(prefix);
    const { registry } = await ensCreateFolder(
      ctx.sepoliaWriter(room?.key ?? keys.driveKey, step),
      {
        parent: parentRegistry,
        implementation: compatibleImplementation((await ctx.info()).driveRegistryV2Impl),
        driveKey: room?.address ?? keys.driveAddress,
        mainWallet: room ? null : keys.wallet,
        label,
      },
      step,
    );
    const ensName = `${label}.${parentName}`;
    const h: Holding = room
      ? { folder: registry, key: room.key, address: room.address, seal: ownSealKey(room.key, registry), source: "room", ensName }
      : ownHolding(ctx, registry, ensName);
    if (room) ctx.holdings.set(lower(registry), h);
    await writeVersion(
      ctx,
      h,
      {
        version: 1,
        info: { d: displayName, e: ensName, p: parent === "root" ? null : parentRegistry, ...(inherit ? { i: 1 as const } : {}) },
        roster: { managers: [], members: [] },
        label: "Folder keys, version 1",
      },
      step,
    );
    ctx.childrenChanged(parentRegistry);
    if (inherit) await syncInherited(ctx, parentRegistry, registry, step);
    // Gas for the first share from this folder, asked for now rather than when that share starts.
    topUpLater(ctx, payer);
    return freshFolder(ctx, registry, ensName, displayName, parent === "root" ? null : parentRegistry, inherit);
  });
}

export async function createRoom(ctx: ClientCore, displayName: string): Promise<Folder> {
  const keys = ctx.requireKeys();
  return ctx.receipts.run(`New room "${displayName}"`, async (step) => {
    // Read from the chain every time, and stop if that fails: rooms made on another device use up keys too.
    const n = await countRooms(ctx, (await ownRooms(ctx, true)).length);
    const key = roomKey(keys, n);
    const address = privateKeyToAccount(key).address;
    const { roomPowDifficulty } = await ctx.info();
    const nonce = await solveRoomPow(address, roomPowDifficulty);
    step({ kind: "check", label: "Proof of work for a new room", detail: `${roomPowDifficulty} bits`, ok: true });
    const room = await ctx.apiPatient<RoomResponse>("/room", { roomKey: address, nonce }, step);
    await countRooms(ctx, n + 1);
    const h = roomHolding(ctx, getAddress(room.registry), n, room.ensName);
    await ensureGas(ctx, h, { arkiv: true }, step);
    await writeVersion(
      ctx,
      h,
      { version: 1, info: { d: displayName, e: room.ensName, p: null }, roster: { managers: [], members: [] }, label: "Room keys, version 1" },
      step,
    );
    ctx.childrenChanged(requireDeployed("roomsRegistry"));
    return freshFolder(ctx, h.folder, room.ensName, displayName, null, false);
  });
}

/** Folders and rooms the user owns, with their subfolders, breadth first (at most 200). */
export async function ownedFolders(ctx: ClientCore): Promise<Folder[]> {
  const managed = [...(await listFolders(ctx, "root").catch(() => [])), ...(await listFolders(ctx, "rooms").catch(() => []))];
  for (let i = 0; i < managed.length && managed.length < 200; i++) {
    const kids = await listFolders(ctx, managed[i]!.registry).catch(() => [] as Folder[]);
    for (const k of kids) if (k.myAccess?.role === "owner" && !managed.some((m) => isAddressEqual(m.registry, k.registry))) managed.push(k);
  }
  return managed;
}
