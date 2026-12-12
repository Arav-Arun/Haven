// Gas: making sure a key can pay before it sends, and topping keys up ahead of time.
//
// Only owner keys (K, K_room) get drips from the API. A stealth member is funded by whoever shared with them.

import { DriveError } from "@haven/types";

import { type DripResponse } from "../api";
import { type StepSink } from "../receipts";

import type { ClientCore } from "./core";
import { MEMBER_TGLM, MANAGER_ETH, MIN_ETH, MIN_TGLM, now, type Holding } from "./shared";

/**
 * Makes sure K or K_room can pay for the next transactions: asks the API for a drip (sent in batches) and waits
 * for it. Stealth members are never dripped; their sharer funded them.
 */
export async function ensureGas(ctx: ClientCore, h: Holding, need: { sepolia?: boolean; arkiv?: boolean; minEth?: bigint }, step: StepSink) {
  // `minEth`: when this key is about to send ETH on (a new manager's gas), it needs that much as well as its own fees.
  const wantEth = need.minEth ?? MIN_ETH;
  const enough = async () => {
    const [eth, glm] = await Promise.all([
      need.sepolia ? ctx.sepolia(undefined, h.address).getBalance({ address: h.address }) : Promise.resolve(wantEth),
      need.arkiv ? ctx.arkiv(undefined, h.address).getBalance({ address: h.address }) : Promise.resolve(MIN_TGLM),
    ]);
    return eth >= wantEth && glm >= MIN_TGLM;
  };
  if (await enough()) return;
  if (h.source === "share") {
    throw new DriveError("UNKNOWN", "Your access here has no gas yet. The folder's owner tops it up when their app opens.");
  }
  const drip = await ctx.api<DripResponse>("/drip", { address: h.address, registry: h.folder }, step);
  step({ kind: "check", label: "Gas requested from the Haven API", detail: `sent in a batch at ${new Date(drip.sendsAt * 1000).toLocaleTimeString()}`, ok: true });
  const deadline = Math.max(drip.sendsAt, now()) + 180;
  while (now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    if (await enough()) return;
  }
  throw new DriveError("RATE_LIMITED", "Gas from the Haven API didn't arrive in time. Try again in a minute.");
}

/**
 * After an action spends a key's gas: if what's left wouldn't cover sharing with a new manager, asks the API for more
 * now, without waiting, so the next share doesn't wait for it. Only the owner keys of drives and rooms get drips.
 */
export function topUpLater(ctx: ClientCore, h: Holding) {
  if (h.source === "share") return;
  void (async () => {
    const [eth, glm] = await Promise.all([
      ctx.sepolia(undefined, h.address).getBalance({ address: h.address }),
      ctx.arkiv(undefined, h.address).getBalance({ address: h.address }),
    ]);
    if (eth >= MIN_ETH + MANAGER_ETH && glm >= MIN_TGLM + MEMBER_TGLM) return;
    await ctx.api<DripResponse>("/drip", { address: h.address, registry: h.folder });
  })().catch(() => undefined);
}
