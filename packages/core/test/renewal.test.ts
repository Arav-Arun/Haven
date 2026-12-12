import type { Address, Hex } from "@haven/types";
import { describe, expect, it } from "vitest";

import type { EntityInfo, KeyCopyRecord, RosterRecord, ZkJoinRecord } from "../src/arkiv";
import { pickRenewals } from "../src/client/renewal";
import type { RosterMember } from "../src/records";

const DAY = 86_400 / 2; // Arkiv blocks per day
const head = 1_000_000n;
let n = 0;
const key = () => `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
const addr = (i: number) => `0x${i.toString(16).padStart(40, "0")}` as Address;
const entity = (daysLeft: number): EntityInfo => ({
  key: key(),
  creator: addr(1),
  owner: addr(1),
  createdAtBlock: 1n,
  expiresAtBlock: head + BigInt(Math.round(daysLeft * DAY)),
  readonly: true,
});
const member = (i: number, until: number | null): RosterMember =>
  ({ address: addr(i), memberKey: new Uint8Array(32), role: "viewer", until, hiddenFromMembers: true, via: "direct" }) as RosterMember;

describe("renewals", () => {
  const owner = addr(10);
  const lasting = member(11, null);
  const guest = member(12, 1_900_000_000);

  it("renews what a folder needs for good, and only when it's close to expiring", () => {
    const soonRotation = entity(5);
    const laterRotation = entity(90);
    const expired = entity(-1);
    const file = entity(20);
    const oldRoster = { ...entity(3), version: 2 } as RosterRecord;
    const newRoster = { ...entity(3), version: 2, createdAtBlock: 5n } as RosterRecord;
    const otherVersionRoster = { ...entity(3), version: 1 } as RosterRecord;
    const copy = (to: Address) => ({ ...entity(10), recipient: to }) as KeyCopyRecord;
    const [mine, theirs, guests, stranger] = [copy(owner), copy(lasting.address), copy(guest.address), copy(addr(99))];
    const join = (from: Address, readonly = true) => ({ ...entity(10), member: from, readonly }) as ZkJoinRecord;
    const [memberJoin, outsiderJoin, mutableJoin] = [join(lasting.address), join(addr(98)), join(owner, false)];

    const keys = pickRenewals({
      head,
      holder: owner,
      roster: { managers: [], members: [lasting, guest] },
      version: 2,
      rotations: [soonRotation, laterRotation, expired],
      files: [file],
      rosters: [oldRoster, newRoster, otherVersionRoster],
      copies: [mine, theirs, guests, stranger],
      joins: [memberJoin, outsiderJoin, mutableJoin],
    });

    expect(new Set(keys)).toEqual(new Set([soonRotation.key, file.key, newRoster.key, mine.key, theirs.key, memberJoin.key]));
    // a guest's copy ends with their access, on purpose; nothing expired can be renewed
    expect(keys).not.toContain(guests.key);
    expect(keys).not.toContain(expired.key);
  });
});
