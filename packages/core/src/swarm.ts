// Swarm. Only padded ciphertext ever leaves the device.
//   upload:   device → apps/api POST /upload, signed by a key with WRITE on the folder → Bee → reference
//   download: Bee GET /bytes/<ref>, through Anon-RPC when the worker forwards any HTTPS request, otherwise direct,
//             and then the receipt says so ("direct" route).
//   folder:   "download whole folder" fetches every file, so the node can't tell which one you wanted.
// The signed-upload format lives here so the API verifies exactly what the client signs.

import { DriveError, type AnonFetch, type Address, type DownloadOptions, type Hex } from "@haven/types";
import { getAddress, isAddress, isHex, type LocalAccount, recoverMessageAddress, toHex } from "viem";

import { sha256 } from "./crypto";
import { PAD_BUCKETS } from "./padding";
import { ignoreSteps, type StepSink } from "./receipts";
import { anonCanReach } from "./transport";

// ---------------------------------------------------------------- signed upload

export const UPLOAD_HEADERS = {
  folder: "x-haven-folder",
  signer: "x-haven-signer",
  time: "x-haven-time",
  signature: "x-haven-signature",
} as const;

/** How far an upload's signed time may be from the API's clock. */
export const UPLOAD_WINDOW_SECONDS = 300;

/** Largest body /upload accepts: the top padding bucket. */
export const MAX_UPLOAD_BYTES = PAD_BUCKETS[PAD_BUCKETS.length - 1]!;

/** The EIP-191 message a writer signs for one upload. It names the folder and the exact body (its SHA-256). */
export function uploadMessage(p: { folder: Address; signer: Address; bodySha256: Hex; time: number }): string {
  return [
    "Haven upload v1",
    `folder: ${getAddress(p.folder)}`,
    `signer: ${getAddress(p.signer)}`,
    `sha256: ${p.bodySha256.toLowerCase()}`,
    `time: ${p.time}`,
  ].join("\n");
}

export interface UploadAuth {
  folder: Address;
  signer: Address;
  time: number;
  signature: Hex;
}

export async function signUpload(
  writer: LocalAccount,
  folder: Address,
  body: Uint8Array,
  time = Math.floor(Date.now() / 1000),
): Promise<UploadAuth> {
  const message = uploadMessage({ folder, signer: writer.address, bodySha256: toHex(sha256(body)), time });
  return { folder: getAddress(folder), signer: writer.address, time, signature: await writer.signMessage({ message }) };
}

export function uploadHeaders(auth: UploadAuth): Record<string, string> {
  return {
    [UPLOAD_HEADERS.folder]: auth.folder,
    [UPLOAD_HEADERS.signer]: auth.signer,
    [UPLOAD_HEADERS.time]: String(auth.time),
    [UPLOAD_HEADERS.signature]: auth.signature,
  };
}

/**
 * API side: checks the signature, the body hash and the time window. Throws NOT_AUTHORIZED. The API must ALSO check
 * that the signer holds WRITE on the folder now (DriveRegistry.wasAllowed at the current time).
 */
export async function verifyUpload(
  headers: { get(name: string): string | null },
  body: Uint8Array,
  now = Math.floor(Date.now() / 1000),
): Promise<UploadAuth> {
  const folder = headers.get(UPLOAD_HEADERS.folder) ?? "";
  const signer = headers.get(UPLOAD_HEADERS.signer) ?? "";
  const time = Number(headers.get(UPLOAD_HEADERS.time));
  const signature = headers.get(UPLOAD_HEADERS.signature) ?? "";
  if (!isAddress(folder) || !isAddress(signer) || !Number.isSafeInteger(time) || !isHex(signature)) {
    throw new DriveError("NOT_AUTHORIZED", "missing or malformed upload signature");
  }
  if (Math.abs(now - time) > UPLOAD_WINDOW_SECONDS) throw new DriveError("NOT_AUTHORIZED", "upload signature too old");
  if (body.length > MAX_UPLOAD_BYTES) throw new DriveError("TOO_LARGE", "upload too large");
  const message = uploadMessage({ folder, signer, bodySha256: toHex(sha256(body)), time });
  let recovered: Address;
  try {
    recovered = await recoverMessageAddress({ message, signature });
  } catch {
    throw new DriveError("NOT_AUTHORIZED", "unreadable upload signature");
  }
  if (getAddress(recovered) !== getAddress(signer)) throw new DriveError("NOT_AUTHORIZED", "upload signature mismatch");
  return { folder: getAddress(folder), signer: getAddress(signer), time, signature };
}

// ---------------------------------------------------------------- routing

export interface SwarmConfig {
  apiUrl: string;
  beeUrl: string;
  anon: AnonFetch;
  /** Used for direct calls when the private network can't carry generic HTTPS. Defaults to globalThis.fetch. */
  directFetch?: typeof fetch;
}

/** The fetch to use for API and Bee calls, and the route step that says how the call went. */
function httpsRoute(config: SwarmConfig, endpoint: string, label: string, isolationKey?: string, route?: DownloadOptions["route"]) {
  const status = config.anon.status();
  if (route !== "direct" && status.network !== "off" && config.anon.supportsAnyHttps && anonCanReach(endpoint)) {
    return {
      fetch: isolationKey ? config.anon.isolated(isolationKey) : config.anon.fetch,
      step: {
        kind: "route" as const,
        label,
        route: "anon" as const,
        network: status.network,
        ...(isolationKey ? { isolationKey } : {}),
      },
    };
  }
  return {
    // Called as route.fetch(...), so the browser's fetch must be bound: unbound, it throws "Illegal invocation" and
    // no request is sent at all.
    fetch: config.directFetch ?? globalThis.fetch.bind(globalThis),
    step: { kind: "route" as const, label, route: "direct" as const, network: status.network },
  };
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** A Bee reference as stored in haven.file: 0x + 64 hex (or 128 for an encrypted reference). */
export function normalizeRef(reference: string): Hex {
  const hex = reference.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}([0-9a-f]{64})?$/.test(hex)) throw new DriveError("UNKNOWN", "not a Swarm reference");
  return `0x${hex}`;
}

function httpError(status: number, label: string): DriveError {
  if (status === 401 || status === 403) return new DriveError("NOT_AUTHORIZED", `${label}: refused (${status})`);
  if (status === 404) return new DriveError("NOT_FOUND", `${label}: not found`);
  if (status === 413) return new DriveError("TOO_LARGE", `${label}: too large`);
  if (status === 429) return new DriveError("RATE_LIMITED", `${label}: rate limited`);
  return new DriveError("NETWORK", `${label}: HTTP ${status}`);
}

// ---------------------------------------------------------------- client calls

/** Uploads padded ciphertext through the API. The writer key must hold WRITE on the folder. */
export async function uploadEncrypted(
  config: SwarmConfig,
  writer: LocalAccount,
  folder: Address,
  padded: Uint8Array,
  step: StepSink = ignoreSteps,
  isolationKey?: string,
): Promise<Hex> {
  if (!(PAD_BUCKETS as readonly number[]).includes(padded.length)) {
    throw new DriveError("UNKNOWN", "only padded ciphertext may be uploaded");
  }
  const auth = await signUpload(writer, folder, padded);
  const route = httpsRoute(config, config.apiUrl, "Upload to Swarm (via API)", isolationKey);
  step(route.step);
  let response: Response;
  try {
    response = await route.fetch(`${trimSlash(config.apiUrl)}/upload`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", ...uploadHeaders(auth) },
      body: new Uint8Array(padded),
    });
  } catch (error) {
    throw new DriveError("NETWORK", `upload: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw httpError(response.status, "upload");
  const { reference } = (await response.json()) as { reference?: string };
  const ref = normalizeRef(reference ?? "");
  step({ kind: "swarm", label: "Encrypted file stored", ref, paddedBytes: padded.length, ok: true });
  return ref;
}

/** Enforce the limit while reading, including chunked responses and decompressed bytes. */
async function readPadded(response: Response): Promise<Uint8Array> {
  const invalid = () => new DriveError("UNKNOWN", "downloaded blob is not a padded Haven file");
  const length = response.headers.has("content-encoding") ? null : response.headers.get("content-length");
  const declared = length === null ? null : Number(length);
  if (!response.body) throw invalid();
  const reader = response.body.getReader();
  try {
    if (declared !== null && !PAD_BUCKETS.some((n) => n === declared)) throw invalid();
    let bytes = new Uint8Array(declared ?? PAD_BUCKETS[0]);
    let used = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const end = used + value.length;
      if (end > (declared ?? MAX_UPLOAD_BYTES)) throw new DriveError("TOO_LARGE", "Swarm response exceeds its size limit");
      if (end > bytes.length) {
        const grown = new Uint8Array(PAD_BUCKETS.find((n) => n >= end)!);
        grown.set(bytes);
        bytes = grown;
      }
      bytes.set(value, used);
      used = end;
    }
    if (used !== bytes.length) throw invalid();
    return bytes;
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/** Downloads one padded ciphertext from Bee. Refuses anything that isn't a padding-bucket size. */
export async function downloadEncrypted(
  config: SwarmConfig,
  ref: Hex,
  step: StepSink = ignoreSteps,
  isolationKey?: string,
  options?: DownloadOptions,
): Promise<Uint8Array> {
  const reference = normalizeRef(ref);
  const route = httpsRoute(config, config.beeUrl, "Download from Swarm", isolationKey, options?.route);
  const unavailable = () => new DriveError(route.step.route === "anon" ? "PRIVATE_DOWNLOAD_FAILED" : "STORAGE_UNAVAILABLE");
  step(route.step);
  let response: Response;
  try {
    response = await route.fetch(`${trimSlash(config.beeUrl)}/bytes/${reference.slice(2)}`, {
      credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
      // Bound direct fetches and stalled response bodies. The private transports have their own timeouts.
      ...(route.step.route === "direct" ? { signal: AbortSignal.timeout(60_000) } : {}),
    });
  } catch {
    throw unavailable();
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 404 || response.status === 410) throw new DriveError("STORAGE_MISSING");
    if (response.status >= 500 || response.status === 408) throw unavailable();
    throw httpError(response.status, "download");
  }
  let bytes: Uint8Array;
  try {
    bytes = await readPadded(response);
  } catch (error) {
    if (error instanceof DriveError) throw error;
    throw unavailable();
  }
  step({ kind: "swarm", label: "Encrypted file fetched", ref: reference, paddedBytes: bytes.length, ok: true });
  return bytes;
}

/** Apply backpressure until the consumer has finished with each encrypted file. */
export async function forEachFolderBlob(
  config: SwarmConfig,
  refs: readonly Hex[],
  consume: (ref: Hex, bytes: Uint8Array) => Promise<void> | void,
  onProgress?: (fraction: number) => void,
  step: StepSink = ignoreSteps,
  isolationKey?: string,
  concurrency = 3,
): Promise<void> {
  const unique = [...new Set(refs.map(normalizeRef))];
  let next = 0;
  let done = 0;
  let stopped = false;
  onProgress?.(unique.length === 0 ? 1 : 0);
  async function worker() {
    while (!stopped && next < unique.length) {
      const ref = unique[next++]!;
      try {
        const bytes = await downloadEncrypted(config, ref, step, isolationKey);
        if (stopped) return;
        await consume(ref, bytes);
        if (!stopped) onProgress?.(++done / unique.length);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  }
  const count = Math.min(3, unique.length, Math.max(1, Math.floor(concurrency) || 1));
  await Promise.all(Array.from({ length: count }, worker));
}

/** Compatibility helper for callers that explicitly need all ciphertext in memory. */
export async function downloadFolderBlobs(
  config: SwarmConfig,
  refs: readonly Hex[],
  onProgress?: (fraction: number) => void,
  step: StepSink = ignoreSteps,
  isolationKey?: string,
  concurrency = 3,
): Promise<Map<Hex, Uint8Array>> {
  const out = new Map<Hex, Uint8Array>();
  await forEachFolderBlob(config, refs, (ref, bytes) => { out.set(ref, bytes); }, onProgress, step, isolationKey, concurrency);
  return out;
}

// ---------------------------------------------------------------- server side (apps/api)

/** POST /bytes on a Bee node with a postage batch. Used by the API, never by clients (they hold no batch). */
export async function storeOnBee(
  beeUrl: string,
  postageBatchId: string,
  body: Uint8Array,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Hex> {
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(postageBatchId)) throw new DriveError("UNKNOWN", "bad postage batch id");
  const response = await fetchImpl(`${trimSlash(beeUrl)}/bytes`, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "swarm-postage-batch-id": postageBatchId.replace(/^0x/, ""),
    },
    // The bytes as they are: no copy, so a 16 MB upload doesn't need another 16 MB on a small server.
    body: body as Uint8Array<ArrayBuffer>,
  });
  if (response.status === 404) {
    throw new DriveError("NETWORK", "Swarm storage is unavailable for uploads. Try again later.");
  }
  if (!response.ok) throw httpError(response.status, "Bee upload");
  const { reference } = (await response.json()) as { reference?: string };
  return normalizeRef(reference ?? "");
}
