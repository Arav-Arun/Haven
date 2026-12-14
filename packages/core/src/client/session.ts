// Session: signing in (keys derived from one signature), restoring a saved session, signing out, and claiming a
// free name under haven.eth.

import { DriveError, type Address, type Identity, type SignInSource } from "@haven/types";
import { getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { requireDeployed } from "../addresses";
import { signClaim, type ClaimResponse, type DripResponse } from "../api";
import { findRegistry, getHavenKey, isLabelAvailable } from "../ens";
import { toDriveError } from "../errors";
import { assertMatchesPublished, deriveKeys, exportSeed as encodeSeed, importSeed, keyMaterialFrom, signInMessage as buildSignInMessage, type IdentityKeys } from "../keys";
import { checkUserLabel, verifyClaim } from "../naming";

import type { ClientCore } from "./core";
import { STORE, now, json, parse } from "./shared";
import { ensureDevice, ensureOwnKeyLog } from "./keylog";

export function signInMessage(ctx: ClientCore, address: Address): string {
  return buildSignInMessage(ctx.cfg.appOrigin, address);
}

/** The name a wallet (or a passkey/"Try it" drive key) claimed, found from haven.eth's registrations. */
async function lookupAccount(ctx: ClientCore, owner: Address) {
  // Only this owner's names get their registry read, not every haven.eth name (the log scan itself is one pass).
  const theirs = await ctx.namesForOwner(owner).catch((error) => {
    if (toDriveError(error).code === "RATE_LIMITED") throw error;
    throw new DriveError("NETWORK", "Could not read Haven registrations on Sepolia.");
  });
  const mine = theirs.filter((c) => c.registry);
  const last = mine.sort((a, b) => Number(b.blockNumber - a.blockNumber))[0];
  const name = last ? `${last.label}.haven.eth` : null;
  const published = name ? await getHavenKey(ctx.sepolia(), name) : null;
  return { name, published };
}

export async function needsSecondSignature(ctx: ClientCore, address: Address): Promise<boolean> {
  return (await lookupAccount(ctx, getAddress(address))).published === null;
}

export function identity(ctx: ClientCore): Identity {
  const k = ctx.requireKeys();
  return { ensName: ctx.ensName, wallet: k.wallet, driveKey: k.driveAddress, spendingPublicKey: k.spendingPublicKey };
}

async function loadName(ctx: ClientCore, keys: IdentityKeys, account?: Awaited<ReturnType<typeof lookupAccount>>) {
  const { name, published } = account ?? await lookupAccount(ctx, keys.wallet ?? keys.driveAddress);
  if (name) {
    assertMatchesPublished(keys, published);
    await setDriveRoot(ctx, await findRegistry(ctx.sepolia(), name));
  }
  ctx.ensName = name;
  await ctx.cfg.storage.set(STORE.name, json(name));
}

/** Kept on this device too, so the app can open without looking it up first. */
async function setDriveRoot(ctx: ClientCore, root: Address | null) {
  ctx.driveRoot = root;
  await ctx.cfg.storage.set(STORE.root, json(root));
}

export async function signIn(ctx: ClientCore, source: SignInSource): Promise<Identity> {
  return ctx.receipts.run("Sign in", async (step) => {
    // Use the same registration and published key for both signature checks in this attempt.
    const account = source.kind === "wallet" ? await lookupAccount(ctx, getAddress(source.address)) : undefined;
    const material = await keyMaterialFrom(source, {
      appOrigin: ctx.cfg.appOrigin,
      firstDevice: async () => account?.published === null,
      getCode: (a) => ctx.sepolia(step).getCode({ address: a }),
    });
    const keys = deriveKeys(material);
    await loadName(ctx, keys, account);
    ctx.keys = keys;
    ctx.holdings.clear();
    await ctx.cfg.storage.set(STORE.seed, encodeSeed(material));
    step({ kind: "check", label: "Keys made on this device", detail: ctx.ensName ? `matched to ${ctx.ensName}` : "no name claimed yet", ok: true });
    if (ctx.ensName) {
      await ensureOwnKeyLog(ctx, step).catch(() => undefined);
      await ensureDevice(ctx, step).catch(() => undefined);
    }
    return identity(ctx);
  });
}

export async function restore(ctx: ClientCore): Promise<Identity | null> {
  const [seed, name, root] = await Promise.all([
    ctx.cfg.storage.get(STORE.seed),
    ctx.cfg.storage.get(STORE.name).catch(() => null),
    ctx.cfg.storage.get(STORE.root).catch(() => null),
    ctx.savedLoaded,
  ]);
  if (!seed) return null;
  const keys = deriveKeys(importSeed(seed));
  ctx.keys = keys;
  ctx.ensName = parse<string | null>(name);
  if (!ctx.ensName) {
    // No name on this device yet: it has to be looked up before the app knows who this is.
    await loadName(ctx, keys).catch(() => undefined);
    return identity(ctx);
  }
  ctx.driveRoot = parse<Address | null>(root);
  // Saved before this was kept on the device: looked up once, then stored.
  if (!ctx.driveRoot) await setDriveRoot(ctx, await findRegistry(ctx.sepolia(), ctx.ensName).catch(() => null));
  // The app opens with what this device knows; the checks that need the network run behind it.
  void checkSession(ctx, keys);
  return identity(ctx);
}

/**
 * After restore: refreshes the drive root, and checks this device against the public device list. A device the user
 * revoked from another device signs itself out here, and onSignedOut listeners hear it (a copy of the seed taken
 * elsewhere is not stopped by this; see the README). Also publishes this identity's key if its log doesn't have it.
 */
async function checkSession(ctx: ClientCore, keys: IdentityKeys): Promise<void> {
  const name = ctx.ensName;
  if (!name) return;
  void ensureOwnKeyLog(ctx).catch(() => undefined);
  const [root, device] = await Promise.all([
    findRegistry(ctx.sepolia(), name).catch(() => undefined),
    ensureDevice(ctx).catch(() => "unknown" as const),
  ]);
  if (ctx.keys !== keys) return; // signed out, or someone else signed in, meanwhile
  if (device === "revoked") {
    await signOut(ctx);
    for (const l of ctx.signedOutListeners) l();
    return;
  }
  if (root !== undefined) await setDriveRoot(ctx, root).catch(() => undefined);
}

export function onSignedOut(ctx: ClientCore, listener: () => void): () => void {
  ctx.signedOutListeners.add(listener);
  return () => void ctx.signedOutListeners.delete(listener);
}

export async function signOut(ctx: ClientCore): Promise<void> {
  // Memory first, so a save that's due can't write the old session back while storage is being cleared.
  if (ctx.saveTimer) clearTimeout(ctx.saveTimer);
  ctx.saveTimer = null;
  ctx.keys = null;
  ctx.ensName = null;
  ctx.driveRoot = null;
  ctx.holdings.clear();
  ctx.fileCache.clear();
  ctx.sepoliaReaders.clear();
  ctx.direct.clear();
  ctx.keyLogReads.clear();
  ctx.clearReadCaches();
  ctx.childCache.clear();
  ctx.grantedAccounts.clear();
  ctx.recent.clear();
  ctx.gsocKeys.clear();
  ctx.blockTimes.clear();
  ctx.passes.clear();
  await Promise.all(Object.values(STORE).map((key) => ctx.cfg.storage.delete(key)));
}

export async function exportSeed(ctx: ClientCore): Promise<Uint8Array> {
  return encodeSeed(ctx.requireKeys().material);
}

export async function isNameAvailable(ctx: ClientCore, label: string): Promise<boolean> {
  try {
    checkUserLabel(label);
  } catch {
    return false;
  }
  return isLabelAvailable(ctx.sepolia(), requireDeployed("appRegistry"), label);
}

export async function claimName(ctx: ClientCore, label: string): Promise<Identity> {
  const keys = ctx.requireKeys();
  return ctx.receipts.run(`Claim ${label}.haven.eth`, async (step) => {
    checkUserLabel(label);
    const k = privateKeyToAccount(keys.driveKey);
    const request = await signClaim(k, {
      label,
      mainWallet: keys.wallet,
      spendingPublicKey: keys.spendingPublicKey,
      time: now(),
    });
    const claimed = await ctx.apiPatient<ClaimResponse>("/claim", request, step);
    await verifyClaim(ctx.sepolia(step), {
      ensName: claimed.ensName,
      resolver: claimed.resolver,
      driveRoot: claimed.driveRoot,
      api: claimed.api,
      spendingPublicKey: keys.spendingPublicKey,
    });
    step({ kind: "check", label: "The API kept no role, and haven.key is your key", detail: claimed.ensName, ok: true });
    ctx.ensName = claimed.ensName;
    await setDriveRoot(ctx, claimed.driveRoot);
    await ctx.cfg.storage.set(STORE.name, json(claimed.ensName));
    // Add-on F1: seq 0 of the name's public key log, and this device. Relayed by the API, so no gas is needed.
    try {
      await ensureOwnKeyLog(ctx, step);
    } catch (e) {
      step({ kind: "check", label: "Public key log not written yet", detail: `${toDriveError(e).message}; retried when the app next opens`, ok: false });
    }
    // This device's entry isn't needed to share or be shared with, so it's written after the claim returns; it's
    // also retried whenever the app opens. (The key log above is: sharing with this name needs it.)
    void ctx.receipts.run("Register this device", (s) => ensureDevice(ctx, s)).catch(() => undefined);
    // Gas for K: an API that sends it inside the claim's own block skips this request; an older one batches it.
    void ctx.api<DripResponse>("/drip", { address: k.address, registry: claimed.driveRoot }, step).catch(() => undefined);
    return identity(ctx);
  });
}
