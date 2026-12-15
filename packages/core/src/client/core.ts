// ClientCore: the state one signed-in client keeps (keys, caches, holdings) and the transports every module uses.
//
// Every Sepolia and Arkiv call is made here, through Anon-RPC when it can carry it, isolated per stealth address and
// per room. Each call is also reported as a route step, which is what the receipts drawer shows.

import { DriveError, type Address, type DriveConfig, type Folder, type Hex } from "@haven/types";
import { createPublicClient, createWalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import { haven, requireDeployed } from "../addresses";
import { type ApiInfo } from "../api";
import { arkivReader, arkivWriter, BlockClock, type ArkivReader, type ArkivWriter, type FileRecord } from "../arkiv";
import { type GsocKey } from "../doorbell";
import { KeyMemory } from "../keydir";
import { REORG_MARGIN, serialSends, registrationPages, resolveChildren, type ChildName, type SepoliaReader, type SepoliaWriter } from "../ens";
import { toDriveError } from "../errors";
import { type IdentityKeys } from "../keys";
import { Receipts, type StepSink } from "../receipts";
import { type FileMeta } from "../records";
import { type SwarmConfig } from "../swarm";
import { anonCanReach, anonTransport, isAnonymous, type RouteStep } from "../transport";
import { registryHistory, Validator, type PassedChecks } from "../validator";

import type { FolderBase } from "./folder-state";
import { STORE, now, lower, json, parse, type Holding, type KeyLogRead, type FolderKeys } from "./shared";

/** At most this many block times and passed checks are kept on the device (the newest). */
const SAVED_MAX = 3000;

/** At most this many registries' child lists are kept on the device. */
const SAVED_CHILD_LISTS = 200;

/** A child list as kept on the device (bigints as strings). */
interface SavedChildren {
  registry: string;
  scannedTo: string;
  children: (Omit<ChildName, "expiry" | "blockNumber"> & { expiry: string; blockNumber: string })[];
}

export class ClientCore {
  readonly receipts = new Receipts();

  readonly clock: BlockClock;

  keys: IdentityKeys | null = null;

  ensName: string | null = null;

  driveRoot: Address | null = null;

  readonly holdings = new Map<string, Holding>();

  readonly folderBases = new Map<string, { at: number; result: Promise<FolderBase> }>();

  /** Folder summaries for lists (readFolderSummary): no files. Cleared whenever the full-read cache is. */
  readonly folderSummaries = new Map<string, { at: number; keys: Promise<FolderKeys> }>();

  /** Per key: Sepolia sends run one at a time (see SepoliaWriter.serialize). */
  readonly sendQueues = new Map<string, ReturnType<typeof serialSends>>();

  /** Folders made by this client recently, by registry: kept in lists until the chain's log index shows them. */
  readonly recent = new Map<string, { list: string; folder: Folder; at: number }>();

  /** Recent folder reads (readFolder), by folder and holder. */
  readonly folderReads = new Map<string, { at: number; keys: Promise<FolderKeys> }>();

  readonly fileCache = new Map<string, { record: FileRecord & { createdAt: number }; meta: FileMeta | null }>();

  readonly direct = new Set<string>();

  apiInfo: ApiInfo | null = null;

  /**
   * Per registry: its child names, the block they were scanned up to, and when. Kept on the device, so each look asks
   * the chain only about blocks since the last one, however old the drive is (a full scan grows by ~7,200 blocks a day).
   */
  childCache = new Map<string, { at: number; scannedTo: bigint; children: ChildName[] }>();
  private readonly childReads = new Map<string, Promise<{ scannedTo: bigint; children: ChildName[] }>>();
  /** Public haven.eth events, shared only within one client. Never cache a wallet's current key or ownership. */
  private nameHistory?: { through: bigint; events: ChildName[] };
  /** Per folder: every account ever granted access, and the block that was scanned up to (members.holders). */
  readonly grantedAccounts = new Map<string, { scannedTo: bigint; accounts: Set<Address> }>();

  readonly keyMemory: KeyMemory;

  readonly gsocKeys = new Map<string, GsocKey>();

  /** Sepolia readers with no receipt to report to, one per isolation key (see sepolia()). */
  readonly sepoliaReaders = new Map<string, SepoliaReader>();

  /** Key logs read recently or being read now, by name and isolation key (see readKeyLog). */
  readonly keyLogReads = new Map<string, { at: number; read: Promise<KeyLogRead>; done: boolean }>();

  readonly signedOutListeners = new Set<() => void>();

  /**
   * What never changes once known, kept on this device so the next visit skips asking for it again: Arkiv block
   * times, and role checks records have passed (validator.ts, PassedChecks). Both are deleted on sign-out.
   */
  readonly blockTimes = new Map<string, number>();

  readonly passes = new Map<string, number>();

  readonly passedChecks: PassedChecks = {
    get: (id) => this.passes.get(id),
    add: (id, createdAt) => {
      this.passes.set(id, createdAt);
      this.saveSoon();
    },
  };

  saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly cfg: DriveConfig) {
    this.keyMemory = new KeyMemory(cfg.storage);
    for (const [k, v] of Object.entries({
      appOrigin: cfg.appOrigin,
      apiUrl: cfg.apiUrl,
      beeUrl: cfg.beeUrl,
      sepoliaRpcUrl: cfg.sepoliaRpcUrl,
      arkivRpcUrl: cfg.arkivRpcUrl,
    })) {
      if (!v) throw new DriveError("UNKNOWN", `DriveConfig.${k} is missing`);
    }
    this.clock = new BlockClock(this.arkiv(), (block, time) => {
      this.blockTimes.set(block.toString(), time);
      this.saveSoon();
    });
    this.savedLoaded = this.loadSaved();
    // When an action finishes (it may have written through the API too), the next read is fresh.
    this.receipts.on((r) => {
      if (r.done && r.action !== "Download file") this.clearReadCaches();
    });
  }

  /** Done once what the last visit kept (block times, passed checks) is back in memory. restore() waits for it. */
  readonly savedLoaded: Promise<void>;

  async loadSaved(): Promise<void> {
    try {
      const times = parse<[string, number][]>(await this.cfg.storage.get(STORE.clock)) ?? [];
      for (const [block, time] of times) if (!this.blockTimes.has(block)) this.blockTimes.set(block, time);
      this.clock.remember(times.map(([block, time]) => [BigInt(block), time]));
      const passes = parse<[string, number][]>(await this.cfg.storage.get(STORE.passed)) ?? [];
      for (const [id, at] of passes) if (!this.passes.has(id)) this.passes.set(id, at);
      const lists = parse<SavedChildren[]>(await this.cfg.storage.get(STORE.children)) ?? [];
      for (const l of lists) {
        if (this.childCache.has(l.registry)) continue;
        const children = l.children.map((c) => ({ ...c, expiry: BigInt(c.expiry), blockNumber: BigInt(c.blockNumber) }));
        this.childCache.set(l.registry, { at: 0, scannedTo: BigInt(l.scannedTo), children });
      }
    } catch {
      // unreadable: everything is simply asked for again
    }
  }

  /** Writes the block times and passed checks a few seconds after the last new one, keeping the newest SAVED_MAX. */
  saveSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const newest = (m: Map<string, number>) => [...m].slice(-SAVED_MAX);
      void Promise.all([
        this.cfg.storage.set(STORE.clock, json(newest(this.blockTimes))),
        this.cfg.storage.set(STORE.passed, json(newest(this.passes))),
        this.cfg.storage.set(STORE.children, json(this.savedChildren())),
      ]).catch(() => undefined);
    }, 3000);
    (this.saveTimer as { unref?: () => void }).unref?.(); // in Node scripts, never what keeps the process alive
  }

  /** Route steps for receipts: one row per (network, route, isolation) per action, and a record of direct calls. */
  routeSink(what: string, step?: StepSink) {
    const seen = new Set<string>();
    return (r: RouteStep) => {
      if (r.route === "direct") this.direct.add(`${what} (${r.label})`);
      if (!step) return;
      const id = `${r.route}:${r.isolationKey ?? ""}`;
      if (seen.has(id)) return;
      seen.add(id);
      step({ ...r, label: `${what}${r.isolationKey ? ", isolated" : ""}` });
    };
  }

  /**
   * Contract reads made at the same moment through one reader go out as a single Multicall3 eth_call: one round trip
   * through the private network instead of one each. Readers without a receipt to report to are reused per isolation
   * key, so reads from different parts of the app batch too. Never across isolation keys: that would link them.
   */
  sepolia(step?: StepSink, isolationKey?: string): SepoliaReader {
    const id = isolationKey ?? "";
    const reused = step ? undefined : this.sepoliaReaders.get(id);
    if (reused) return reused;
    const reader = createPublicClient({
      chain: sepolia,
      batch: { multicall: true },
      // Receipt checks every 2 s instead of viem's 4 s: a transaction is seen about a second sooner after its block,
      // for one more small request through the private network while it waits.
      pollingInterval: 2_000,
      transport: anonTransport({
        url: this.cfg.sepoliaRpcUrl,
        anon: this.cfg.anon,
        ...(isolationKey ? { isolationKey } : {}),
        onRoute: this.routeSink("Sepolia lookups", step),
      }),
    }) as SepoliaReader;
    if (!step) this.sepoliaReaders.set(id, reader);
    return reader;
  }

  sepoliaWriter(key: Hex, step?: StepSink, isolationKey?: string): SepoliaWriter {
    const account = privateKeyToAccount(key);
    // One send at a time per key, across every action in this app, so two actions never pick the same nonce.
    let serialize = this.sendQueues.get(lower(account.address));
    if (!serialize) this.sendQueues.set(lower(account.address), (serialize = serialSends()));
    return {
      public: this.sepolia(step, isolationKey),
      serialize,
      wallet: createWalletClient({
        chain: sepolia,
        account,
        transport: anonTransport({
          url: this.cfg.sepoliaRpcUrl,
          anon: this.cfg.anon,
          ...(isolationKey ? { isolationKey } : {}),
          onRoute: this.routeSink("Sepolia transactions", step),
        }),
      }),
    };
  }

  arkiv(step?: StepSink, isolationKey?: string): ArkivReader {
    return arkivReader({
      rpcUrl: this.cfg.arkivRpcUrl,
      accessKey: this.cfg.arkivAccessKey,
      anon: this.cfg.anon,
      ...(isolationKey ? { isolationKey } : {}),
      onRoute: this.routeSink("Arkiv lookups", step),
    });
  }

  clearReadCaches(): void {
    this.folderBases.clear();
    this.folderReads.clear();
    this.folderSummaries.clear();
    for (const [id, r] of this.keyLogReads) if (r.done) this.keyLogReads.delete(id);
  }

  arkivWriter(key: Hex, step?: StepSink, isolationKey?: string): ArkivWriter {
    this.clearReadCaches(); // about to write: nothing read before this can be trusted after it
    return arkivWriter(
      {
        rpcUrl: this.cfg.arkivRpcUrl,
        accessKey: this.cfg.arkivAccessKey,
        anon: this.cfg.anon,
        ...(isolationKey ? { isolationKey } : {}),
        onRoute: this.routeSink("Arkiv transactions", step),
      },
      key,
    );
  }

  validator(step?: StepSink, isolationKey?: string) {
    return new Validator(registryHistory(this.sepolia(step, isolationKey)), this.clock, this.passedChecks);
  }

  swarm(): SwarmConfig {
    return { apiUrl: this.cfg.apiUrl, beeUrl: this.cfg.beeUrl, anon: this.cfg.anon };
  }

  /** Calls our API: through the private network when it carries any HTTPS request, otherwise direct (and said so). */
  async apiFetch(path: string, init: RequestInit, step?: StepSink): Promise<Response> {
    const anon = this.cfg.anon;
    const routed = anon.supportsAnyHttps && isAnonymous(anon.status()) && anonCanReach(this.cfg.apiUrl);
    const label = `Haven API ${path}`;
    if (!routed) this.direct.add(label);
    step?.({ kind: "route", label, route: routed ? "anon" : "direct", network: anon.status().network });
    const doFetch = routed ? anon.fetch : globalThis.fetch.bind(globalThis);
    try {
      return await doFetch(`${this.cfg.apiUrl.replace(/\/+$/, "")}${path}`, init);
    } catch (e) {
      throw new DriveError("NETWORK", `${label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async api<T>(path: string, body: unknown, step?: StepSink, method: "GET" | "POST" = "POST", init?: RequestInit): Promise<T> {
    const label = `Haven API ${path}`;
    const res = await this.apiFetch(
      path,
      init ?? { method, headers: { "content-type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) },
      step,
    );
    const payload = (await res.json().catch(() => ({}))) as T & { error?: { code?: string; message?: string } };
    if (!res.ok) {
      const code = payload.error?.code as DriveError["code"] | undefined;
      throw new DriveError(code ?? (res.status === 429 ? "RATE_LIMITED" : "NETWORK"), payload.error?.message ?? `${label}: HTTP ${res.status}`);
    }
    return payload;
  }

  /**
   * For API calls that wait on a Sepolia receipt (/claim, /room). A private network can drop a reply that slow, so the
   * same request is sent again: the API answers a repeat with the job it already ran, so nothing happens twice.
   */
  async apiPatient<T>(path: string, body: unknown, step?: StepSink): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.api<T>(path, body, step);
      } catch (e) {
        if (attempt >= 4 || toDriveError(e).code !== "NETWORK") throw e;
        // Short: the API answers a repeat with the job it already ran (or is running), so asking again is free.
        await new Promise((ok) => setTimeout(ok, 1500));
      }
    }
  }

  async info(): Promise<ApiInfo> {
    return (this.apiInfo ??= await this.api<ApiInfo>("/config", undefined, undefined, "GET"));
  }

  async namesForOwner(owner: Address): Promise<ChildName[]> {
    const registry = requireDeployed("appRegistry");
    const reader = this.sepolia();
    const latest = await reader.getBlockNumber({ cacheTime: 0 });
    const first = BigInt(haven.driveRegistryImplBlock ?? 0);
    if (latest < first) throw new DriveError("NETWORK", "Sepolia is behind the Haven deployment.");
    const history = this.nameHistory;
    // Re-read the tip on every attempt, including re-registrations and blocks replaced by a reorg.
    if (history && latest < history.through - REORG_MARGIN) {
      throw new DriveError("NETWORK", "Sepolia returned a stale block height.");
    }
    const through = history && history.through < latest ? history.through : latest;
    const fromBlock = history && through - REORG_MARGIN > first ? through - REORG_MARGIN : first;
    const events = history?.events.filter((event) => event.blockNumber < fromBlock) ?? [];
    // A failed page leaves the previous checkpoint intact.
    for (const event of await registrationPages(reader, registry, fromBlock, latest)) events.push(event);
    this.nameHistory = { through: latest, events };
    return resolveChildren(reader, registry, events, owner);
  }

  async children(registry: Address, fresh = false): Promise<ChildName[]> {
    const id = lower(registry);
    const hit = this.childCache.get(id);
    if (hit && !fresh && now() - hit.at < 30) return hit.children;
    const pending = !fresh && this.childReads.get(id);
    if (pending) return (await pending).children;
    const keys = this.keys;
    const read = (async () => {
      const client = this.sepolia();
      const latest = await client.getBlockNumber({ cacheTime: 0 });
      const start = BigInt(haven.driveRegistryImplBlock ?? 0);
      if (latest < start || (hit && latest < hit.scannedTo - REORG_MARGIN)) {
        throw new DriveError("NETWORK", "Sepolia returned a stale block height.");
      }
      // Re-read the tip so registrations removed in a reorg don't linger in the cache.
      const from = hit && hit.scannedTo - REORG_MARGIN > start ? hit.scannedTo - REORG_MARGIN : start;
      const events = await registrationPages(client, registry, from, latest);
      const before = hit?.children.filter((c) => c.blockNumber < from) ?? [];
      const byLabel = new Map(before.map((child) => [child.label, child]));
      const unresolved = before.filter((child) => !child.registry);
      for (const child of await resolveChildren(client, registry, [...unresolved, ...events])) byLabel.set(child.label, child);
      const children = [...byLabel.values()].sort((a, b) => Number(a.blockNumber - b.blockNumber));
      return { scannedTo: latest, children };
    })();
    this.childReads.set(id, read);
    try {
      const result = await read;
      if (this.keys === keys && this.childReads.get(id) === read) {
        this.childCache.set(id, { at: now(), ...result });
        this.saveSoon();
      }
      return result.children;
    } finally {
      if (this.childReads.get(id) === read) this.childReads.delete(id);
    }
  }

  /** An in-flight scan started before this registration can no longer update the cache. */
  childrenChanged(registry: Address): void {
    const id = lower(registry);
    this.childReads.delete(id);
    const hit = this.childCache.get(id);
    if (hit) hit.at = 0;
  }

  /** The child lists to keep on the device: the most recently scanned, at most SAVED_CHILD_LISTS. */
  savedChildren(): SavedChildren[] {
    return [...this.childCache]
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, SAVED_CHILD_LISTS)
      .map(([registry, v]) => ({
        registry,
        scannedTo: v.scannedTo.toString(),
        children: v.children.map((c) => ({ ...c, expiry: c.expiry.toString(), blockNumber: c.blockNumber.toString() })),
      }));
  }

  requireKeys(): IdentityKeys {
    if (!this.keys) throw new DriveError("NOT_SIGNED_IN");
    return this.keys;
  }
}
