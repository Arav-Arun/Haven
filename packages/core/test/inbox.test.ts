// Which share "Shared with me" keeps for a folder when its owner shares it more than once.

import type { Address, Hex, Role } from "@haven/types";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, expect, it, vi } from "vitest";

import type { WelcomeRecord } from "../src/arkiv";
import type { ClientCore } from "../src/client/core";
import { storedShares, updateStoredShares } from "../src/client/holdings";
import { sharedWithMe } from "../src/client/inbox";
import { compressed } from "../src/client/shared";
import { roleBits } from "../src/ens";
import { deriveKeys, randomMaterial } from "../src/keys";
import { createWelcome } from "../src/stealth";
import { memoryStore } from "../src/transport";

const FOLDER: Address = "0x1111111111111111111111111111111111111111";
const SUBFOLDER: Address = "0x2222222222222222222222222222222222222222";

const { listWelcomes, accessOf } = vi.hoisted(() => ({ listWelcomes: vi.fn(), accessOf: vi.fn() }));
vi.mock("../src/arkiv", async (original) => ({ ...(await original<object>()), listWelcomes }));
vi.mock("../src/ens", async (original) => ({ ...(await original<object>()), accessOf }));
vi.mock("../src/client/folder-state", () => ({
  readFolderSummary: async () => ({ displayName: "Plans" }),
  toFolder: async (_: unknown, registry: Address) => ({ registry, ensName: "", displayName: "Plans", kind: "drive" }),
}));

const keys = deriveKeys(randomMaterial());
let notes: WelcomeRecord[];
let roles: Map<Address, Role>;
let ctx: ClientCore;

beforeEach(() => {
  notes = [];
  roles = new Map();
  listWelcomes.mockImplementation(async () => ({ records: notes, malformed: 0 }));
  accessOf.mockImplementation(async (_: unknown, __: unknown, address: Address) => {
    const role = roles.get(address);
    return { roles: role ? roleBits(role) : 0n, until: null };
  });
  ctx = {
    keys,
    cfg: { storage: memoryStore() },
    holdings: new Map(),
    requireKeys: () => keys,
    arkiv: () => ({}),
    sepolia: () => ({ readContract: async () => [] }),
    validator: () => ({ shareRecords: async (records: WelcomeRecord[]) => ({ valid: records.map((r) => ({ ...r, createdAt: Number(r.createdAtBlock) })) }) }),
  } as unknown as ClientCore;
});

/** The owner shares `folder` with this user: a new address with `role`, and a welcome note for it. */
async function share(role: Role, folder = FOLDER): Promise<Address> {
  const w = await createWelcome({ recipientSpendingPublicKey: keys.spendingPublicKey, folder });
  const n = BigInt(notes.length + 1);
  // Put first: Arkiv returns notes in no useful order.
  notes.unshift({ key: `0x${n}`, folder, createdAtBlock: n, ephemeralPub: compressed(w.note.ephemeralPublicKey), sealedMemberKey: w.note.sealedMemberKey } as unknown as WelcomeRecord);
  roles.set(w.stealthAddress, role);
  return w.stealthAddress;
}

async function held(folder = FOLDER): Promise<Address | undefined> {
  const s = (await storedShares(ctx)).find((x) => x.folder === folder);
  return s && privateKeyToAccount(s.sk).address;
}

it("moves to the new share after being removed and added back, and keeps the keys to older files", async () => {
  const first = await share("viewer");
  await sharedWithMe(ctx);
  expect(await held()).toBe(first);
  const copies = [{ kind: "epoch" as const, version: 1, index: 3, key: "0x01" as Hex }];
  await updateStoredShares(ctx, (list) => Object.assign(list[0]!, { copies }));

  roles.delete(first);
  const second = await share("viewer");
  const [listed] = await sharedWithMe(ctx);
  expect(await held()).toBe(second);
  expect(listed).toMatchObject({ role: "viewer", until: null });
  expect((await storedShares(ctx))[0]).toMatchObject({ copies, name: "Plans" });
  expect(ctx.holdings.get(FOLDER)?.address).toBe(second);
});

it("uses the share with the most access, whichever came last", async () => {
  const viewer = await share("viewer");
  await sharedWithMe(ctx);
  const editor = await share("editor");
  await sharedWithMe(ctx);
  expect(await held()).toBe(editor);

  await share("viewer"); // say, through a group
  await sharedWithMe(ctx);
  expect(await held()).toBe(editor);

  roles.delete(editor);
  await sharedWithMe(ctx);
  expect(await held()).not.toBe(editor);
  expect(await held()).not.toBe(viewer); // equal access: the newest
});

it("keeps the share it has while the chain can't be read", async () => {
  const first = await share("viewer");
  await sharedWithMe(ctx);
  await share("editor");
  accessOf.mockRejectedValueOnce(new Error("RPC unavailable"));
  await sharedWithMe(ctx);
  expect(await held()).toBe(first);
});

it("moves subfolders that borrowed the key along with their parent, but not the other way round", async () => {
  await share("viewer");
  await sharedWithMe(ctx);
  await updateStoredShares(ctx, (list) => list.push({ ...list[0]!, folder: SUBFOLDER }));
  const second = await share("editor");
  await sharedWithMe(ctx);
  expect([await held(), await held(SUBFOLDER)]).toEqual([second, second]);

  roles.set(second, "viewer");
  const own = await share("editor", SUBFOLDER);
  await sharedWithMe(ctx);
  expect([await held(), await held(SUBFOLDER)]).toEqual([second, own]);
});

it("looks through every note Arkiv still has on a new device, then only where new ones can be", async () => {
  const WEEK = 7 * 86_400;
  const weeksRead = () => (listWelcomes.mock.calls.at(-1)![1] as number[]).length;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    listWelcomes.mockRejectedValueOnce(new Error("Arkiv unavailable"));
    await expect(sharedWithMe(ctx)).rejects.toThrow("Arkiv unavailable");
    await sharedWithMe(ctx); // the failed look doesn't count as the full one
    expect(weeksRead()).toBe(27); // 182 days, and the week they started in
    await sharedWithMe(ctx);
    expect(weeksRead()).toBe(9);
    vi.setSystemTime(Date.now() + 12 * WEEK * 1000); // away for longer than the recent weeks
    await sharedWithMe(ctx);
    expect(weeksRead()).toBe(13);
  } finally {
    vi.useRealTimers();
  }
});
