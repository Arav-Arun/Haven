// Sharing with one person or one of the user's groups, and removing one person. The heavy lifting is in members.ts.

import { DriveError, type Address, type Member, type ShareOptions } from "@haven/types";
import { getAddress, isAddress, isAddressEqual } from "viem";


import type { ClientCore } from "./core";
import { now, normName, shareGas, kindOf, GROUP_RULE, INHERITED, type Holding } from "./shared";
import { getFolder, latestRoster, readFolderSummary } from "./folder-state";
import { ensureGas, topUpLater } from "./gas";
import { holding } from "./holdings";
import { propagate } from "./inherit";
import { requireTrustedKey } from "./keylog";
import { ring } from "./live";
import { addMembers, removeMembers } from "./members";
import { shareWithRule, syncGroupFollowers } from "./teams";

export async function share(ctx: ClientCore, folder: Address, recipient: string, opts: ShareOptions): Promise<Member> {
  const f = getAddress(folder);
  if (opts.until !== null && opts.until <= now()) throw new DriveError("EXPIRED", "That end date has passed.");
  if (isAddress(recipient)) return shareWithGroup(ctx, f, getAddress(recipient), opts);
  const name = normName(recipient);
  const after: { h?: Holding; group?: boolean } = {};
  const member = await ctx.receipts.run(`Share with ${name}`, async (step) => {
    const h = await holding(ctx, f);
    after.h = h;
    // Gas is checked (and, if short, asked for) while the folder and the recipient's key are read, not after.
    const gas = ensureGas(ctx, h, shareGas(opts.role, 1), step);
    gas.catch(() => undefined); // awaited in addMembers; this only keeps an early failure from being reported as unhandled
    const fk = await readFolderSummary(ctx, f, h, step);
    const current = await latestRoster(ctx, f, fk, h);
    if (!current) throw new DriveError("NOT_AUTHORIZED", "Only managers can share this folder.");
    after.group = kindOf(fk.info?.e ?? h.ensName ?? "") === "group";
    const P = await requireTrustedKey(ctx, name, step, h.address);
    const { added, rosterEntity } = await addMembers(ctx, f, h, fk, current, [{ name, key: P }], opts, step, undefined, gas);
    await ctx.keyMemory.remember(name, P, now());
    if (rosterEntity) await ring(ctx, h, fk, { type: "member", arkivKey: rosterEntity }, step);
    await propagate(ctx, f, step);
    const m = added[0]!;
    return { address: m.address, label: name, role: opts.role, until: opts.until, via: "direct", hiddenFromMembers: opts.hideFromMembers, needsGas: false } satisfies Member;
  });
  if (after.h) topUpLater(ctx, after.h);
  // Someone joined a group: the folders shared with that group give them access now, not at the next manual sync.
  if (after.group) syncGroupFollowers(ctx, f);
  return member;
}

export async function removeMember(ctx: ClientCore, folder: Address, member: Address): Promise<void> {
  const f = getAddress(folder);
  const after: { group?: boolean } = {};
  await ctx.receipts.run("Remove a member", async (step) => {
    const h = await holding(ctx, f);
    const fk = await readFolderSummary(ctx, f, h, step);
    const current = await latestRoster(ctx, f, fk, h);
    if (!current) throw new DriveError("NOT_AUTHORIZED", "Only managers can remove people.");
    after.group = kindOf(fk.info?.e ?? h.ensName ?? "") === "group";
    const m = [...current.roster.managers, ...current.roster.members].find((x) => isAddressEqual(x.address, member));
    if (m?.rule === INHERITED) throw new DriveError("NOT_AUTHORIZED", "This person's access comes from the parent folder. Change it there.");
    if (m?.rule?.startsWith(GROUP_RULE)) throw new DriveError("NOT_AUTHORIZED", "This person's access comes from a group. Remove them from the group.");
    await removeMembers(ctx, f, h, fk, current, [getAddress(member)], step);
    await propagate(ctx, f, step);
  });
  // Someone left a group: the folders shared with that group take their access away now.
  if (after.group) syncGroupFollowers(ctx, f);
}

/** Shares a folder with one of the user's groups: a rule in the folder's sealed roster plus one stealth share each. */
async function shareWithGroup(ctx: ClientCore, f: Address, group: Address, opts: ShareOptions): Promise<Member> {
  const g = await getFolder(ctx, group);
  if (g.kind !== "group") throw new DriveError("NOT_FOUND", "That isn't one of your groups.");
  await shareWithRule(ctx, f, `${GROUP_RULE}${group}`, opts, `Share with the group "${g.displayName}"`);
  return { address: group, label: g.displayName, role: opts.role, until: opts.until, via: "group", hiddenFromMembers: opts.hideFromMembers, needsGas: false };
}
