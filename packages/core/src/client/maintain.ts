// Housekeeping, which the app runs in the background when it opens (and Settings can run by hand): subfolders follow
// their parents, team rules sync, members low on gas are topped up, open refresh requests get a new key version, and
// whatever must outlive Arkiv's ~182-day limit is renewed (renewal.ts).

import { type Hex, type Receipt } from "@haven/types";

import { sendGlm } from "../arkiv";
import { toDriveError } from "../errors";
import { type Roster, type RosterMember } from "../records";

import type { ClientCore } from "./core";
import { MEMBER_TGLM, LOW_TGLM, STORE, json, parse, now, type Holding, type FolderKeys } from "./shared";
import { latestRoster, readFolder, readFolderSummary } from "./folder-state";
import { ownedFolders } from "./folders";
import { ensureGas } from "./gas";
import { holding } from "./holdings";
import { syncInherited } from "./inherit";
import { refresh } from "./members";
import { folderRenewalsDue, renew, renewOwnKeyLog } from "./renewal";
import { syncFolder } from "./teams";

export async function maintain(ctx: ClientCore, background = false): Promise<Receipt[]> {
  if (background) {
    const account = ctx.requireKeys();
    const { storage } = ctx.cfg;
    const last = parse<{ owner: string; at: number }>(await storage.get(STORE.maintenance).catch(() => null));
    if (ctx.keys !== account || (last?.owner === account.driveAddress && now() - last.at < 6 * 3600)) return [];
    await storage.set(STORE.maintenance, json({ owner: account.driveAddress, at: now() })).catch(() => undefined);
    if (ctx.keys !== account) return [];
  }
  const done: Receipt[] = [];
  await renewOwnKeyLog(ctx).catch(() => undefined); // its own receipt says how it went
  // Subfolders too (their own team and group rules).
  const managed = await ownedFolders(ctx);
  for (const folder of managed) {
    if (folder.inherit && folder.parent) {
      try {
        await ctx.receipts.run(`Follow parent: ${folder.displayName}`, (step) => syncInherited(ctx, folder.parent!, folder.registry, step));
      } catch {
        // reported in the receipt
      }
    }
    // Add-on F2: subtree rules turn into shares and removals here (every time the app opens). This comes before the
    // folder is read for everything else: a removal writes a new key version, and a refresh planned from what was read
    // earlier would write that same version again, with different keys.
    try {
      const h = await holding(ctx, folder.registry);
      const current = await latestRoster(ctx, folder.registry, await readFolderSummary(ctx, folder.registry, h), h);
      if (current?.roster.subtrees?.length) await syncFolder(ctx, folder.registry, null);
    } catch (e) {
      done.push(ctx.receipts.start(`Team sync: ${folder.displayName}`).finish(toDriveError(e)));
    }
    // One folder that can't be read right now (a slow private route, say) must not stop the others' housekeeping.
    let state: { h: Holding; fk: FolderKeys; current: { roster: Roster; version: number } | null; low: RosterMember[]; renewals: Hex[] };
    try {
      const h = await holding(ctx, folder.registry);
      const fk = await readFolder(ctx, folder.registry, h);
      const current = await latestRoster(ctx, folder.registry, fk, h);
      const reader = ctx.arkiv(undefined, h.address);
      const low: RosterMember[] = [];
      for (const m of current ? [...current.roster.managers, ...current.roster.members] : []) {
        if (m.role === "viewer" || (m.until !== null && m.until <= now())) continue;
        if ((await reader.getBalance({ address: m.address })) < LOW_TGLM) low.push(m);
      }
      const renewals = current ? await folderRenewalsDue(ctx, h, fk, current.roster) : [];
      state = { h, fk, current, low, renewals };
    } catch (e) {
      done.push(ctx.receipts.start(`Housekeeping: ${folder.displayName}`).finish(toDriveError(e)));
      continue;
    }
    const { h, fk, current, low, renewals } = state;
    if (!current) continue;
    if (!fk.reading.refreshOpen && low.length === 0 && renewals.length === 0) continue;
    const run = ctx.receipts.start(`Housekeeping: ${folder.displayName}`);
    try {
      await ensureGas(ctx, h, { arkiv: true }, run.step);
      await renew(ctx, h, renewals, run.step);
      for (const m of low) await sendGlm(ctx.arkivWriter(h.key, run.step, h.address), m.address, MEMBER_TGLM, run.step, `Top up ${m.label ?? "a member"}`);
      if (fk.reading.refreshOpen) await refresh(ctx, h, fk, current.roster, run.step);
      done.push(run.finish());
    } catch (e) {
      done.push(run.finish(toDriveError(e)));
    }
  }
  return done;
}
