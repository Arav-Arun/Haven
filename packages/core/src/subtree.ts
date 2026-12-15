// Add-on F2: share with an ENS subtree, privately ("everyone at acme.eth").
//
// Teams already manage people with subnames (priya.acme.eth, raj.acme.eth). A subtree rule lets onboarding and
// offboarding happen in ENS instead of in our app. Writing "room X → acme.eth" onchain would publish the link between
// the room and the team, so the rule lives ONLY in the room's sealed manager roster (records.ts), and the owner's app
// turns it into ordinary stealth shares, one per subname holder. The chain only ever sees random member addresses.
//
// Listing: LabelRegistered events on the parent's registry (the event carries the label, so no LabelStore lookup is
// needed), then each label's live status, expiry and owner (ens.ts nameController). Holders without a valid public key
// log (keydir.ts) are skipped and reported.

import type { Address, Hex } from "@haven/types";
import { isAddressEqual } from "viem";
import { normalize } from "viem/ens";

import { MAX_GUESTS, creationBlock, findRegistry, listChildren, nameController, type SepoliaReader } from "./ens";
import { sameKey } from "./keydir";
import type { RosterMember, SubtreeRuleData } from "./records";

/** ENSv2 roles allow at most 15 holders per role; one slot stays free for the owner's own changes. */
export const SUBTREE_CAP = MAX_GUESTS;

export interface SubtreeHolder {
  /** priya.acme.eth */
  name: string;
  /** Who controls the name now, or null when that couldn't be read. A name that is really gone isn't listed at all. */
  controller: Address | null;
  /** The holder's current key from their public log, or null with the reason. */
  key: Hex | null;
  why?: string;
}

/** A holder a share can be made for. */
export interface ReadyHolder extends SubtreeHolder {
  controller: Address;
  key: Hex;
}

export const isReady = (h: SubtreeHolder): h is ReadyHolder => h.controller !== null && h.key !== null;

type KeyOf = (name: string) => Promise<{ key: Hex | null; why?: string }>;

/**
 * Who holds `name` and their key, or null when the name is unregistered or expired. A failed read is reported as
 * one (no controller), never as a missing name: a sync removes people whose name is gone.
 */
export async function readHolder(client: SepoliaReader, name: string, keyOf: KeyOf): Promise<SubtreeHolder | null> {
  try {
    const controller = await nameController(client, name);
    return controller && { name, controller, ...(await keyOf(name)) };
  } catch {
    return { name, controller: null, key: null, why: "it couldn't be checked just now" };
  }
}

/** A registry's owner can register a label ENS doesn't allow. Nobody can be shared with under one. */
function isEnsName(name: string): boolean {
  try {
    normalize(name);
    return true;
  } catch {
    return false;
  }
}

const registryStart = new Map<string, bigint>();

/** Every live subname of `parent` and its holder's key. `keyOf` resolves a name's key through its public log. */
export async function listSubtreeHolders(
  client: SepoliaReader,
  parent: string,
  keyOf: KeyOf,
): Promise<SubtreeHolder[]> {
  const p = normalize(parent);
  const registry = await findRegistry(client, p);
  if (!registry) return [];
  const id = registry.toLowerCase();
  let from = registryStart.get(id);
  if (from === undefined) {
    from = await creationBlock(client, registry);
    registryStart.set(id, from);
  }
  const children = await listChildren(client, registry, { fromBlock: from });
  const out: SubtreeHolder[] = [];
  for (const child of children) {
    const name = `${child.label}.${p}`;
    if (!isEnsName(name)) continue;
    const holder = await readHolder(client, name, keyOf);
    if (holder) out.push(holder);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface SyncPlan {
  add: ReadyHolder[];
  /** Members to revoke: their name is gone, excluded, or changed hands. */
  remove: RosterMember[];
}

/**
 * What one sync of `rule` must do, given the roster's current members and the live holders.
 * - new holder with a valid key → add
 * - member whose name is gone, expired, excluded, or now controlled by someone else → remove
 *   (and the new controller, if they have a key, is added fresh)
 * - member whose public key changed since they were shared → remove, and share again to the new key
 * - name that couldn't be read → left as it is until a sync can read it
 */
export function planSync(rule: SubtreeRuleData, members: readonly RosterMember[], holders: readonly SubtreeHolder[]): SyncPlan {
  const excluded = new Set(rule.excluded.map((n) => n.toLowerCase()));
  const live = new Map<string, ReadyHolder>();
  const unread = new Set<string>();
  for (const h of holders) {
    const name = h.name.toLowerCase();
    if (excluded.has(name)) continue;
    if (isReady(h)) live.set(name, h);
    else if (!h.controller) unread.add(name);
  }
  const mine = members.filter((m) => m.rule === rule.parent);
  const remove: RosterMember[] = [];
  const kept = new Set<string>();
  for (const m of mine) {
    const name = (m.label ?? "").toLowerCase();
    if (unread.has(name)) continue;
    const h = live.get(name);
    // A new key in their public log (say, the old one leaked) means the old share must go: it was sealed to that key.
    const rekeyed = !!m.sharedKey && !!h && !sameKey(m.sharedKey, h.key);
    if (!h || !m.holder || !isAddressEqual(h.controller, m.holder) || rekeyed) remove.push(m);
    else kept.add(name);
  }
  const add = [...live.values()].filter((h) => !kept.has(h.name.toLowerCase()));
  return { add, remove };
}

/** True when the members a rule would leave in place plus `adding` exceed what one role can hold. */
export function overCap(members: readonly RosterMember[], removing: readonly RosterMember[], adding: number): boolean {
  const removed = new Set(removing.map((m) => m.address.toLowerCase()));
  const staying = members.filter((m) => (m.until === null || m.until > Math.floor(Date.now() / 1000)) && !removed.has(m.address.toLowerCase()));
  return staying.length + adding > SUBTREE_CAP;
}
