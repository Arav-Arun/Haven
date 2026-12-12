"use client";

import { createDriveClient, type HavenClient } from "@haven/core";
import { createWebStorage } from "@haven/platform";
import type { Identity, Receipt } from "@haven/types";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getAnon } from "./anon";
import { CLIENT_NEEDS, config, missingConfig } from "./config";

// The one place the app gets a DriveClient: @haven/core's createDriveClient. There is no mock.

/** What this device keeps per account outside the client's storage (quick-start lists, receipts, housekeeping). */
const ACCOUNT_KEYS = ["haven:view:", "haven:receipts:", "haven:housekeeping:"];

/** Forgets what this device kept about the account that's leaving. */
export function forgetAccountCache(): void {
  for (const k of Object.keys(localStorage)) if (ACCOUNT_KEYS.some((p) => k.startsWith(p))) localStorage.removeItem(k);
}

/** How often the owner's app runs housekeeping on its own (team sync, members' gas, key refreshes, renewals). */
const HOUSEKEEPING_EVERY_MS = 6 * 3600_000;

function unavailableReason(): string | null {
  const missing = missingConfig(CLIENT_NEEDS);
  if (missing.length) return `This deployment is missing settings: ${missing.join(", ")}.`;
  return null;
}

/** The app's one client, on this device's encrypted storage. */
function makeClient(): HavenClient | null {
  if (unavailableReason()) return null;
  const storage = createWebStorage({ dbName: "haven" });
  return createDriveClient({
    anon: getAnon(),
    storage,
    appOrigin: config.appOrigin,
    apiUrl: config.apiUrl,
    beeUrl: config.beeUrl,
    sepoliaRpcUrl: config.sepoliaRpcUrl,
    arkivRpcUrl: config.arkivRpcUrl,
    arkivAccessKey: config.arkivAccessKey,
    demoMode: config.demoMode,
  });
}

interface DriveState {
  client: HavenClient | null;
  /** Why there is no client, in a sentence for the screen. */
  unavailable: string | null;
  identity: Identity | null;
  /** True until the stored session has been checked. */
  restoring: boolean;
  setIdentity: (i: Identity | null) => void;
  receipts: Receipt[];
}

const Ctx = createContext<DriveState | null>(null);

export function DriveProvider({ children }: { children: ReactNode }) {
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [receipts, setReceipts] = useState<Receipt[]>([]);

  const client = useMemo(() => (typeof window === "undefined" ? null : makeClient()), []);
  const unavailable = useMemo(() => unavailableReason(), []);

  useEffect(() => {
    setIdentity(null);
    setReceipts([]);
    if (!client) return setRestoring(false);
    setRestoring(true);
    let live = true;
    client
      .restore()
      .then((i) => live && setIdentity(i))
      .catch(() => live && setIdentity(null))
      .finally(() => live && setRestoring(false));
    const off = client.onReceipt((r) =>
      setReceipts((list) => [r, ...list.filter((x) => x.id !== r.id)].sort((a, b) => b.startedAt - a.startedAt).slice(0, 50)),
    );
    // The app opens before this device is checked; if it turns out to be revoked, the client signs out and says so here.
    const offSignedOut = client.onSignedOut(() => {
      if (!live) return;
      forgetAccountCache();
      setIdentity(null);
    });
    return () => {
      live = false;
      off();
      offSignedOut();
    };
  }, [client]);

  // Receipts are kept on this device for the signed-in account (the last 50), so the drawer still shows what happened
  // after a reload. One still running when the page closed is shown as finished: it can't report back any more.
  const receiptsKey = identity ? `haven:receipts:${identity.driveKey}` : null;
  useEffect(() => {
    if (!receiptsKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(receiptsKey) ?? "[]") as Receipt[];
      if (saved.length)
        setReceipts((now) => {
          const ids = new Set(now.map((r) => r.id));
          return [...now, ...saved.filter((r) => !ids.has(r.id)).map((r) => ({ ...r, done: true }))]
            .sort((a, b) => b.startedAt - a.startedAt)
            .slice(0, 50);
        });
    } catch {
      // unreadable: start empty
    }
  }, [receiptsKey]);
  useEffect(() => {
    if (!receiptsKey) return;
    try {
      localStorage.setItem(receiptsKey, JSON.stringify(receipts.slice(0, 50)));
    } catch {
      // full: not kept, nothing else changes
    }
  }, [receiptsKey, receipts]);

  // The protocol expects an owner's or manager's app to do the upkeep nobody else will: keep team rules in sync, top
  // up members' gas, close refresh requests and renew what Arkiv would otherwise expire. It runs in the background,
  // once per account every few hours; Settings can still run it by hand.
  useEffect(() => {
    if (!client || !identity?.ensName) return;
    const key = `haven:housekeeping:${identity.driveKey}`;
    if (Date.now() - Number(localStorage.getItem(key) ?? 0) < HOUSEKEEPING_EVERY_MS) return;
    localStorage.setItem(key, String(Date.now()));
    void client.maintain().catch(() => undefined); // each step reports in the receipts drawer
  }, [client, identity]);

  const value = useMemo(
    () => ({ client, unavailable, identity, restoring, setIdentity, receipts }),
    [client, unavailable, identity, restoring, receipts],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDrive(): DriveState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useDrive outside DriveProvider");
  return v;
}

/**
 * Runs `load` with the client whenever its inputs change, with loading and error state. With `cache`, the last
 * result for this account is shown at once (kept on this device until sign-out) while a fresh one loads behind it, so
 * pages open with your folders straight away.
 */
export function useLoad<T>(load: ((c: HavenClient) => Promise<T>) | null, deps: unknown[], cache?: string) {
  const { client, identity } = useDrive();
  const identityRef = useRef<string | null>(null);
  identityRef.current = identity?.driveKey ?? null;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  // Not keyed by the account: the account is only known after start-up lookups, which is what this is here to skip.
  // Each entry records whose it is, and is dropped if a different account turns out to be signed in.
  const key = cache ? `haven:view:${cache}` : null;
  const me = identity?.driveKey ?? null;
  useEffect(() => {
    if (!key || !me) return;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null") as { who: string | null; data: T } | null;
      if (saved?.who && saved.who !== me) {
        localStorage.removeItem(key);
        setData(null);
      }
    } catch {
      // ignore
    }
  }, [key, me]);
  useEffect(() => {
    if (!client || !load) return;
    let live = true;
    if (key) {
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? "null") as { who: string | null; data: T } | null;
        if (saved && (!me || !saved.who || saved.who === me)) setData(saved.data);
      } catch {
        // a cache that can't be read is just skipped
      }
    }
    setLoading(true);
    setError(null);
    load(client)
      .then((d) => {
        if (!live) return;
        setData(d);
        if (key) {
          try {
            localStorage.setItem(key, JSON.stringify({ who: identityRef.current, data: d }));
          } catch {
            // full or not serialisable: no cache, nothing else changes
          }
        }
      })
      .catch((e) => live && setError(e))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, tick, key, ...deps]);
  return { data, error, loading, reload: () => setTick((t) => t + 1) };
}
