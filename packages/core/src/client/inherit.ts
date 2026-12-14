// Subfolders that follow their parent's members.
//
// The contract has no parent link (DriveRegistry's `Via.Parent` is reserved for a later implementation), so the owner's
// app does it: an inheriting subfolder grants the SAME member addresses as its parent, with the same roles and end
// dates, and writes them key copies sealed with the member keys they already hold. Members find the subfolder because
// their address holds a role there. Removing someone from the parent removes them here too, with a key refresh, in the
// same action.

import { type Address } from "@haven/types";
import { isAddressEqual } from "viem";

import { type ChildName } from "../ens";
import { type StepSink } from "../receipts";
import { type RosterMember } from "../records";

import type { ClientCore } from "./core";
import { now, INHERITED } from "./shared";
import { managed, readFolderSummary } from "./folder-state";
import { ownHolding } from "./holdings";
import { grantExisting, removeMembers } from "./members";

/** Makes an inheriting subfolder's members match its parent's. Returns whether anything changed. */
export async function syncInherited(ctx: ClientCore, parent: Address, child: Address, step: StepSink): Promise<boolean> {
  const p = await managed(ctx, parent, step);
  let c = await managed(ctx, child, step);
  const same = (a: RosterMember, b: RosterMember) => isAddressEqual(a.address, b.address) && a.role === b.role && a.until === b.until;
  const want = [...p.current.roster.managers, ...p.current.roster.members].filter((m) => m.until === null || m.until > now());
  const have = [...c.current.roster.managers, ...c.current.roster.members].filter((m) => m.rule === INHERITED);
  const remove = have.filter((m) => !want.some((w) => same(w, m)));
  const add = want.filter((w) => !have.some((m) => same(w, m)));
  if (!remove.length && !add.length) return false;
  step({ kind: "check", label: "Subfolder follows its parent", detail: `${add.length} to add, ${remove.length} to remove`, ok: true });
  if (remove.length) {
    await removeMembers(ctx, child, c.h, c.fk, c.current, remove.map((m) => m.address), step);
    c = await managed(ctx, child, step);
  }
  if (add.length) await grantExisting(ctx, child, c.h, c.fk, c.current, add.map(({ rule: _r, holder: _h, ...m }) => m), step);
  return true;
}

/** After the members of `f` change: every inheriting subfolder the user owns follows, all the way down. */
export async function propagate(ctx: ClientCore, f: Address, step: StepSink, depth = 0): Promise<void> {
  if (depth > 8) return;
  const keys = ctx.requireKeys();
  let children: ChildName[];
  try {
    // The cached list (up to 30 s old) is enough: a subfolder made here clears it, and a full log scan on every
    // share or removal was a large part of the wait.
    children = await ctx.children(f);
  } catch {
    return;
  }
  for (const c of children) {
    if (!c.registry || !c.label.startsWith("f-") || !isAddressEqual(c.owner, keys.driveAddress)) continue;
    const h = ownHolding(ctx, c.registry);
    const fk = await readFolderSummary(ctx, c.registry, h).catch(() => null);
    if (fk?.info?.i !== 1) continue;
    await syncInherited(ctx, f, c.registry, step);
    await propagate(ctx, c.registry, step, depth + 1);
  }
}
