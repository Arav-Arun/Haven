// Room keys, housekeeping and long uploads: what must hold when the chain's index lags, or the folder's keys change
// partway through a job.

import type { Address, Hex } from "@haven/types";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ClientCore } from "../src/client/core";
import { upload } from "../src/client/files";
import { createRoom, listFolders } from "../src/client/folders";
import { maintain } from "../src/client/maintain";
import { json, parse, STORE } from "../src/client/shared";
import { chainHead, deriveEpochKey, EPOCH_SECONDS } from "../src/epochs";
import { deriveKeys, randomMaterial, roomKey } from "../src/keys";
import { MAX_FILE_BYTES } from "../src/padding";
import { openFileMeta } from "../src/records";
import { memoryStore } from "../src/transport";

const FOLDER: Address = "0x1111111111111111111111111111111111111111";

const m = vi.hoisted(() => ({
  readFolder: vi.fn(),
  readFolderSummary: vi.fn(),
  latestRoster: vi.fn(),
  syncFolder: vi.fn(),
  refresh: vi.fn(),
  uploadEncrypted: vi.fn(),
  writeEntities: vi.fn(),
  fileOp: vi.fn(),
}));
vi.mock("../src/client/folder-state", async (original) => ({
  ...(await original<object>()),
  readFolder: m.readFolder,
  readFolderSummary: m.readFolderSummary,
  latestRoster: m.latestRoster,
  toFolder: async (_: unknown, registry: Address) => ({ registry, ensName: "r-x.rooms.haven.eth", displayName: "Room", kind: "room", version: 1 }),
  writeVersion: async () => [],
}));
vi.mock("../src/client/teams", () => ({ syncFolder: m.syncFolder }));
vi.mock("../src/client/members", () => ({ refresh: m.refresh }));
vi.mock("../src/client/renewal", () => ({ folderRenewalsDue: async () => [], renew: async () => undefined, renewOwnKeyLog: async () => undefined }));
vi.mock("../src/client/gas", () => ({ ensureGas: async () => undefined, topUpLater: () => undefined }));
vi.mock("../src/client/live", () => ({ ring: async () => undefined }));
vi.mock("../src/ens", async (original) => ({ ...(await original<object>()), accessOf: async () => ({ roles: 0n, until: null, via: "owner" }) }));
vi.mock("../src/api", async (original) => ({ ...(await original<object>()), solveRoomPow: async () => 1 }));
vi.mock("../src/swarm", async (original) => ({ ...(await original<object>()), uploadEncrypted: m.uploadEncrypted }));
vi.mock("../src/arkiv", async (original) => ({ ...(await original<object>()), writeEntities: m.writeEntities, fileOp: m.fileOp }));

const keys = deriveKeys(randomMaterial());
const roomOwner = (n: number) => privateKeyToAccount(roomKey(keys, n)).address;
const registryOf = (n: number): Address => `0x${(n + 100).toString(16).padStart(40, "0")}`;

/** How many rooms the chain's log index shows right now. */
let indexed: number;
let children: ReturnType<typeof vi.fn>;
let apiPatient: ReturnType<typeof vi.fn>;
let ctx: ClientCore;

beforeEach(() => {
  for (const mock of Object.values(m)) mock.mockReset();
  indexed = 0;
  children = vi.fn(async () => Array.from({ length: indexed }, (_, n) => ({ registry: registryOf(n), owner: roomOwner(n), label: `r-${n}` })));
  apiPatient = vi.fn(async () => ({ registry: registryOf(0), ensName: "r-new.rooms.haven.eth" }));
  ctx = {
    keys,
    cfg: { storage: memoryStore() },
    holdings: new Map(),
    recent: new Map(),
    requireKeys: () => keys,
    children,
    childrenChanged: () => undefined,
    clearReadCaches: vi.fn(),
    info: async () => ({ roomPowDifficulty: 1 }),
    apiPatient,
    sepolia: () => ({}),
    swarm: () => ({}),
    arkiv: () => ({ getBalance: async () => 10n ** 18n }),
    arkivWriter: () => ({}),
    receipts: {
      run: async (_: string, body: (step: () => void) => Promise<unknown>) => body(() => undefined),
      start: (action: string) => ({ step: () => undefined, finish: (error?: unknown) => ({ action, error }) }),
    },
  } as unknown as ClientCore;
  m.readFolderSummary.mockResolvedValue({ reading: { latestVersion: 1 }, copies: new Map(), displayName: "Room", info: null });
});

describe("room keys", () => {
  const usedKey = () => (apiPatient.mock.calls.at(-1)![1] as { roomKey: Address }).roomKey;

  it("never counts down when the log index is behind, so a new room can't reuse a room's key", async () => {
    await ctx.cfg.storage.set(STORE.rooms, json(3));
    indexed = 2;
    expect(await listFolders(ctx, "rooms")).toHaveLength(2);
    expect(parse(await ctx.cfg.storage.get(STORE.rooms))).toBe(3);
    await createRoom(ctx, "Fourth");
    expect(usedKey()).toBe(roomOwner(3));
    expect(parse(await ctx.cfg.storage.get(STORE.rooms))).toBe(4);
  });

  it("counts rooms made on another device, and makes none when they can't be read", async () => {
    indexed = 2;
    await createRoom(ctx, "Third");
    expect(usedKey()).toBe(roomOwner(2));
    children.mockRejectedValue(new Error("RPC unavailable"));
    await expect(createRoom(ctx, "Fourth")).rejects.toThrow("RPC unavailable");
    expect(apiPatient).toHaveBeenCalledTimes(1);
  });
});

it("plans a key refresh from what team sync left, not from what was there before it", async () => {
  indexed = 1;
  let version = 1;
  const read = async () => ({ reading: { latestVersion: version, refreshOpen: true }, copies: new Map(), displayName: "Room", info: null });
  m.readFolder.mockImplementation(read);
  m.readFolderSummary.mockImplementation(read);
  m.latestRoster.mockImplementation(async () => ({ version, roster: { managers: [], members: [], subtrees: [{ parent: "acme.eth" }] } }));
  m.syncFolder.mockImplementation(async () => void version++); // someone left the team: a new key version
  await maintain(ctx);
  expect(m.syncFolder).toHaveBeenCalledTimes(1);
  expect(m.refresh).toHaveBeenCalledTimes(1);
  expect(m.refresh.mock.calls[0]![2]).toMatchObject({ reading: { latestVersion: 2 } });
});

describe("uploads that outlast the folder's keys", () => {
  const large = new Blob([new Uint8Array(MAX_FILE_BYTES + 1)]);
  const secret = (version: number) => new Uint8Array(32).fill(version);
  const ref: Hex = `0x${"ab".repeat(32)}`;
  /** A folder whose latest key version is `version`, `epochs` epochs into it. */
  const folderAt = (version: number, epochs: number, held = true) => ({
    reading: {
      latestVersion: version,
      refreshOpen: false,
      files: [],
      versions: new Map([[version, { t0: Math.floor(Date.now() / 1000) - epochs * EPOCH_SECONDS - 60, epochLength: EPOCH_SECONDS }]]),
    },
    copies: new Map(held ? [[version, { kind: "secret" as const, version, key: secret(version) }]] : []),
    displayName: "Plans",
    info: null,
  });

  beforeEach(() => {
    ctx.holdings.set(FOLDER, { folder: FOLDER, key: keys.driveKey, address: keys.driveAddress, seal: new Uint8Array(32), source: "own" });
    m.uploadEncrypted.mockResolvedValue(ref);
    m.writeEntities.mockResolvedValue({ keys: ["0x01"] });
    m.readFolder.mockResolvedValue(folderAt(1, 2));
  });

  it("seals the entry with the key version and epoch in use when the file has arrived", async () => {
    m.readFolderSummary.mockResolvedValue(folderAt(2, 5));
    const entry = await upload(ctx, FOLDER, large, "film.mov");
    expect(entry.epoch).toBe(5);
    const op = m.fileOp.mock.calls[0]![0];
    expect(op).toMatchObject({ version: 2, epoch: 5 });
    const key = deriveEpochKey(chainHead(secret(2)), 5);
    expect(await openFileMeta(key, { folder: FOLDER, fileId: op.fileId, version: 2, epoch: 5, swarmRef: ref }, op.meta)).toMatchObject({ name: "film.mov" });
  });

  it("writes no entry when access ended during the upload", async () => {
    m.readFolderSummary.mockResolvedValue(folderAt(2, 0, false));
    await expect(upload(ctx, FOLDER, large, "film.mov")).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect(m.writeEntities).not.toHaveBeenCalled();
  });
});
