// Members: adding people (a fresh stealth address, a grant that ends, gas, welcome note, key copy, roster), listing
// them, and removing them (revoke onchain, then one key refresh for everyone left).

import { DriveError, type Address, type Hex, type Member, type ShareOptions } from "@haven/types";
import { getAddress, isAddressEqual, parseEventLogs } from "viem";
import { sepolia } from "viem/chains";

import { EXPLORERS, haven } from "../addresses";
import { keyCopyOp, rosterOp, sendGlm, weekBucket, welcomeOp, writeEntities, type CreateOp } from "../arkiv";
import { accessOf, driveOwner, grantRoleUntil, revokeAccess, roleOf, scanLogs } from "../ens";
import { chainHead, epochKeyFor, rosterKey } from "../epochs";
import { driveRegistryAbi } from "../generated";
import { sealKeyCopy, type KeyCopy } from "../keycopies";
import { type StepSink } from "../receipts";
import { sealRoster, type Roster, type RosterMember } from "../records";
import { createWelcome } from "../stealth";
import { scheduleOf } from "../validator";

import type { ClientCore } from "./core";
import { MEMBER_TGLM, MANAGER_ETH, LOW_TGLM, now, shareGas, lower, compressed, type FolderInfo, GROUP_RULE, INHERITED, type Holding, type FolderKeys } from "./shared";
import { latestRoster, readFolder, writeVersion } from "./folder-state";
import { ensureGas } from "./gas";
import { holding } from "./holdings";
import { ring } from "./live";

/** Arkiv allows about this many creates per transaction comfortably within half a block's gas. */
const OPS_PER_TX = 16;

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
  const head = chainHead(fsCopy.key);
  const ops: CreateOp[] = [];
  const added: RosterMember[] = [];
  if (people.length) await (gas ?? ensureGas(ctx, h, shareGas(opts.role, people.length), step));
  // A new manager's ETH is waited for at the end, together with the Arkiv writes, instead of before the next step.
  const managerGas: Promise<void>[] = [];
  for (const p of people) {
    const welcome = await createWelcome({ recipientSpendingPublicKey: p.key, folder: f });
    const S = welcome.stealthAddress;
    step({ kind: "check", label: `New private address for ${people.length > 1 ? p.name : "this member"}`, detail: S, ok: true });
    // The Sepolia grant and the member's Arkiv gas are on different chains, so they go at the same time.
    await Promise.all([
      grantRoleUntil(ctx.sepoliaWriter(h.key, step, h.address), f, S, opts.role, opts.until, step),
      opts.role !== "viewer"
        ? sendGlm(ctx.arkivWriter(h.key, step, h.address), S, MEMBER_TGLM, step, "Gas for the new member (tGLM, from this folder's key)")
        : Promise.resolve(),
    ]);
    if (opts.role === "manager") {
      const w = ctx.sepoliaWriter(h.key, step, h.address);
      const hash = await w.serialize!(() => w.wallet.sendTransaction({ account: w.wallet.account, chain: sepolia, to: S, value: MANAGER_ETH }));
      const landed = w.public.waitForTransactionReceipt({ hash }).then(() => {
        step({ kind: "sepolia-tx", label: "Gas for the new manager (Sepolia ETH)", hash, explorerUrl: `${EXPLORERS.sepolia}/tx/${hash}`, ok: true });
      });
      landed.catch(() => undefined); // awaited below; this only keeps an early failure from being reported as unhandled
      managerGas.push(landed);
    }
    added.push({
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
    });
    const copy: KeyCopy | null =
      opts.role === "manager"
        ? { kind: "secret", version: v, key: fsCopy.key }
        : (() => {
            const e = epochKeyFor(head, scheduleOf(rotation), opts.until);
            return e ? { kind: "epoch" as const, version: v, ...e } : null;
          })();
    ops.push(
      welcomeOp({
        folder: f,
        bucket: weekBucket(now()),
        ephemeralPub: compressed(welcome.note.ephemeralPublicKey),
        sealedMemberKey: welcome.note.sealedMemberKey,
        until: opts.until,
      }),
    );
    if (copy) ops.push(keyCopyOp({ folder: f, recipient: S, version: v, sealed: await sealKeyCopy(welcome.memberKey, f, copy), until: opts.until }));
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
  const fk = await readFolder(ctx, f, h);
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
  for (const a of addresses) {
    const access = await accessOf(ctx.sepolia(step, h.address), f, a);
    if (access.roles !== 0n) await revokeAccess(ctx.sepoliaWriter(h.key, step, h.address), f, a, step);
  }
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
  const head = chainHead(fsCopy.key);
  await ensureGas(ctx, h, { sepolia: true, arkiv: true }, step);
  const ops: CreateOp[] = [];
  for (const m of people) {
    await grantRoleUntil(ctx.sepoliaWriter(h.key, step, h.address), f, m.address, m.role, m.until, step);
    const copy: KeyCopy | null =
      m.role === "manager"
        ? { kind: "secret", version: v, key: fsCopy.key }
        : (() => {
            const e = epochKeyFor(head, scheduleOf(rotation), m.until);
            return e ? { kind: "epoch" as const, version: v, ...e } : null;
          })();
    if (copy) ops.push(keyCopyOp({ folder: f, recipient: m.address, version: v, sealed: await sealKeyCopy(m.memberKey, f, copy), until: m.until }));
  }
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
