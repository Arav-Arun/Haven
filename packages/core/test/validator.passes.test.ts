// Saved role-check passes (PassedChecks): reused without chain reads, and only kept once they can't change.
import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";

import { ROLE_DRIVE_SHARE, ROLE_DRIVE_WRITE } from "../src/ens";
import type { EntityInfo } from "../src/arkiv";
import { PASS_SETTLED_S, Validator, type AccessHistory, type Clock, type PassedChecks } from "../src/validator";

const REGISTRY = "0x00000000000000000000000000000000000000aa" as Address;
const now = Math.floor(Date.now() / 1000);

const record = (n: number, ageS: number, readonly = true): EntityInfo & { folder: Address; ageS: number } => ({
  key: `0x${n.toString(16).padStart(64, "0")}` as Hex,
  creator: "0x00000000000000000000000000000000000000c1" as Address,
  owner: "0x00000000000000000000000000000000000000c1" as Address,
  createdAtBlock: BigInt(n),
  expiresAtBlock: 10_000n,
  readonly,
  folder: REGISTRY,
  ageS,
});

function setup(records: ReturnType<typeof record>[]) {
  const calls = { history: 0, clock: 0 };
  const clock: Clock = {
    async timesOf(blocks) {
      calls.clock++;
      return new Map([...blocks].map((b) => [b, now - records.find((r) => r.createdAtBlock === b)!.ageS]));
    },
  };
  const history: AccessHistory = {
    async allowedMany(_registry, accounts) {
      calls.history++;
      return accounts.map(() => true);
    },
  };
  const saved = new Map<string, number>();
  const passed: PassedChecks = { get: (id) => saved.get(id), add: (id, at) => void saved.set(id, at) };
  return { calls, validator: () => new Validator(history, clock, passed), saved };
}

describe("Validator with saved passes", () => {
  it("keeps settled passes, then answers them with no chain reads, in the original order", async () => {
    const records = [record(1, 3600), record(2, 7200)];
    const { calls, validator, saved } = setup(records);
    const first = await validator().shareRecords(records);
    expect(first.valid.map((r) => r.key)).toEqual(records.map((r) => r.key));
    expect(saved.size).toBe(2);

    const before = { ...calls };
    const second = await validator().shareRecords([...records].reverse());
    expect(second.valid.map((r) => r.key)).toEqual([records[1]!.key, records[0]!.key]);
    expect(second.valid.map((r) => r.createdAt)).toEqual([now - 7200, now - 3600]);
    expect(calls).toEqual(before);
  });

  it("doesn't keep a pass for a record newer than PASS_SETTLED_S", async () => {
    const records = [record(1, 3600), record(2, PASS_SETTLED_S - 60)];
    const { validator, saved } = setup(records);
    await validator().shareRecords(records);
    expect(saved.size).toBe(1);
  });

  it("never serves a record that isn't read-only from a saved pass", async () => {
    const ok = record(1, 3600);
    const { validator, saved } = setup([ok]);
    await validator().shareRecords([ok]);
    expect(saved.size).toBe(1);
    const changed = { ...ok, readonly: false };
    const out = await validator().shareRecords([changed]);
    expect(out.valid).toEqual([]);
    expect(out.hidden.map((h) => h.reason)).toEqual(["not-readonly"]);
  });
});

describe("folder validation under load", () => {
  const clock: Clock = { async timesOf(blocks) { return new Map([...blocks].map((b) => [b, now])); } };
  const rotation = { ...record(1, 0), version: 1, t0: now, epochLength: 60, name: new Uint8Array() };
  const file = (i: number, block: bigint) => ({
    ...record(i, 0), createdAtBlock: block, fileId: String(i), version: 1, epoch: 0, swarmRef: "0x01" as Hex, meta: new Uint8Array(),
  });

  it("reduces 1,000 same-author files in a block to one WRITE question and skips manager checks", async () => {
    const queries: [bigint, number][] = [];
    const validator = new Validator({
      async allowedMany(_registry, accounts, role) {
        queries.push([role, accounts.length]);
        return accounts.map(() => true);
      },
    }, clock);
    const files = Array.from({ length: 1000 }, (_, i) => file(i + 2, 2n));
    const out = await validator.folder({ folder: REGISTRY, rotations: [rotation], refreshes: [], files, tombs: [] });
    expect(out.files).toHaveLength(1000);
    expect(queries).toEqual([[ROLE_DRIVE_SHARE, 1], [ROLE_DRIVE_WRITE, 1]]);
  });

  it("keeps a same-block refresh open, then closes it at a later rotation even for unordered inputs", async () => {
    const editor = "0x00000000000000000000000000000000000000bb" as Address;
    const validator = new Validator({
      async allowedMany(_registry, accounts, role) {
        return accounts.map((a) => role !== ROLE_DRIVE_SHARE || a !== editor);
      },
    }, clock);
    const later = { ...rotation, key: record(8, 0).key, version: 2, createdAtBlock: 8n };
    const out = await validator.folder({
      folder: REGISTRY, rotations: [later, rotation],
      refreshes: [{ ...record(3, 0), group: REGISTRY, createdAtBlock: 1n, reason: new Uint8Array() }],
      files: [{ ...file(4, 8n), creator: editor, version: 2 }, { ...file(5, 1n), creator: editor }, file(6, 2n)],
      tombs: [],
    });
    expect(out.refreshOpen).toBe(false);
    expect(out.files.map((f) => f.fileId)).toEqual(["6", "4"]);
    expect(out.hiddenFiles.map((h) => [h.record.fileId, h.reason])).toEqual([["5", "refresh-open"]]);
  });

  it("does not reuse saved permissions after a creator or block change", async () => {
    const original = record(1, 3600);
    const { validator, calls } = setup([original, record(2, 3600)]);
    await validator().shareRecords([original]);
    await validator().shareRecords([{ ...original, creator: REGISTRY }]);
    await validator().shareRecords([{ ...original, createdAtBlock: 2n }]);
    expect(calls.history).toBe(3);
  });

  it("rejects incomplete history responses before caching a pass", async () => {
    const validator = new Validator({ async allowedMany() { return []; } }, clock);
    await expect(validator.shareRecords([record(1, 0)])).rejects.toThrow("Incomplete role history");
  });
});
