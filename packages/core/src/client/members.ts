// Members: adding people (a fresh stealth address, a grant that ends, gas, welcome note, key copy, roster), listing
// them, and removing them (revoke onchain, then one key refresh for everyone left).

import { DriveError, type Address, type Hex, type Member, type ShareOptions } from "@haven/types";
import { getAddress, isAddressEqual, parseEventLogs } from "viem";
import { sepolia } from "viem/chains";

import { EXPLORERS, haven } from "../addresses";
import { rosterOp, sendGlm, weekBucket, welcomeOp, writeEntities, type CreateOp } from "../arkiv";
import { accessOf, changeAccess, driveOwner, roleOf, scanLogs } from "../ens";
import { chainHead, EpochKeyChain, rosterKey } from "../epochs";
import { driveRegistryAbi } from "../generated";
import { type StepSink } from "../receipts";
import { sealRoster, type Roster, type RosterMember } from "../records";
import { createWelcome } from "../stealth";
import { scheduleOf } from "../validator";

import type { ClientCore } from "./core";
import { MEMBER_TGLM, MANAGER_ETH, LOW_TGLM, now, shareGas, lower, compressed, type FolderInfo, GROUP_RULE, INHERITED, type Holding, type FolderKeys } from "./shared";
import { latestRoster, memberCopyOp, readFolderSummary, writeVersion } from "./folder-state";
import { ensureGas } from "./gas";
import { holding } from "./holdings";
import { ring } from "./live";

/** Arkiv allows about this many creates per transaction comfortably within half a block's gas. */
const OPS_PER_TX = 16;

function expiredCandidates(roster: Roster): Address[] {
  const at = now();
  return [...roster.managers, ...roster.members].filter((m) => m.until !== null && m.until <= at).map((m) => m.address);
}

/**
 * Adds people to a folder: per person a fresh stealth address, the onchain grant, gas for writers, then welcome notes,
 * key copies and the new roster on Arkiv (at most OPS_PER_TX creates per transaction; the roster goes last).
 * `rosterEdit` changes the roster that gets written (e.g. adds a subtree rule). `gas`: a gas check the caller already
 * started (with `shareGas`), so it ran while the folder was being read.
 */
export async function addMembers(
  ctx: ClientCore,
  f: Address,
  h: Holding,
  fk: FolderKeys,
  current: { roster: Roster; version: number },
  people: { name: string; key: Hex; rule?: string; holder?: Address }[],
  opts: ShareOptions,
  step: StepSink,
  rosterEdit?: (r: Roster) => Roster,
  gas?: Promise<void>,
): Promise<{ added: RosterMember[]; rosterEntity: Hex | null }> {
  if (fk.reading.refreshOpen) throw new DriveError("REFRESH_PENDING");
  if (opts.until !== null && opts.until <= now()) throw new DriveError("EXPIRED", "That end date has passed.");
  const v = current.version;
  const rotation = fk.reading.versions.get(v)!;
  const fsCopy = fk.copies.get(v)!;
  const chain = new EpochKeyChain(chainHead(fsCopy.key));
  const ops: CreateOp[] = [];
  const added: RosterMember[] = [];
  if (people.length) await (gas ?? ensureGas(ctx, h, shareGas(opts.role, people.length), step));
  for (const p of people) {
    const welcome = await createWelcome({ recipientSpendingPublicKey: p.key, folder: f });
    const S = welcome.stealthAddress;
    step({ kind: "check", label: `New private address for ${people.length > 1 ? p.name : "this member"}`, detail: S, ok: true });
    const member: RosterMember = {
      address: S,
      memberKey: welcome.memberKey,
      role: opts.role,
      until: opts.until,
      hiddenFromMembers: opts.hideFromMembers,
      label: p.name,
      via: p.rule?.startsWith(GROUP_RULE) ? "group" : "direct",
      ...(p.rule ? { rule: p.rule } : {}),
      ...(p.holder ? { holder: p.holder } : {}),
      ...(p.rule ? { sharedKey: p.key } : {}),
    };
    added.push(member);
    ops.push(
      welcomeOp({
        folder: f,
        bucket: weekBucket(now()),
        ephemeralPub: compressed(welcome.note.ephemeralPublicKey),
        sealedMemberKey: welcome.note.sealedMemberKey,
        until: opts.until,
      }),
    );
    const op = await memberCopyOp(f, v, fsCopy.key, chain, scheduleOf(rotation), member);
    if (op) ops.push(op);
  }
  // Finish constructing all encrypted copies before submitting a team change. A rejected batch
  // must not publish welcome notes or fund a team that never received access.
  const managerGas: Promise<void>[] = [];
  if (added.length) {
    const writer = ctx.sepoliaWriter(h.key, step, h.address);
    const grant = changeAccess(writer, f, { grant: added, expired: expiredCandidates(current.roster) }, step);
    const fund = async () => {
      if (opts.role === "viewer") return;
      for (const { address } of added) {
        await sendGlm(ctx.arkivWriter(h.key, step, h.address), address, MEMBER_TGLM, step, "Gas for the new member (tGLM, from this folder's key)");
      }
    };
    if (added.length === 1) await Promise.all([grant, fund()]);
    else {
      await grant;
      await fund();
    }
    if (opts.role === "manager") {
      for (const { address } of added) {
        const hash = await writer.serialize!(() => writer.wallet.sendTransaction({ account: writer.wallet.account, chain: sepolia, to: address, value: MANAGER_ETH }));
        const landed = writer.public.waitForTransactionReceipt({ hash }).then(({ status }) => {
          const ok = status === "success";
          step({ kind: "sepolia-tx", label: "Gas for the new manager (Sepolia ETH)", hash, explorerUrl: `${EXPLORERS.sepolia}/tx/${hash}`, ok });
          if (!ok) throw new DriveError("NETWORK", "Manager gas transfer reverted.");
        });
        landed.catch(() => undefined); // awaited alongside the Arkiv writes below
        managerGas.push(landed);
      }
    }
  }
  const managers = added.filter((m) => m.role === "manager");
  const members = added.filter((m) => m.role !== "manager");
  let roster: Roster = { ...current.roster, managers: [...current.roster.managers, ...managers], members: [...current.roster.members, ...members] };
  if (rosterEdit) roster = rosterEdit(roster);
  ops.push(rosterOp({ folder: f, version: v, ...(await sealRoster(rosterKey(fsCopy.key), f, v, roster)) }));
  let last: Hex[] = [];
  const write = async () => {
    for (let i = 0; i < ops.length; i += OPS_PER_TX) {
      const chunk = ops.slice(i, i + OPS_PER_TX);
      const final = i + OPS_PER_TX >= ops.length;
      last = (
        await writeEntities(
          ctx.arkivWriter(h.key, step, h.address),
          chunk,
          people.length === 0 ? "Roster" : final ? "Welcome notes, key copies and roster" : "Welcome notes and key copies",
          step,
        )
      ).keys;
    }
  };
  await Promise.all([write(), ...managerGas]);
  return { added, rosterEntity: last[last.length - 1] ?? null };
}

/** Rewrites the roster of the current version (no new keys): for rule changes that remove nobody. */
export async function writeRoster(ctx: ClientCore, h: Holding, fk: FolderKeys, current: { roster: Roster; version: number }, roster: Roster, step: StepSink) {
  const fsCopy = fk.copies.get(current.version)!;
  await ensureGas(ctx, h, { arkiv: true }, step);
  await writeEntities(
    ctx.arkivWriter(h.key, step, h.address),
    [rosterOp({ folder: h.folder, version: current.version, ...(await sealRoster(rosterKey(fsCopy.key), h.folder, current.version, roster)) })],
    "Roster",
    step,
  );
}

export async function folderOwner(ctx: ClientCore, folder: Address): Promise<Address> {
  const f = getAddress(folder);
  const h = await holding(ctx, f);
  return driveOwner(ctx.sepolia(undefined, h.address), f);
}

export async function listMembers(ctx: ClientCore, folder: Address): Promise<(Member & { rule?: string; inherited?: boolean })[]> {
  const f = getAddress(folder);
  const h = await holding(ctx, f);
  const fk = await readFolderSummary(ctx, f, h);
  const current = await latestRoster(ctx, f, fk, h);
  const reader = ctx.arkiv(undefined, h.address);
  if (current) {
    const people = [...current.roster.managers, ...current.roster.members];
    return Promise.all(
      people.map(async (m) => ({
        address: m.address,
        label: m.label ?? "private member",
        role: m.role,
        until: m.until,
        via: m.via,
        hiddenFromMembers: m.hiddenFromMembers,
        needsGas: m.role !== "viewer" && (m.until === null || m.until > now()) && (await reader.getBalance({ address: m.address })) < LOW_TGLM,
        // Team members show "Via acme.eth"; group and inherited members are managed in the group or the parent folder.
        ...(m.rule && m.rule !== INHERITED && !m.rule.startsWith(GROUP_RULE) ? { rule: m.rule } : {}),
        ...(m.rule === INHERITED ? { inherited: true } : {}),
      })),
    );
  }
  // Not a manager: everyone who holds a role now, from the registry's own events. Names stay private.
  const owner = await driveOwner(ctx.sepolia(undefined, h.address), f);
  return (await holders(ctx, f, h.address))
    .filter((x) => !isAddressEqual(x.address, owner))
    .map((x) => ({
      address: x.address,
      label: isAddressEqual(x.address, h.address) ? "you" : "private member",
      role: roleOf(x.roles) ?? "viewer",
      until: x.until,
      via: "direct" as const,
      hiddenFromMembers: true,
      needsGas: false,
    }));
}

/** Every account holding a drive role in `folder` now, from AccessGranted events and the live accessOf. */
export async function holders(ctx: ClientCore, folder: Address, isolationKey?: string, step?: StepSink) {
  const client = ctx.sepolia(step, isolationKey);
  const event = driveRegistryAbi.find((e) => e.type === "event" && e.name === "AccessGranted");
  if (!event || event.type !== "event") throw new Error("AccessGranted missing from the ABI");
  // Every account ever granted access, scanned only from where the last look got to (minus a reorg margin).
  const seen = ctx.grantedAccounts.get(lower(folder));
  const start = BigInt(haven.driveRegistryImplBlock ?? 0);
  const from = seen && seen.scannedTo - 12n > start ? seen.scannedTo - 12n : start;
  const latest = await client.getBlockNumber({ cacheTime: 0 });
  const logs = await scanLogs(client, { address: folder, event, fromBlock: from, toBlock: latest }, "listing members");
  const all = new Set([...(seen?.accounts ?? []), ...parseEventLogs({ abi: driveRegistryAbi, eventName: "AccessGranted", logs }).map((l) => getAddress(l.args.account))]);
  ctx.grantedAccounts.set(lower(folder), { scannedTo: latest, accounts: all });
  const accounts = [...all];
  // All at once: they go out as one multicall (one round trip) instead of one call per member.
  const access = await Promise.all(accounts.map((address) => accessOf(client, folder, address)));
  return accounts
    .map((address, i) => ({ address, roles: access[i]!.roles, until: access[i]!.until }))
    .filter((m) => m.roles !== 0n);
}

/** A new version for everyone left in the roster: what removal and an open refresh request both need. */
export async function refresh(ctx: ClientCore, h: Holding, fk: FolderKeys, roster: Roster, step: StepSink) {
  const info: FolderInfo = fk.info ?? { d: fk.displayName, e: h.ensName ?? "", p: null };
  const keys = await writeVersion(ctx, h, { version: fk.reading.latestVersion + 1, info, roster, label: `Refresh keys: version ${fk.reading.latestVersion + 1}` }, step);
  // Rung on the OLD topic: that's the one current members are listening to.
  if (keys[0]) await ring(ctx, h, fk, { type: "rotation", arkivKey: keys[0] }, step);
}

/** Revokes each address onchain, then ONE new key version for everyone left (with `rosterEdit` applied). */
export async function removeMembers(
  ctx: ClientCore,
  f: Address,
  h: Holding,
  fk: FolderKeys,
  current: { roster: Roster; version: number },
  addresses: Address[],
  step: StepSink,
  rosterEdit?: (r: Roster) => Roster,
) {
  await ensureGas(ctx, h, { sepolia: true, arkiv: true }, step);
  const writer = ctx.sepoliaWriter(h.key, step, h.address);
  const unique = [...new Set(addresses.map((a) => getAddress(a)))];
  const access = await Promise.all(unique.map((a) => accessOf(writer.public, f, a)));
  await changeAccess(writer, f, { revoke: unique.filter((_, i) => access[i]!.roles !== 0n) }, step);
  const gone = new Set(addresses.map(lower));
  const keep = (m: RosterMember) => !gone.has(lower(m.address));
  let roster: Roster = { ...current.roster, managers: current.roster.managers.filter(keep), members: current.roster.members.filter(keep) };
  if (rosterEdit) roster = rosterEdit(roster);
  await refresh(ctx, h, fk, roster, step);
}

/** Grants people who already have a member address and key (from the parent folder) access to `f`. */
export async function grantExisting(ctx: ClientCore, f: Address, h: Holding, fk: FolderKeys, current: { roster: Roster; version: number }, people: RosterMember[], step: StepSink) {
  const v = current.version;
  const rotation = fk.reading.versions.get(v)!;
  const fsCopy = fk.copies.get(v)!;
  const chain = new EpochKeyChain(chainHead(fsCopy.key));
  await ensureGas(ctx, h, { sepolia: true, arkiv: true }, step);
  const ops: CreateOp[] = [];
  for (const m of people) {
    const op = await memberCopyOp(f, v, fsCopy.key, chain, scheduleOf(rotation), m);
    if (op) ops.push(op);
  }
  await changeAccess(ctx.sepoliaWriter(h.key, step, h.address), f, { grant: people, expired: expiredCandidates(current.roster) }, step);
  const inherited = people.map((m) => ({ ...m, rule: INHERITED }));
  const roster: Roster = {
    ...current.roster,
    managers: [...current.roster.managers, ...inherited.filter((m) => m.role === "manager")],
    members: [...current.roster.members, ...inherited.filter((m) => m.role !== "manager")],
  };
  ops.push(rosterOp({ folder: f, version: v, ...(await sealRoster(rosterKey(fsCopy.key), f, v, roster)) }));
  for (let i = 0; i < ops.length; i += OPS_PER_TX) {
    await writeEntities(ctx.arkivWriter(h.key, step, h.address), ops.slice(i, i + OPS_PER_TX), "Key copies and roster (from the parent folder)", step);
  }
}
