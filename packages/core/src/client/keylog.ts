// Add-on F1, the public key directory (keydir.ts): each name's signed, hash-chained key log on Arkiv, the device
// list, and the checks run before sharing with a name.

import { DriveError, type Hex } from "@haven/types";
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex, hexToBytes, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { EXPLORERS } from "../addresses";
import { listDeviceEntries, listKeyLog } from "../arkiv";
import { randomBytes, toPrivateKey } from "../crypto";
import type { DeviceInfo, KeyInfo, SignTypedData } from "../extras";
import { checkDevices, checkKeyLog, compressKey, currentKey, deviceIdOf, deviceTypedData, ensAgreement, fingerprint, fingerprintText, keyLogTypedData, keyProblem, nextEntry, openDeviceLabel, sameKey, sealDeviceLabel, type KeyLogRelayRequest, type KeyLogRelayResponse } from "../keydir";
import { getHavenKey, isHavenUserName, nameController } from "../ens";
import { type StepSink } from "../receipts";

import type { ClientCore } from "./core";
import { STORE, now, normName, deviceLabel, type KeyLogRead } from "./shared";

/** A device entry is renewed when it has less than this left (it lasts 90 days). */
const DEVICE_RENEW_SECONDS = 30 * 86_400;

/** How long a name's key log, once read, is reused for showing it (never for sharing or writing to it). */
const KEY_LOG_CACHE_S = 30;

export async function lookupRecipient(ctx: ClientCore, input: string): Promise<{ ensName: string; canReceive: boolean }> {
  const name = normName(input);
  // Only shown while typing a name; share() reads the log again, fresh, before using the key.
  const r = await readKeyLog(ctx, name, undefined, undefined, KEY_LOG_CACHE_S).catch(() => null);
  const canReceive = !!r && !r.checked.problem && !!r.current && ensAgreement(r.current, r.havenKey) !== "mismatch";
  return { ensName: name, canReceive };
}

/**
 * A name's key log, checked. A read already in flight for the same name is shared. `maxAgeS` lets a finished read be
 * reused for that long: only for showing a log (the profile page asks for the same one several times). Sharing and
 * writing to a log pass nothing, so they always see it as it is now.
 */
export function readKeyLog(ctx: ClientCore, name: string, step?: StepSink, isolationKey?: string, maxAgeS = 0): Promise<KeyLogRead> {
  const id = `${name}:${isolationKey ?? ""}`;
  const hit = ctx.keyLogReads.get(id);
  if (hit && (!hit.done || now() - hit.at < maxAgeS)) return hit.read;
  const read = readKeyLogFresh(ctx, name, step, isolationKey);
  const entry = { at: now(), read, done: false };
  ctx.keyLogReads.set(id, entry);
  read.then(
    () => (entry.done = true),
    () => {
      if (ctx.keyLogReads.get(id) === entry) ctx.keyLogReads.delete(id);
    },
  );
  return read;
}

/**
 * A name's key log, checked: controller now, valid chain, ignored (forged) entries, and the haven.key record. Throws
 * when the controller or the record can't be read. Without the controller every entry looks forged, and the name would
 * seem to have no key; without the record, a key that disagrees with it would pass as a name that has none.
 */
async function readKeyLogFresh(ctx: ClientCore, name: string, step?: StepSink, isolationKey?: string): Promise<KeyLogRead> {
  const sep = ctx.sepolia(step, isolationKey);
  const [controller, page, havenKey] = await Promise.all([
    nameController(sep, name),
    listKeyLog(ctx.arkiv(step, isolationKey), name),
    getHavenKey(sep, name),
  ]);
  const checked = await checkKeyLog(page.records, controller);
  return { name, controller, checked, havenKey, current: currentKey(checked.chain) };
}

export async function lookupKey(ctx: ClientCore, name: string): Promise<KeyInfo> {
  const r = await readKeyLog(ctx, normName(name), undefined, undefined, KEY_LOG_CACHE_S);
  const times = await ctx.clock.timesOf(r.checked.chain.map((e) => e.createdAtBlock));
  const ensRecord = ensAgreement(r.current, r.havenKey);
  return {
    ensName: r.name,
    current: r.current,
    fingerprint: r.current ? fingerprint(r.current) : [],
    history: r.checked.chain.map((e) => ({
      seq: e.seq,
      kind: e.kind as KeyInfo["history"][number]["kind"],
      spendingPublicKey: compressKey(e.spendingPublicKey),
      at: times.get(e.createdAtBlock) ?? 0,
      arkivKey: e.key,
    })),
    matchesEns: r.current !== null && ensRecord !== "mismatch",
    changedSinceLastShare: await ctx.keyMemory.changed(r.name, r.current),
    ensRecord,
    ignored: r.checked.ignored.map((e) => ({ arkivKey: e.key, creator: e.creator, seq: e.seq })),
    problem: r.checked.problem,
    controller: r.controller,
  };
}

export async function confirmKeyChange(ctx: ClientCore, name: string): Promise<void> {
  const r = await readKeyLog(ctx, normName(name));
  if (r.checked.problem) throw keyProblem(r.name, "broken", r.checked.problem);
  if (!r.current) throw keyProblem(r.name, "missing");
  if (ensAgreement(r.current, r.havenKey) === "mismatch") throw keyProblem(r.name, "mismatch");
  await ctx.keyMemory.remember(r.name, r.current, now());
}

/** Rules 1–3 before any share: a valid chain, agreement with haven.key, and no unconfirmed change. */
export async function requireTrustedKey(ctx: ClientCore, name: string, step?: StepSink, isolationKey?: string): Promise<Hex> {
  const r = await readKeyLog(ctx, name, step, isolationKey);
  if (r.checked.problem) throw keyProblem(r.name, "broken", r.checked.problem);
  if (!r.current) throw keyProblem(r.name, "missing");
  if (ensAgreement(r.current, r.havenKey) === "mismatch") throw keyProblem(r.name, "mismatch");
  if (await ctx.keyMemory.changed(r.name, r.current)) {
    const last = r.checked.chain[r.checked.chain.length - 1];
    const at = last ? await ctx.clock.timeOf(last.createdAtBlock).catch(() => 0) : 0;
    throw keyProblem(r.name, "changed", at ? new Date(at * 1000).toLocaleDateString() : undefined);
  }
  step?.({ kind: "check", label: "Recipient's key matches its public log", detail: fingerprintText(r.current), ok: true });
  return r.current;
}

async function relayKeyLog(ctx: ClientCore, request: KeyLogRelayRequest, label: string, step?: StepSink): Promise<KeyLogRelayResponse> {
  const out = await ctx.api<KeyLogRelayResponse>("/keylog", request, step);
  ctx.keyLogReads.clear(); // the log just changed: reads from before (finished or not) are out of date
  step?.({ kind: "arkiv-tx", label, hash: out.txHash, explorerUrl: `${EXPLORERS.arkiv}/tx/${out.txHash}`, ok: true });
  return out;
}

/** Publishes (or rotates to) this identity's key on its own name's log, if the log doesn't already say so. */
export async function ensureOwnKeyLog(ctx: ClientCore, step?: StepSink): Promise<void> {
  const keys = ctx.requireKeys();
  if (!ctx.ensName) return;
  const r = await readKeyLog(ctx, ctx.ensName, step);
  if (r.checked.problem) {
    step?.({ kind: "check", label: "Your public key log is broken", detail: r.checked.problem, ok: false });
    return;
  }
  if (r.current && sameKey(r.current, keys.spendingPublicKey)) return;
  const entry = nextEntry(r.checked.chain, {
    ensName: ctx.ensName,
    kind: r.current ? "rotate" : "publish",
    spendingPublicKey: keys.spendingPublicKey,
  });
  const sig = await privateKeyToAccount(keys.driveKey).signTypedData(keyLogTypedData(entry));
  await relayKeyLog(ctx, { type: "entry", entry, sig }, `Public key log: seq ${entry.seq} (${entry.kind})`, step);
}

/** A random key per sign-in on this device, kept in local storage (deleted on sign out). */
async function deviceKey(ctx: ClientCore): Promise<Hex> {
  const stored = await ctx.cfg.storage.get(STORE.device);
  if (stored && stored.length === 32) return toHex(stored);
  const key = toPrivateKey(randomBytes(32));
  await ctx.cfg.storage.set(STORE.device, hexToBytes(key));
  return key;
}

async function devicePublic(ctx: ClientCore): Promise<{ pub: Hex; id: string }> {
  const pub = compressKey(bytesToHex(secp256k1.getPublicKey(hexToBytes(await deviceKey(ctx)), true)));
  return { pub, id: deviceIdOf(pub) };
}

/** This device's entry in haven.device: written when missing or close to expiring. "revoked" when the log says so. */
export async function ensureDevice(ctx: ClientCore, step?: StepSink): Promise<"ok" | "revoked"> {
  const keys = ctx.requireKeys();
  if (!ctx.ensName) return "ok";
  const { pub, id } = await devicePublic(ctx);
  const reader = ctx.arkiv(step);
  const [r, entries, head] = await Promise.all([
    readKeyLog(ctx, ctx.ensName, step),
    listDeviceEntries(reader, ctx.ensName),
    reader.getBlockNumber(),
  ]);
  const checks = await checkDevices(entries.records, r.controller, r.checked.chain, head);
  const mine = checks.find((c) => c.record.deviceId === id);
  if (mine?.why === "revoked") return "revoked";
  if (mine?.trusted && Number(mine.record.expiresAtBlock - head) * 2 > DEVICE_RENEW_SECONDS) return "ok";
  const label = bytesToHex(await sealDeviceLabel(keys.driveKey, id, deviceLabel()));
  const device = { ensName: ctx.ensName, deviceId: id, devicePublicKey: pub, label };
  const sig = await privateKeyToAccount(keys.driveKey).signTypedData(deviceTypedData(device));
  await relayKeyLog(ctx, { type: "device", device, sig }, "This device, in your public device list", step);
  return "ok";
}

export async function listDevices(ctx: ClientCore): Promise<DeviceInfo[]> {
  const keys = ctx.requireKeys();
  if (!ctx.ensName) return [];
  const { id: mine } = await devicePublic(ctx);
  const reader = ctx.arkiv();
  const [r, entries, head] = await Promise.all([
    readKeyLog(ctx, ctx.ensName, undefined, undefined, KEY_LOG_CACHE_S),
    listDeviceEntries(reader, ctx.ensName),
    reader.getBlockNumber(),
  ]);
  const checks = await checkDevices(entries.records, r.controller, r.checked.chain, head);
  const t = now();
  return Promise.all(
    checks.map(async (c) => ({
      deviceId: c.record.deviceId,
      label: await openDeviceLabel(keys.driveKey, c.record.deviceId, c.record.label),
      lastSeen: await ctx.clock.timeOf(c.record.createdAtBlock),
      expiresAt: t + Number(c.record.expiresAtBlock - head) * 2,
      thisDevice: c.record.deviceId === mine,
      trusted: c.trusted,
    })),
  ).then((list) => list.sort((a, b) => b.lastSeen - a.lastSeen));
}

export async function revokeDevice(ctx: ClientCore, deviceId: string): Promise<void> {
  const keys = ctx.requireKeys();
  if (!ctx.ensName) throw new DriveError("NOT_SIGNED_IN", "Claim a name first.");
  const name = ctx.ensName;
  await ctx.receipts.run("Revoke a device", async (step) => {
    const reader = ctx.arkiv(step);
    const [r, entries, head] = await Promise.all([readKeyLog(ctx, name, step), listDeviceEntries(reader, name), reader.getBlockNumber()]);
    if (r.checked.problem || !r.current) throw keyProblem(name, r.checked.problem ? "broken" : "missing", r.checked.problem ?? undefined);
    const target = (await checkDevices(entries.records, r.controller, r.checked.chain, head)).find((c) => c.record.deviceId === deviceId);
    if (!target) throw new DriveError("NOT_FOUND", "That device isn't in your list.");
    if (target.why === "revoked") return;
    const entry = nextEntry(r.checked.chain, {
      ensName: name,
      kind: "revoke-device",
      spendingPublicKey: r.current,
      devicePublicKey: target.record.devicePublicKey,
    });
    const sig = await privateKeyToAccount(keys.driveKey).signTypedData(keyLogTypedData(entry));
    await relayKeyLog(ctx, { type: "entry", entry, sig }, `Public key log: seq ${entry.seq} (revoke device)`, step);
  });
}

export async function linkName(ctx: ClientCore, name: string, signTypedData: SignTypedData): Promise<KeyInfo> {
  const keys = ctx.requireKeys();
  const n = normName(name);
  if (isHavenUserName(n)) throw new DriveError("NOT_AUTHORIZED", "Names under haven.eth are linked when they're claimed.");
  await ctx.receipts.run(`Link ${n}`, async (step) => {
    const r = await readKeyLog(ctx, n, step);
    if (!r.controller) throw new DriveError("NOT_FOUND", `${n} isn't registered, or has expired.`);
    if (r.checked.problem) throw keyProblem(n, "broken", r.checked.problem);
    if (r.current && sameKey(r.current, keys.spendingPublicKey)) return;
    const entry = nextEntry(r.checked.chain, { ensName: n, kind: r.current ? "rotate" : "publish", spendingPublicKey: keys.spendingPublicKey });
    step({ kind: "check", label: "Sign with the wallet that owns the name", detail: r.controller, ok: true });
    const sig = await signTypedData(keyLogTypedData(entry) as unknown as Parameters<SignTypedData>[0]);
    await relayKeyLog(ctx, { type: "entry", entry, sig }, `Public key log for ${n}: seq ${entry.seq}`, step);
  });
  return lookupKey(ctx, n);
}
