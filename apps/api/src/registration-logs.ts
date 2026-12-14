import { driveRegistryAbi, haven, missingLogHistory, LOG_PAGE_BLOCKS, REGISTRATION_BATCH_SIZE, REORG_MARGIN } from "@haven/core";
import { DriveError } from "@haven/types";
import { toEventSelector } from "viem";

const event = driveRegistryAbi.find((item) => item.type === "event" && item.name === "LabelRegistered");
const topic = event?.type === "event" ? toEventSelector(event) : null;
const MAX_PAGES = 32;
const MAX_PAGE_BYTES = 256 * 1024;
const PAGE_TTL_MS = 60_000;
const isBlock = (value: unknown): value is string => typeof value === "string" && /^0x[0-9a-f]{1,16}$/.test(value);

export interface RpcCall {
  method?: string;
  id?: unknown;
  params?: unknown;
  jsonrpc?: string;
}

interface Reply {
  status: number;
  text: string;
}

/** Share only exact public requests. Extra filters, folder addresses and relative block tags bypass this path. */
function publicRead(call: RpcCall, head: bigint) {
  if (call.jsonrpc !== "2.0" || (typeof call.id !== "number" && typeof call.id !== "string")) return;
  if (call.method === "eth_blockNumber" && (call.params === undefined || (Array.isArray(call.params) && !call.params.length))) {
    return { key: "head", cacheable: false };
  }
  if (call.method !== "eth_getLogs" || !topic || !haven.appRegistry) return;
  if (!Array.isArray(call.params) || call.params.length !== 1) return;
  const [filter] = call.params;
  if (!filter || Object.keys(filter).length !== 4 || filter.address !== haven.appRegistry) return;
  if (!Array.isArray(filter.topics) || filter.topics.length !== 1 || filter.topics[0] !== topic) return;
  const { fromBlock, toBlock } = filter;
  if (!isBlock(fromBlock) || !isBlock(toBlock)) return;
  const start = BigInt(fromBlock);
  const end = BigInt(toBlock);
  const first = BigInt(haven.driveRegistryImplBlock ?? 0);
  if (start < first || (start - first) % LOG_PAGE_BLOCKS !== 0n || end < start || end > head || end - start >= LOG_PAGE_BLOCKS) return;
  return { key: `${fromBlock}:${toBlock}`, cacheable: end - start === LOG_PAGE_BLOCKS - 1n && end + REORG_MARGIN < head };
}

/** Coalesce simultaneous public reads. Reuse completed pages only behind the reorg margin.
 * Keep the caller's JSON-RPC id out of both the stored data and subsequent replies. */
export function registrationLogs() {
  type Payload = { field: "result" | "error"; json: string };
  const pages = new Map<string, { expires: number; data: Promise<Payload> }>();
  let observedHead = 0n;
  type Forward = (request: RpcCall | RpcCall[]) => Promise<Reply>;

  // Share a single bounded retry across all waiters when the archive is briefly unavailable.
  // Never repeat writes, private reads, rate limits or invalid queries here.
  const fetchPublic = async (call: RpcCall, forward: Forward): Promise<Payload> => {
    for (let attempt = 0; ; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 350));
      const { status, text } = await forward(call);
      if (!attempt && (status >= 500 || (status === 200 && call.method === "eth_getLogs" && missingLogHistory(text)))) continue;
      if (status !== 200) throw new DriveError("NETWORK", "Registration history unavailable");
      let reply;
      try {
        reply = JSON.parse(text);
      } catch {
        throw new DriveError("NETWORK", "Invalid Sepolia response");
      }
      if (reply?.id !== call.id || reply.jsonrpc !== "2.0") throw new DriveError("NETWORK", "Invalid Sepolia response");
      if (reply.error) return { field: "error", json: JSON.stringify(reply.error) };
      if (call.method === "eth_blockNumber" && isBlock(reply.result)) {
        observedHead = BigInt(reply.result);
      } else if (call.method === "eth_blockNumber" || !Array.isArray(reply.result)) {
        throw new DriveError("NETWORK", "Invalid Sepolia result");
      }
      return { field: "result", json: JSON.stringify(reply.result) };
    }
  };

  const single = async (call: RpcCall, forward: Forward): Promise<Reply> => {
    const read = publicRead(call, observedHead);
    if (!read) return forward(call);
    let entry = pages.get(read.key);
    if (!entry || entry.expires <= Date.now()) {
      const data = fetchPublic(call, forward);
      if (pages.size >= MAX_PAGES) pages.delete(pages.keys().next().value!);
      entry = { expires: Date.now() + PAGE_TTL_MS, data };
      pages.set(read.key, entry);
    }
    let keep = false;
    try {
      const { field, json } = await entry.data;
      keep = read.cacheable && field === "result" && Buffer.byteLength(json) <= MAX_PAGE_BYTES;
      return { status: 200, text: `{"jsonrpc":"2.0","id":${JSON.stringify(call.id)},"${field}":${json}}` };
    } finally {
      if (!keep && pages.get(read.key) === entry) pages.delete(read.key);
    }
  };

  return async (request: RpcCall | RpcCall[], forward: Forward): Promise<Reply> => {
    if (!Array.isArray(request)) return single(request, forward);
    // Never split arbitrary batches or writes. Only the small, public name scan may fan out.
    if (request.length > REGISTRATION_BATCH_SIZE ||
        !request.every((call) => call.method === "eth_getLogs" && publicRead(call, observedHead))) {
      return forward(request);
    }
    const replies = await Promise.all(request.map((call) => single(call, forward)));
    return { status: 200, text: `[${replies.map(({ text }) => text).join(",")}]` };
  };
}
