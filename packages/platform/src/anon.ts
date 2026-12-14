import type { AnonFetch, AnonStatus, PrivateNetwork } from "@haven/types";
import { networkInfo } from "./networks";

/** Minimal shape shared by the web and extension harness workers. */
export interface HarnessWorker {
  ready: Promise<void>;
  fetch: (input: string | URL | Request, init?: RequestInit & { anonOptions?: Record<string, unknown> }) => Promise<Response>;
  close(): void;
}

export interface HarnessInit {
  address: string;
  config?: Record<string, unknown>;
  iframeUrl?: string;
  preExisting: { rpcProvider: { request(args: { method: string; params?: unknown[] }): Promise<unknown> } };
}

export type WorkerFactory = (init: HarnessInit) => Promise<HarnessWorker>;

export interface CreateAnonFetchOptions {
  platform: "web" | "extension";
  network: PrivateNetwork;
  /**
   * Plain RPC for the chain the worker specifier lives on (NETWORKS[network].chainId), used once to
   * read the specifier. Required for every network except "off"; it comes from app configuration.
   */
  bootstrapRpcUrl?: string;
  /** Web only: our own bootstrap page, needed under a strict CSP (anon-rpc browser-harness README). */
  iframeUrl?: string;
  /**
   * An HTTPS URL that is not a JSON-RPC endpoint (e.g. `${beeUrl}/health`). Once the worker is ready
   * we fetch it through the worker; `supportsAnyHttps` becomes true only if that real request succeeds.
   */
  probeUrl?: string;
  /** Tor only: "host:port:key" gateway entries from configuration. */
  torGateways?: string[];
  /** Tests inject a fake worker here. */
  workerFactory?: WorkerFactory;
}

/** EIP-1193 over plain fetch, used only to read the specifier contract. `url` may list several endpoints, comma-separated: a rationed or failing one is skipped. */
export function jsonRpcProvider(url: string) {
  let id = 0;
  const urls = url
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  return {
    async request({ method, params }: { method: string; params?: unknown[] }): Promise<unknown> {
      let last: unknown = null;
      for (const u of urls) {
        try {
          const res = await fetch(u, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: params ?? [] }),
          });
          const body = (await res.json().catch(() => ({ error: { message: `HTTP ${res.status}` } }))) as { result?: unknown; error?: { message?: string } };
          if (body.error) {
            last = new Error(body.error.message ?? "RPC error");
            if (!res.ok || /rate limit|limit exceeded|usage limit|too many|HTTP 5/i.test(body.error.message ?? "")) continue;
            throw last;
          }
          return body.result;
        } catch (e) {
          last = e;
        }
      }
      throw last ?? new Error("no RPC endpoint configured");
    },
  };
}

const defaultFactory = (platform: "web" | "extension"): WorkerFactory => async (init) => {
  if (platform === "web") {
    const { AnonRpcWorker } = await import("@anon-rpc/browser-harness");
    return new AnonRpcWorker(init as never) as unknown as HarnessWorker;
  }
  const { AnonRpcWorker } = await import("@anon-rpc/browser-extension-harness");
  return new AnonRpcWorker(init as never) as unknown as HarnessWorker;
};

/** How long the worker may take to load before calls through it fail instead of waiting. */
const START_TIMEOUT_MS = 20_000;

/**
 * Returns the AnonFetch the frozen interface expects. Calls made before the worker is ready are
 * queued by the harness. If the worker fails, calls reject: they never fall back to plain fetch.
 */
export function createAnonFetch(opts: CreateAnonFetchOptions): AnonFetch {
  const listeners = new Set<(s: AnonStatus) => void>();
  const onStatus = (l: (s: AnonStatus) => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  };
  const info = networkInfo(opts.network);
  let status: AnonStatus = info
    ? { network: opts.network, state: "connecting" }
    : { network: "off", state: "off", detail: "Private network is off" };
  const setStatus = (next: AnonStatus) => {
    status = next;
    for (const l of listeners) l(next);
  };

  if (!info) {
    const plain = globalThis.fetch.bind(globalThis);
    return {
      fetch: plain,
      isolated: () => plain,
      // Nothing is routed, so nothing goes through a worker. Callers label every request "direct".
      supportsAnyHttps: false,
      status: () => status,
      onStatus,
      close: () => undefined,
    };
  }

  const fail = (detail: string): AnonFetch => {
    setStatus({ network: opts.network, state: "failed", detail });
    const refuse = (async () => {
      throw new Error(detail);
    }) as unknown as typeof fetch;
    return { fetch: refuse, isolated: () => refuse, supportsAnyHttps: false, status: () => status, onStatus, close: () => undefined };
  };
  if (!opts.bootstrapRpcUrl) return fail(`No bootstrap RPC configured for chain ${info.chainId}`);
  if (opts.network === "tor" && !opts.torGateways?.length) return fail("Tor needs gateways in configuration");

  const factory = opts.workerFactory ?? defaultFactory(opts.platform);
  const workerPromise = factory({
    address: info.specifier,
    config: opts.network === "tor" ? { gateways: opts.torGateways } : undefined,
    iframeUrl: opts.iframeUrl,
    preExisting: { rpcProvider: jsonRpcProvider(opts.bootstrapRpcUrl) },
  });

  let anyHttps = false;
  let closed = false;
  let connected = false;
  const ready = workerPromise.then(async (worker) => {
    await worker.ready;
    connected = true;
    return worker;
  });
  let startTimer: ReturnType<typeof setTimeout>;
  const startDeadline = new Promise<never>((_, reject) => {
    startTimer = setTimeout(() => reject(new Error("The private network didn't start in this browser.")), START_TIMEOUT_MS);
  });
  const started = Promise.race([ready, startDeadline]).finally(() => clearTimeout(startTimer));
  void started.catch((e: unknown) => {
    if (!closed) setStatus({ network: opts.network, state: "failed", detail: e instanceof Error ? e.message : String(e) });
  });
  void ready
    .then(async (w) => {
      if (closed) return;
      setStatus({ network: opts.network, state: "ready", detail: info.label });
      if (!opts.probeUrl) return;
      try {
        const res = await w.fetch(opts.probeUrl, { method: "GET" });
        anyHttps = res.ok;
      } catch {
        anyHttps = false;
      }
      if (closed || status.state !== "ready") return;
      setStatus({
        network: opts.network,
        state: "ready",
        detail: `${info.label}: ${anyHttps ? "routes all requests" : "routes JSON-RPC only"}`,
      });
    })
    .catch(() => undefined);

  // Retry only when the worker confirms it could not find an exit, before the request was sent.
  const transient = (e: unknown) => /no ?tunnel|no exit|NoTunnelExit/i.test(e instanceof Error ? `${e.name} ${e.message}` : String(e));
  const routed = (isolationKey?: string): typeof fetch =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (closed) throw new Error("The private network is closed.");
      const worker = await (connected ? ready : started);
      if (closed) throw new Error("The private network is closed.");
      const anonInit = isolationKey ? { ...init, anonOptions: { isolationKey } } : init;
      let last: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await worker.fetch(input as string | URL | Request, anonInit);
          if (status.state === "failed" && !closed) {
            setStatus({ network: opts.network, state: "ready", detail: info.label });
          }
          return res;
        } catch (e) {
          last = e;
          if (!transient(e)) throw e;
          if (attempt < 2) await new Promise((ok) => setTimeout(ok, 1000 * (attempt + 1)));
        }
      }
      const detail = "No private-network exit is free right now. Try again shortly.";
      if (!closed) setStatus({ network: opts.network, state: "failed", detail });
      throw new Error(detail, { cause: last });
    }) as typeof fetch;

  return {
    fetch: routed(),
    isolated: (key: string) => routed(key),
    get supportsAnyHttps() {
      return anyHttps;
    },
    status: () => status,
    onStatus,
    close: () => {
      closed = true;
      void workerPromise.then((w) => w.close()).catch(() => undefined);
      setStatus({ network: opts.network, state: "failed", detail: "closed" });
    },
  };
}
