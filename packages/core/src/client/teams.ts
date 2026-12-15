// Add-on F2, team rules: share with everyone under a name like acme.eth, or with one of the user's groups, and keep
// the folder's members in sync as that team changes.

import { DriveError, type Address, type Hex, type ShareOptions } from "@haven/types";
import { getAddress } from "viem";

import type { SubtreePreview, SubtreeRule } from "../extras";
import { ensAgreement } from "../keydir";
import { isReady, listSubtreeHolders, overCap, planSync, readHolder, type ReadyHolder, type SubtreeHolder } from "../subtree";
import { MAX_GUESTS } from "../ens";
import { toDriveError } from "../errors";
import { type StepSink } from "../receipts";
import { type Roster, type RosterMember, type SubtreeRuleData } from "../records";

import type { ClientCore } from "./core";
import { STORE, now, normName, lower, json, parse, GROUP_RULE } from "./shared";
import { getFolder, latestRoster, managed, readFolderSummary } from "./folder-state";
import { ownedFolders } from "./folders";
import { topUpLater } from "./gas";
import { holding } from "./holdings";
import { propagate } from "./inherit";
import { readKeyLog } from "./keylog";
import { addMembers, removeMembers, writeRoster } from "./members";

/** A name's usable key for a subtree share, or why it has none. Throws when its log can't be read. */
async function keyForName(ctx: ClientCore, name: string, isolationKey?: string): Promise<{ key: Hex | null; why?: string }> {
  const r = await readKeyLog(ctx, name, undefined, isolationKey);
  if (r.checked.problem) return { key: null, why: "its public key log is broken" };
  if (!r.current) return { key: null, why: "no Haven key yet" };
  if (ensAgreement(r.current, r.havenKey) === "mismatch") return { key: null, why: "its key doesn't match its haven.key record" };
  return { key: r.current };
}

function holdersOf(ctx: ClientCore, parent: string, isolationKey?: string, step?: StepSink): Promise<SubtreeHolder[]> {
  if (parent.startsWith(GROUP_RULE)) return groupHolders(ctx, getAddress(parent.slice(GROUP_RULE.length)), isolationKey);
  return listSubtreeHolders(ctx.sepolia(step, isolationKey), parent, (n) => keyForName(ctx, n, isolationKey));
}

/**
 * The people in one of the user's groups, as rule holders: every current member of the group's sealed roster, with
 * the key from their public log. Only the group's managers can read that roster, so only they can sync it.
 */
async function groupHolders(ctx: ClientCore, group: Address, isolationKey?: string): Promise<SubtreeHolder[]> {
  const { current } = await managed(ctx, group);
  const names = new Set<string>();
  for (const m of [...current.roster.managers, ...current.roster.members]) {
    if (m.label && (m.until === null || m.until > now())) names.add(m.label);
  }
  const out: SubtreeHolder[] = [];
  for (const name of names) {
    const holder = await readHolder(ctx.sepolia(undefined, isolationKey), name, (n) => keyForName(ctx, n, isolationKey));
    if (holder) out.push(holder);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function previewSubtree(ctx: ClientCore, parentEnsName: string): Promise<SubtreePreview> {
  const parent = normName(parentEnsName);
  const holders = await holdersOf(ctx, parent);
  return {
    parent,
    ready: holders.filter((x) => x.key).map((x) => x.name),
    noKey: holders.filter((x) => !x.key).map((x) => ({ name: x.name, why: x.why ?? "no Haven key yet" })),
  };
}

async function syncedAt(ctx: ClientCore, folder: Address): Promise<Record<string, number>> {
  const all = parse<Record<string, Record<string, number>>>(await ctx.cfg.storage.get(STORE.synced)) ?? {};
  return all[lower(folder)] ?? {};
}

async function markSynced(ctx: ClientCore, folder: Address, parents: string[]) {
  const all = parse<Record<string, Record<string, number>>>(await ctx.cfg.storage.get(STORE.synced)) ?? {};
  const mine = (all[lower(folder)] ??= {});
  for (const p of parents) mine[p] = now();
  await ctx.cfg.storage.set(STORE.synced, json(all));
}

function toRule(rule: SubtreeRuleData, roster: Roster, synced: Record<string, number>, label?: string): SubtreeRule {
  return {
    parent: rule.parent,
    ...(label ? { label } : {}),
    role: rule.role,
    until: rule.until,
    excluded: rule.excluded,
    memberCount: [...roster.managers, ...roster.members].filter((m) => m.rule === rule.parent).length,
    lastSyncedAt: Math.max(synced[rule.parent] ?? 0, rule.syncedAt),
  };
}

export async function shareWithSubtree(ctx: ClientCore, folder: Address, parentEnsName: string, opts: ShareOptions): Promise<SubtreeRule> {
  const parent = normName(parentEnsName);
  return shareWithRule(ctx, getAddress(folder), parent, opts, `Share with everyone at ${parent}`);
}

/** A rule (an ENS subtree, or "group:<registry>") plus a stealth share for each person it reaches now. */
export async function shareWithRule(ctx: ClientCore, f: Address, parent: string, opts: ShareOptions, action: string): Promise<SubtreeRule> {
  return ctx.receipts.run(action, async (step) => {
    const { h, fk, current } = await managed(ctx, f, step);
    if (current.roster.subtrees?.some((r) => r.parent === parent)) throw new DriveError("UNKNOWN", `This folder is already shared with ${parent}.`);
    const holders = await holdersOf(ctx, parent, h.address, step);
    const ready = holders.filter(isReady);
    const where = parent.startsWith(GROUP_RULE) ? "People in the group" : `Names under ${parent}`;
    step({ kind: "check", label: where, detail: `${ready.length} found with a Haven key, ${holders.length - ready.length} without`, ok: true });
    const rule: SubtreeRuleData = { parent, role: opts.role, until: opts.until, excluded: [], hideFromMembers: opts.hideFromMembers, syncedAt: now() };
    const everyone = [...current.roster.managers, ...current.roster.members];
    const plan = planSync(rule, everyone, holders);
    if (overCap(everyone, plan.remove, plan.add.length)) {
      throw new DriveError("RATE_LIMITED", `That would give more than 14 people access to one folder. Use several rooms, or split the team.`);
    }
    const { added } = await addMembers(
      ctx,
      f,
      h,
      fk,
      current,
      plan.add.map((x) => ({ name: x.name, key: x.key, rule: parent, holder: x.controller })),
      opts,
      step,
      (r) => ({ ...r, subtrees: [...(r.subtrees ?? []), rule] }),
    );
    for (const x of plan.add) await ctx.keyMemory.remember(x.name, x.key, now());
    topUpLater(ctx, h);
    await markSynced(ctx, f, [parent]);
    const what = parent.startsWith(GROUP_RULE) ? "the group" : parent;
    step({ kind: "check", label: "What the chain sees", detail: `${added.length} random addresses; nothing links them to ${what}`, ok: true });
    await propagate(ctx, f, step);
    return { parent, role: rule.role, until: rule.until, excluded: [], memberCount: added.length, lastSyncedAt: now() };
  });
}

export async function listSubtreeRules(ctx: ClientCore, folder: Address): Promise<SubtreeRule[]> {
  const f = getAddress(folder);
  const h = await holding(ctx, f);
  const fk = await readFolderSummary(ctx, f, h);
  const current = await latestRoster(ctx, f, fk, h);
  if (!current) return [];
  const synced = await syncedAt(ctx, f);
  return Promise.all(
    (current.roster.subtrees ?? []).map(async (r) => {
      const label = r.parent.startsWith(GROUP_RULE)
        ? await getFolder(ctx, getAddress(r.parent.slice(GROUP_RULE.length))).then((g) => `the group "${g.displayName}"`).catch(() => "a group")
        : undefined;
      return toRule(r, current.roster, synced, label);
    }),
  );
}

/**
 * One sync of every subtree rule on a folder: removals first (revoke, then one key refresh, so a removed holder can't
 * read anything written afterwards), then new holders as ordinary stealth shares. Names that couldn't be read are left
 * as they are, and their rule doesn't count as synced.
 */
export async function syncFolder(ctx: ClientCore, f: Address, step: StepSink | null): Promise<void> {
  const { h, fk, current } = await managed(ctx, f, step ?? undefined);
  const rules = current.roster.subtrees ?? [];
  if (!rules.length) return;
  const everyone = [...current.roster.managers, ...current.roster.members];
  const remove: RosterMember[] = [];
  const add: { rule: SubtreeRuleData; holders: ReadyHolder[] }[] = [];
  const synced: string[] = [];
  const unread: string[] = [];
  for (const rule of rules) {
    const holders = await holdersOf(ctx, rule.parent, h.address);
    const missed = holders.filter((x) => !x.controller).map((x) => x.name);
    if (missed.length) unread.push(...missed);
    else synced.push(rule.parent);
    const plan = planSync(rule, everyone, holders);
    remove.push(...plan.remove);
    if (plan.add.length) add.push({ rule, holders: plan.add });
  }
  let room = 0;
  {
    const removed = new Set(remove.map((m) => lower(m.address)));
    const staying = everyone.filter((m) => (m.until === null || m.until > now()) && !removed.has(lower(m.address))).length;
    room = Math.max(0, MAX_GUESTS - staying);
  }
  await markSynced(ctx, f, synced);
  if (unread.length) step?.({ kind: "check", label: "Couldn't check some names, so they were left as they are", detail: unread.join(", "), ok: false });
  if (!remove.length && !add.length) {
    if (!unread.length) step?.({ kind: "check", label: "Team sync", detail: "everyone is up to date", ok: true });
    return;
  }
  const run = step ? null : ctx.receipts.start("Team sync");
  const sink = step ?? run!.step;
  try {
    if (remove.length) {
      sink({ kind: "check", label: "Names gone, excluded or transferred", detail: `${remove.length} to remove`, ok: true });
      await removeMembers(ctx, f, h, fk, current, remove.map((m) => m.address), sink);
    }
    if (add.length) {
      let state = remove.length ? await managed(ctx, f, sink) : { h, fk, current };
      for (const { rule, holders } of add) {
        const fit = holders.slice(0, room);
        room -= fit.length;
        if (fit.length < holders.length) {
          sink({ kind: "check", label: `Over the 14-person limit for ${rule.parent}`, detail: `${holders.length - fit.length} not added`, ok: false });
        }
        if (!fit.length) continue;
        await addMembers(
          ctx,
          f,
          state.h,
          state.fk,
          state.current,
          fit.map((x) => ({ name: x.name, key: x.key, rule: rule.parent, holder: x.controller })),
          { role: rule.role, until: rule.until, hideFromMembers: rule.hideFromMembers },
          sink,
        );
        for (const x of fit) await ctx.keyMemory.remember(x.name, x.key, now());
        state = await managed(ctx, f, sink);
      }
    }
    await propagate(ctx, f, sink);
    run?.finish();
  } catch (e) {
    run?.finish(e);
    throw e;
  }
}

export async function syncSubtrees(ctx: ClientCore, folder: Address): Promise<void> {
  const f = getAddress(folder);
  await ctx.receipts.run("Team sync", (step) => syncFolder(ctx, f, step));
}

export async function excludeFromSubtree(ctx: ClientCore, folder: Address, parentEnsName: string, memberEnsName: string): Promise<void> {
  const f = getAddress(folder);
  const parent = normName(parentEnsName);
  const member = normName(memberEnsName);
  await ctx.receipts.run(`Exclude ${member}`, async (step) => {
    const { h, fk, current } = await managed(ctx, f, step);
    if (!current.roster.subtrees?.some((r) => r.parent === parent)) throw new DriveError("NOT_FOUND", `This folder isn't shared with ${parent}.`);
    const edit = (r: Roster): Roster => ({
      ...r,
      subtrees: (r.subtrees ?? []).map((x) => (x.parent === parent && !x.excluded.includes(member) ? { ...x, excluded: [...x.excluded, member] } : x)),
    });
    const gone = [...current.roster.managers, ...current.roster.members].filter((m) => m.rule === parent && m.label === member);
    if (gone.length) await removeMembers(ctx, f, h, fk, current, gone.map((m) => m.address), step, edit);
    else await writeRoster(ctx, h, fk, current, edit(current.roster), step);
    if (gone.length) await propagate(ctx, f, step);
  });
}

export async function removeSubtreeRule(ctx: ClientCore, folder: Address, parentEnsName: string): Promise<void> {
  const f = getAddress(folder);
  const parent = normName(parentEnsName);
  await ctx.receipts.run(`Stop sharing with ${parent}`, async (step) => {
    const { h, fk, current } = await managed(ctx, f, step);
    const edit = (r: Roster): Roster => ({ ...r, subtrees: (r.subtrees ?? []).filter((x) => x.parent !== parent) });
    const gone = [...current.roster.managers, ...current.roster.members].filter((m) => m.rule === parent);
    if (gone.length) await removeMembers(ctx, f, h, fk, current, gone.map((m) => m.address), step, edit);
    else await writeRoster(ctx, h, fk, current, edit(current.roster), step);
    if (gone.length) await propagate(ctx, f, step);
  });
}

/**
 * After a group's members change: every folder the user shared with that group syncs its rule, so whoever joined
 * gets access and whoever left loses it. Runs in the background; each sync that changes something has its own receipt.
 */
export function syncGroupFollowers(ctx: ClientCore, group: Address) {
  const rule = lower(`${GROUP_RULE}${group}`);
  void (async () => {
    for (const folder of await ownedFolders(ctx)) {
      try {
        const h = await holding(ctx, folder.registry);
        const current = await latestRoster(ctx, folder.registry, await readFolderSummary(ctx, folder.registry, h), h);
        if (!current?.roster.subtrees?.some((r) => lower(r.parent) === rule)) continue;
        await syncFolder(ctx, folder.registry, null);
      } catch (e) {
        ctx.receipts.start(`Team sync: ${folder.displayName}`).finish(toDriveError(e));
      }
    }
  })().catch(() => undefined);
}
