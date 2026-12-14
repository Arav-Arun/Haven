"use client";

import type { HavenClient } from "@haven/core";
import type { Identity, Receipt } from "@haven/types";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { makeClient, unavailableReason } from "./client";

// The one place the app gets a DriveClient: @haven/core's createDriveClient. There is no mock.

const viewCache = new Map<string, unknown>();
const MAX_VIEWS = 24;
let foregroundReads = 0;
const onReadSettled = new Set<() => void>();

async function foreground<T>(load: () => Promise<T>): Promise<T> {
  foregroundReads++;
  try {
    return await load();
  } finally {
    if (--foregroundReads === 0) for (const listener of onReadSettled) listener();
  }
}

/** Clears decrypted metadata left by older releases. */
function clearLegacyMetadata(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (/^haven:(view|receipts|housekeeping):/.test(key)) localStorage.removeItem(key);
    }
  } catch {
    // Browser storage may be disabled.
  }
}

export function forgetAccountCache(): void {
  viewCache.clear();
  clearLegacyMetadata();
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
  const [identity, updateIdentity] = useState<Identity | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const setIdentity = useCallback((next: Identity | null) => {
    if (!next) setReceipts([]);
    updateIdentity(next);
  }, []);

  const client = useMemo(() => (typeof window === "undefined" ? null : makeClient("account")), []);
  const unavailable = useMemo(() => unavailableReason(), []);

  useEffect(clearLegacyMetadata, []);
  useEffect(() => {
    setIdentity(null);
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
  }, [client, setIdentity]);

  // The protocol expects an owner's or manager's app to do the upkeep nobody else will: keep team rules in sync, top
  // up members' gas, close refresh requests and renew what Arkiv would otherwise expire. It runs in the background,
  // once per account every few hours; Settings can still run it by hand.
  useEffect(() => {
    if (!client || !identity?.ensName) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (foregroundReads) return;
      timer = setTimeout(() => {
        if (foregroundReads) return;
        onReadSettled.delete(schedule);
        void client.maintain({ background: true }).catch(() => undefined);
      }, 1000);
    };
    onReadSettled.add(schedule);
    schedule();
    return () => {
      onReadSettled.delete(schedule);
      clearTimeout(timer);
    };
  }, [client, identity]);

  const value = useMemo(
    () => ({ client, unavailable, identity, restoring, setIdentity, receipts }),
    [client, unavailable, identity, restoring, setIdentity, receipts],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDrive(): DriveState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useDrive outside DriveProvider");
  return v;
}

/** Loads a view and optionally keeps its last result in this tab for the signed-in account. */
export function useLoad<T>(
  load: ((c: HavenClient, show: (partial: T) => void) => Promise<T>) | null,
  deps: unknown[],
  cache?: string,
) {
  const { client, identity } = useDrive();
  const owner = identity?.driveKey ?? null;
  const enabled = Boolean(client && load);
  const scope = JSON.stringify([owner, cache, ...deps]);
  const key = cache && owner ? scope : null;
  const [result, setResult] = useState<{ scope: string; data: T | null; error: unknown; loading: boolean } | null>(null);
  const [tick, setTick] = useState(0);
  const current = enabled && result?.scope === scope ? result : null;
  const cached = enabled && key ? (viewCache.get(key) as T | undefined) ?? null : null;

  useEffect(() => {
    if (!client || !load) return;
    let live = true;
    setResult((prev) => ({ scope, data: prev?.scope === scope ? prev.data : cached, error: null, loading: true }));
    const hasResult = cached !== null;
    foreground(() => load(client, (data) => {
      // Keep the complete previous list visible during a refresh.
      if (live && !hasResult) setResult({ scope, data, error: null, loading: true });
    })).then(
      (data) => {
        if (!live) return;
        if (key) {
          viewCache.delete(key);
          viewCache.set(key, data);
          if (viewCache.size > MAX_VIEWS) viewCache.delete(viewCache.keys().next().value!);
        }
        setResult({ scope, data, error: null, loading: false });
      },
      (error) => {
        if (live) setResult((prev) => ({ scope, data: prev?.scope === scope ? prev.data : null, error, loading: false }));
      },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, enabled, tick, scope]);

  return { data: current?.data ?? cached, error: current?.error ?? null, loading: current?.loading ?? enabled, reload: () => setTick((t) => t + 1) };
}
