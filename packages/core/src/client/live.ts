// Add-on F4, live updates: encrypted Swarm GSOC doorbells that tell members to re-read Arkiv, with polling as the
// fallback. Arkiv stays the source of truth: a doorbell only says where to look.

import { type Address, type Hex } from "@haven/types";
import { getAddress, hexToBytes, toHex } from "viem";

import { listRosters } from "../arkiv";
import { doorbellTopic, mineGsocKey, openDoorbell, sealDoorbell, signRing, type DoorbellConfig, type DoorbellEvent, type GsocKey } from "../doorbell";
import type { LiveEvent, LiveStatus } from "../extras";
import { epochAt, epochEnd } from "../epochs";
import { toDriveError } from "../errors";
import { type StepSink } from "../receipts";
import { scheduleOf } from "../validator";

import type { ClientCore } from "./core";
import { now, lower, type Holding, type FolderKeys, epochKeyFrom } from "./shared";
import { readFolder } from "./folder-state";
import { holding } from "./holdings";

/** How often "live" folders are re-read when no Swarm subscription is open. */
const POLL_SECONDS = 30;

async function doorbellConfig(ctx: ClientCore): Promise<DoorbellConfig | null> {
  try {
    return (await ctx.info()).doorbell ?? null;
  } catch {
    return null;
  }
}

function gsocFor(ctx: ClientCore, folder: Address, epochKey: Uint8Array, config: DoorbellConfig): { topic: Uint8Array; key: GsocKey } {
  const topic = doorbellTopic(epochKey, folder);
  const id = `${toHex(topic)}/${config.overlay}/${config.proximity}`;
  let key = ctx.gsocKeys.get(id);
  if (!key) {
    key = mineGsocKey(topic, config);
    ctx.gsocKeys.set(id, key);
  }
  return { topic, key };
}

/** Rings the folder's doorbell for the current epoch. Best effort: Arkiv stays the source of truth. */
export async function ring(ctx: ClientCore, h: Holding, fk: FolderKeys, event: DoorbellEvent, step?: StepSink): Promise<void> {
  try {
    const config = await doorbellConfig(ctx);
    if (!config) return;
    const v = fk.reading.latestVersion;
    const rotation = fk.reading.versions.get(v);
    if (!rotation) return;
    const key = epochKeyFrom(fk.copies, v, epochAt(scheduleOf(rotation), now()));
    if (!key) return;
    const { topic, key: g } = gsocFor(ctx, h.folder, key, config);
    const signed = await signRing(g, await sealDoorbell(topic, g.address, event));
    await ctx.api("/doorbell", signed, step);
  } catch (e) {
    step?.({ kind: "check", label: "Live update not sent", detail: `members see it on their next refresh (${toDriveError(e).message})`, ok: false });
  }
}

export function subscribe(ctx: ClientCore, folders: Address[], listener: (e: LiveEvent) => void, onStatus?: (s: LiveStatus) => void): () => void {
  let stopped = false;
  const stops: (() => void)[] = [];
  const wsBase = ctx.cfg.apiUrl.replace(/\/+$/, "").replace(/^http/, "ws");

  const watch = async (f: Address) => {
    let known: Set<string> | null = null;
    let refreshWasOpen = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let epochTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let sockets: WebSocket[] = [];
    let connectTimer: ReturnType<typeof setTimeout> | null = null;

    let lastRingRead = -Infinity;
    const snapshot = async (ring: boolean) => {
      const h = await holding(ctx, f);
      // Ignore the pre-event snapshot once per burst, only for this folder and holder.
      if (ring && now() - lastRingRead >= 2) {
        lastRingRead = now();
        const key = `${lower(f)}:${lower(h.address)}`;
        ctx.folderBases.delete(key);
        ctx.folderReads.delete(key);
        ctx.folderSummaries.delete(key);
      }
      const fk = await readFolder(ctx, f, h);
      const keys = new Set<string>([...fk.reading.files.map((x) => lower(x.key)), ...[...fk.reading.versions.values()].map((r) => lower(r.key))]);
      return { h, fk, keys };
    };
    const emit = (type: LiveEvent["type"], arkivKey: Hex) => {
      if (!stopped) listener({ folder: f, type, arkivKey, receivedAt: now() });
    };

    /** Re-reads the folder and reports what's new. With `expect`, only an event the validator accepted is reported. */
    const check = async (expect?: DoorbellEvent) => {
      const s = await snapshot(!!expect);
      if (expect) {
        let valid = s.keys.has(lower(expect.arkivKey)) || (expect.type === "refresh" && s.fk.reading.refreshOpen);
        if (!valid && expect.type === "member") {
          const rosters = await listRosters(ctx.arkiv(undefined, s.h.address), f);
          valid = (await ctx.validator(undefined, s.h.address).shareRecords(rosters.records)).valid.some((r) => lower(r.key) === lower(expect.arkivKey));
        }
        if (valid) emit(expect.type, expect.arkivKey);
      } else if (known) {
        for (const x of s.fk.reading.files) if (!known.has(lower(x.key))) emit("file", x.key);
        for (const r of s.fk.reading.versions.values()) if (!known.has(lower(r.key))) emit("rotation", r.key);
        if (s.fk.reading.refreshOpen && !refreshWasOpen) emit("refresh", "0x0000000000000000000000000000000000000000000000000000000000000000");
      }
      known = s.keys;
      refreshWasOpen = s.fk.reading.refreshOpen;
      return s;
    };

    const closeSockets = () => {
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = null;
      const old = sockets;
      sockets = [];
      for (const ws of old) {
        ws.onopen = ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        ws.close();
      }
    };

    // A connected socket can still miss a ring. Reconcile periodically even while connected.
    const poll = (seconds: number) => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(() => void check().catch(() => undefined), seconds * 1000);
    };

    const startPolling = (detail: string) => {
      closeSockets();
      if (stopped) return;
      onStatus?.({ folder: f, mode: "polling", detail });
      poll(POLL_SECONDS);
    };

    const goLive = async () => {
      if (stopped) return;
      if (epochTimer) clearTimeout(epochTimer);
      epochTimer = null;
      closeSockets();
      const s = await check();
      const config = await doorbellConfig(ctx);
      // Unsubscribed while reading: open nothing that the stop function has already run past.
      if (stopped) return;
      if (!config) return startPolling("live updates are off on this server");
      if (typeof WebSocket === "undefined") return startPolling("this runtime has no WebSocket");
      const v = s.fk.reading.latestVersion;
      const rotation = s.fk.reading.versions.get(v);
      if (!rotation) return startPolling("no keys yet");
      const schedule = scheduleOf(rotation);
      const e = epochAt(schedule, now());
      const topics = [e, e + 1]
        .map((i) => epochKeyFrom(s.fk.copies, v, i))
        .filter((k): k is Uint8Array => k !== null)
        .map((k) => gsocFor(ctx, f, k, config));
      if (!topics.length) return startPolling("your access has ended");
      ctx.direct.add("Swarm doorbell subscription (WebSocket to the Haven API)");
      const dropped = () => {
        if (stopped) return;
        if (epochTimer) clearTimeout(epochTimer);
        epochTimer = null;
        startPolling("the live connection dropped");
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => void goLive().catch(() => startPolling("couldn't reconnect")), 60_000);
      };
      connectTimer = setTimeout(dropped, 10_000);
      let ready = 0;
      for (const { topic, key } of topics) {
        const ws = new WebSocket(`${wsBase}/doorbell/subscribe/${key.address.slice(2)}`);
        ws.binaryType = "arraybuffer";
        ws.onmessage = (m) => {
          if (stopped) return;
          const data = m.data instanceof ArrayBuffer ? new Uint8Array(m.data)
            : typeof m.data === "string" && /^0x[0-9a-f]{512}(?:[0-9a-f]{16})?$/i.test(m.data)
              ? hexToBytes(m.data as Hex) : null;
          if (!data) return;
          void openDoorbell(topic, key.address, data).then((event) => (event && !stopped ? check(event) : undefined)).catch(() => undefined);
        };
        ws.onerror = ws.onclose = dropped;
        ws.onopen = () => {
          if (stopped || ++ready !== topics.length) return;
          if (connectTimer) clearTimeout(connectTimer);
          connectTimer = null;
          poll(120);
          onStatus?.({ folder: f, mode: "live" });
        };
        sockets.push(ws);
      }
      // New topic at the next epoch boundary.
      epochTimer = setTimeout(() => void goLive().catch(() => startPolling("couldn't move to the next epoch")), Math.max(1, epochEnd(schedule, e) - now() + 1) * 1000);
    };

    stops.push(() => {
      closeSockets();
      if (pollTimer) clearInterval(pollTimer);
      if (epochTimer) clearTimeout(epochTimer);
      if (retryTimer) clearTimeout(retryTimer);
    });
    try {
      await goLive();
    } catch (e) {
      startPolling(toDriveError(e).message);
    }
  };

  for (const folder of folders) void watch(getAddress(folder));
  return () => {
    stopped = true;
    for (const stop of stops) stop();
  };
}
