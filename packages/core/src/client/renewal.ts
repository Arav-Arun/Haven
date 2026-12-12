// Renewals: Arkiv keeps an entity for at most about 182 days, so whatever a folder or a name needs for good is pushed
// back to that limit once it gets within 30 days of expiring. Everything renewed here was created with
// permissionless extension, so a manager can keep an editor's file entry alive without being able to change it.
//
// What is never renewed: anything with an end date of its own (a guest's key copy and welcome note, share links,
// refresh requests). Those leave Arkiv's query surface on purpose when the access they belong to ends.

import { type Address, type Hex } from "@haven/types";

import {
  listFolderKeyCopies,
  listRosters,
  listZkJoins,
  renewEntities,
  type EntityInfo,
  type KeyCopyRecord,
  type RosterRecord,
  type ZkJoinRecord,
} from "../arkiv";
import { type StepSink } from "../receipts";
import { type Roster } from "../records";

import type { ClientCore } from "./core";
import { lower, MIN_TGLM, type FolderKeys, type Holding } from "./shared";
import { readKeyLog } from "./keylog";

/** Renew once an entity has less than this left: 30 days of Arkiv blocks (one every 2 s). */
const RENEW_WITHIN_BLOCKS = BigInt((30 * 86_400) / 2);

const due = (entities: EntityInfo[], head: bigint): Hex[] => [
  ...new Set(entities.filter((e) => e.expiresAtBlock > head && e.expiresAtBlock - head < RENEW_WITHIN_BLOCKS).map((e) => e.key)),
];

/**
 * A folder's entities that are close to expiring and must outlive that: every key version's rotation, every live file
 * (anonymous ones too), the current roster, the writer group's joins, and the key copies of people with no end date.
 */
export async function folderRenewalsDue(ctx: ClientCore, h: Holding, fk: FolderKeys, roster: Roster): Promise<Hex[]> {
  const reader = ctx.arkiv(undefined, h.address);
  const [head, copies, rosters, joins] = await Promise.all([
    reader.getBlockNumber(),
    listFolderKeyCopies(reader, h.folder),
    listRosters(reader, h.folder),
    listZkJoins(reader, h.folder),
  ]);
  const validator = ctx.validator(undefined, h.address);
  const [validCopies, validRosters] = await Promise.all([validator.shareRecords(copies.records), validator.shareRecords(rosters.records)]);
  return pickRenewals({
    head,
    holder: h.address,
    roster,
    version: fk.reading.latestVersion,
    rotations: [...fk.reading.versions.values()],
    files: fk.reading.files,
    rosters: validRosters.valid,
    copies: validCopies.valid,
    joins: joins.records,
  });
}

/**
 * Which entities to renew, from what is already validated. Pure, so the rules are easy to test: the current
 * version's newest roster, key copies only for people without an end date, and joins only from current members.
 */
export function pickRenewals(x: {
  head: bigint;
  holder: Address;
  roster: Roster;
  version: number;
  rotations: EntityInfo[];
  files: EntityInfo[];
  rosters: RosterRecord[];
  copies: KeyCopyRecord[];
  joins: ZkJoinRecord[];
}): Hex[] {
  const currentRoster = x.rosters.filter((r) => r.version === x.version).sort((a, b) => Number(b.createdAtBlock - a.createdAtBlock))[0];
  const people = [...x.roster.managers, ...x.roster.members];
  const lasting = new Set([x.holder, ...people.filter((m) => m.until === null).map((m) => m.address)].map(lower));
  const members = new Set([x.holder, ...people.map((m) => m.address)].map(lower));
  return due(
    [
      ...x.rotations,
      ...x.files,
      ...(currentRoster ? [currentRoster] : []),
      ...x.copies.filter((c) => lasting.has(lower(c.recipient))),
      ...x.joins.filter((j) => j.readonly && members.has(lower(j.member))),
    ],
    x.head,
  );
}

/** Pushes `keys` to the longest lifetime Arkiv allows, paid by the holder's key. */
export async function renew(ctx: ClientCore, h: Holding, keys: Hex[], step: StepSink): Promise<void> {
  if (keys.length) await renewEntities(ctx.arkivWriter(h.key, step, h.address), keys, step);
}

/**
 * The signed-in name's public key log. If its first entry expired, nobody could check this name's key again, so
 * nobody could share with it: the whole chain is renewed well before that. Best effort: with no gas it waits for
 * the next housekeeping run, which asks for a drip.
 */
export async function renewOwnKeyLog(ctx: ClientCore): Promise<void> {
  const keys = ctx.requireKeys();
  if (!ctx.ensName) return;
  const log = await readKeyLog(ctx, ctx.ensName);
  if (log.checked.problem) return;
  const reader = ctx.arkiv();
  const keysDue = due(log.checked.chain, await reader.getBlockNumber());
  if (!keysDue.length) return;
  if ((await reader.getBalance({ address: keys.driveAddress })) < MIN_TGLM) return;
  await ctx.receipts.run("Renew your public key log", (step) => renewEntities(ctx.arkivWriter(keys.driveKey, step), keysDue, step).then(() => undefined));
}
