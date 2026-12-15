import { compressKey, doorbellTopic, driveRegistryAbi, haven, keyLogTypedData, MAX_UPLOAD_BYTES, mineGsocKey, NONE, sealDoorbell, sha256, signRing, solveRoomPow, signUpload, uploadHeaders, ZK_ARTIFACTS, zkIdentity, zkJoinTypedData } from "@haven/core";
import { encodeFunctionData, pad, toHex, toEventSelector } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it, vi } from "vitest";

import { createApi, readEnv } from "../src/app";
import { registrationLogs, type RpcCall } from "../src/registration-logs";

// Requests that are refused before any network call. Nothing here reaches Sepolia, Arkiv or Bee
// (the URLs point at a closed local port).
const relayerKey = generatePrivateKey();
const testEnv = readEnv({
  SEPOLIA_RPC_URL: "http://127.0.0.1:9",
  RELAYER_PRIVATE_KEY: relayerKey,
  ARKIV_RPC_URL: "http://127.0.0.1:9",
  ARKIV_ACCESS_KEY: "test-only",
  BEE_URL: "http://127.0.0.1:9",
  POSTAGE_BATCH_ID: "00".repeat(32),
  ROOM_POW_DIFFICULTY: "16",
  DRIP_SEPOLIA_WEI: "1",
  DRIP_ARKIV_WEI: "1",
  DRIP_BATCH_SECONDS: "600",
});
const api = createApi(testEnv);
afterAll(() => api.close());

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  api.app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("api", () => {
  it("shares only public registration pages, retries pruned history and preserves each RPC id", async () => {
    const gateway = createApi({ ...testEnv, SEPOLIA_LOGS_RPC_URL: "https://pruned.example,https://archive.example" });
    const first = haven.driveRegistryImplBlock!;
    const filter = {
      address: haven.appRegistry,
      topics: [toEventSelector("LabelRegistered(uint256,bytes32,string,address,uint64,address)")],
      fromBlock: toHex(first),
      toBlock: toHex(first + 49_999),
    };
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (target, init) => {
      const { id, method } = JSON.parse(String(init?.body));
      if (String(target).includes("pruned.example")) {
        return Response.json({ jsonrpc: "2.0", id, error: { code: 4444, message: "pruned history unavailable" } });
      }
      return Response.json({ jsonrpc: "2.0", id, result: method === "eth_blockNumber" ? toHex(first + 120_000) : [] });
    });
    const rpc = async (id: number, method: string, params: unknown[]) => {
      const res = await gateway.app.request("/sepolia-rpc", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      return res.json();
    };
    try {
      const heads = await Promise.all(Array.from({ length: 100 }, (_, id) => rpc(id, "eth_blockNumber", [])));
      expect(upstream).toHaveBeenCalledTimes(1);
      heads.forEach((reply, id) => expect(reply).toMatchObject({ id, result: toHex(first + 120_000) }));
      await rpc(100, "eth_blockNumber", []);
      expect(upstream).toHaveBeenCalledTimes(2);
      upstream.mockClear();
      const replies = await Promise.all(Array.from({ length: 100 }, (_, id) => rpc(id, "eth_getLogs", [filter])));
      replies.forEach((reply, id) => expect(reply).toEqual({ jsonrpc: "2.0", id, result: [] }));
      expect(upstream).toHaveBeenCalledTimes(2);
      await rpc(101, "eth_getLogs", [filter]);
      expect(upstream).toHaveBeenCalledTimes(2);
      for (const change of [{ address: haven.roomsRegistry }, { toBlock: "latest" }, { topics: [...filter.topics, null] }]) {
        await rpc(102, "eth_getLogs", [{ ...filter, ...change }]);
        await rpc(103, "eth_getLogs", [{ ...filter, ...change }]);
      }
      expect(upstream).toHaveBeenCalledTimes(14);
    } finally {
      upstream.mockRestore();
      gateway.close();
    }
  });

  it("shares a single retry after an upstream service failure", async () => {
    const read = registrationLogs();
    const forward = vi.fn(async () => ({ status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 0, result: "0x10" }) }))
      .mockResolvedValueOnce({ status: 503, text: "unavailable" });
    const replies = await Promise.all(Array.from({ length: 100 }, (_, id) =>
      read({ jsonrpc: "2.0", id, method: "eth_blockNumber" }, forward)));
    expect(forward).toHaveBeenCalledTimes(2);
    replies.forEach(({ text }, id) => expect(JSON.parse(text)).toEqual({ jsonrpc: "2.0", id, result: "0x10" }));
  });

  it("caches only successful historical pages and keeps partial, failed and mixed batches fresh", async () => {
    const read = registrationLogs();
    const first = haven.driveRegistryImplBlock!;
    const head = first + 100_006;
    const log = (id: number, start: number, end: number): RpcCall => ({
      jsonrpc: "2.0", id, method: "eth_getLogs",
      params: [{
        address: haven.appRegistry, fromBlock: toHex(start), toBlock: toHex(end),
        topics: [toEventSelector("LabelRegistered(uint256,bytes32,string,address,uint64,address)")],
      }],
    });
    const batch = [log(1, first, first + 49_999), log(2, first + 50_000, first + 99_999), log(3, first + 100_000, head)];
    let fail = true;
    const forward = vi.fn(async (call: RpcCall | RpcCall[]) => {
      if (Array.isArray(call)) return { status: 200, text: "[]" };
      const data = call.method === "eth_blockNumber" ? { result: toHex(head) }
        : fail ? { error: { code: -32000, message: "temporarily unavailable" } } : { result: [] };
      return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: call.id, ...data }) };
    });
    await read({ jsonrpc: "2.0", id: 0, method: "eth_blockNumber" }, forward);
    expect(JSON.parse((await read(batch[0]!, forward)).text).error.code).toBe(-32000);
    fail = false;
    forward.mockClear();
    const result = await read(batch, forward);
    expect(JSON.parse(result.text)).toEqual(batch.map(({ id }) => ({ id, jsonrpc: "2.0", result: [] })));
    expect(forward).toHaveBeenCalledTimes(3);
    forward.mockClear();
    await read(batch, forward);
    expect(forward.mock.calls.map(([call]) => call)).toEqual(batch.slice(1));
    const mixed = [batch[0]!, { jsonrpc: "2.0", id: 4, method: "eth_sendRawTransaction" }];
    await read(mixed, forward);
    expect(forward).toHaveBeenLastCalledWith(mixed);
  });

  it("refuses to start with a missing setting", () => {
    expect(() => readEnv({})).toThrow(/is not set/);
  });

  it("serves its public config and health", async () => {
    const res = await api.app.request("/config");
    expect(await res.json()).toEqual({ driveRegistryV2Impl: haven.driveRegistryV2Impl, relayer: privateKeyToAccount(relayerKey).address, roomPowDifficulty: 16, dripBatchSeconds: 600, doorbell: null });
    expect((await api.app.request("/health")).status).toBe(200);
  });

  it("refuses unsigned claims, rooms without proof of work, and drips for malformed addresses", async () => {
    expect((await post("/claim", { label: "alice" })).status).toBe(403);
    expect((await post("/room", { roomKey: privateKeyToAccount(generatePrivateKey()).address, nonce: 1 })).status).toBe(403);
    expect((await post("/drip", { address: "0x1", registry: "0x2" })).status).toBe(403);
  });

  it("forwards only allowlisted Arkiv methods", async () => {
    const res = await post("/arkiv-rpc", { jsonrpc: "2.0", id: 1, method: "debug_traceTransaction", params: [] });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOT_AUTHORIZED");
  });

  it("calls an unreadable request the caller's mistake", async () => {
    for (const path of ["/keylog", "/claim", "/room", "/drip", "/sepolia-rpc", "/arkiv-rpc", "/zk/join", "/zk/file"]) {
      for (const body of ["{not json", "null", "7"]) {
        const res = await api.app.request(path, { method: "POST", body });
        expect(res.status, `${path} ${body}`).toBe(400);
      }
    }
  });

  it("answers 503 for an outage, and never repeats a provider's address or key", async () => {
    const down = createApi({ ...testEnv, SEPOLIA_RPC_URL: "http://127.0.0.1:9/secret-key" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const member = privateKeyToAccount(generatePrivateKey());
      const folder = member.address;
      const commitment = zkIdentity(generatePrivateKey(), folder).commitment.toString();
      const sig = await member.signTypedData(zkJoinTypedData({ folder, member: folder, commitment }));
      const requests: [string, unknown][] = [
        ["/arkiv-rpc", { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }],
        ["/sepolia-rpc", { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }],
      ];
      for (const [path, body] of requests) {
        const res = await down.app.request(path, { method: "POST", body: JSON.stringify(body) });
        const text = await res.text();
        expect(res.status, path).toBe(503);
        expect(text).not.toMatch(/127\.0\.0\.1|secret-key|test-only/);
      }
      const join = await down.app.request("/zk/join", { method: "POST", body: JSON.stringify({ folder, member: folder, commitment, sig }) });
      expect(await join.text()).not.toMatch(/127\.0\.0\.1|secret-key/);
    } finally {
      logged.mockRestore();
      down.close();
    }
  });

  it("stops reading an upload past the size limit, declared or not", async () => {
    const tooBig = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    const res = await api.app.request("/upload", { method: "POST", body: tooBig });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("TOO_LARGE");
  });

  it("answers 503, not a crash, when the storage node is unreachable", async () => {
    const res = await api.app.request(`/bytes/${"ab".repeat(32)}`);
    expect(res.status).toBe(503);
  });

  it("refuses uploads without a valid signature", async () => {
    const res = await api.app.request("/upload", { method: "POST", body: new Uint8Array(65536) });
    expect(res.status).toBe(403);
  });

  it("refuses a signed upload when the folder cannot be verified", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    const body = new Uint8Array(65536);
    const auth = await signUpload(account, account.address, body);
    const res = await api.app.request("/upload", { method: "POST", body, headers: uploadHeaders(auth) });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "NOT_AUTHORIZED", message: "not a Haven registry" } });
  });

  it("rejects oversized JSON-RPC payloads before forwarding them", async () => {
    const body = { method: "eth_call", params: ["0".repeat(1024 * 1024)] };
    expect((await post("/sepolia-rpc", body)).status).toBe(413);
    expect((await post("/arkiv-rpc", body)).status).toBe(413);
  });

  it("refuses malformed key-log entries before touching the network", async () => {
    const entry = { ensName: "Alice.haven.eth", seq: 0, kind: "publish", spendingPublicKey: "0x02", devicePublicKey: "none", prevEntryKey: "none" };
    expect((await post("/keylog", { type: "entry", entry, sig: "0x00" })).status).toBe(403); // not a normalized name
    expect((await post("/keylog", { type: "entry", entry: { ...entry, ensName: "alice.haven.eth" }, sig: "0x00" })).status).toBe(403); // bad signature
    expect((await post("/keylog", { type: "nonsense" })).status).toBe(403);
  });

  it("lets a room be asked for again after an outage, and sends its first gas once", async () => {
    const down = createApi({ ...testEnv, ARKIV_RPC_URL: "http://arkiv.test" });
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (target, init) => {
      if (!String(target instanceof Request ? target.url : target).includes("arkiv.test")) throw new TypeError("fetch failed");
      const { id } = JSON.parse(String(init?.body));
      return Response.json({ jsonrpc: "2.0", id, error: { code: -32000, message: "unavailable" } });
    });
    const toArkiv = () => upstream.mock.calls.filter(([target]) => String(target instanceof Request ? target.url : target).includes("arkiv.test")).length;
    const roomKey = privateKeyToAccount(generatePrivateKey()).address;
    const ask = async () => (await down.app.request("/room", { method: "POST", body: JSON.stringify({ roomKey, nonce: await solveRoomPow(roomKey, 16) }) })).status;
    try {
      expect(await ask()).toBe(503);
      expect(toArkiv()).toBeGreaterThan(0);
      upstream.mockClear();
      expect(await ask()).toBe(503); // not 429: nothing was sent, so the first try didn't count
      expect(toArkiv()).toBe(0);
    } finally {
      upstream.mockRestore();
      down.close();
    }
  }, 20_000);

  it("doesn't let requests signed by someone else use up a name's key-log entries", async () => {
    const owner = privateKeyToAccount(generatePrivateKey());
    const stranger = privateKeyToAccount(generatePrivateKey());
    const driveOwner = encodeFunctionData({ abi: driveRegistryAbi, functionName: "driveOwner" });
    const gateway = createApi({ ...testEnv, ARKIV_RPC_URL: "http://arkiv.test" });
    let readLog = false;
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (target, init) => {
      const { id, params } = JSON.parse(String(init?.body));
      if (String(target instanceof Request ? target.url : target).includes("arkiv.test")) {
        readLog = true;
        throw new TypeError("fetch failed");
      }
      return Response.json({ jsonrpc: "2.0", id, result: pad(params[0].data === driveOwner ? owner.address : haven.appRegistry!) });
    });
    const publish = async (signer: typeof owner) => {
      const entry = { ensName: "alice.haven.eth", seq: 0, kind: "publish" as const, spendingPublicKey: compressKey(owner.publicKey), devicePublicKey: NONE, prevEntryKey: NONE };
      const sig = await signer.signTypedData(keyLogTypedData(entry));
      return gateway.app.request("/keylog", { method: "POST", body: JSON.stringify({ type: "entry", entry, sig }) });
    };
    try {
      for (let i = 0; i < 31; i++) expect((await publish(stranger)).status).toBe(403);
      expect(readLog).toBe(false);
      const accepted = await publish(owner);
      expect(accepted.status).toBe(503);
      expect(await accepted.text()).not.toContain("arkiv.test");
      expect(readLog).toBe(true); // accepted as the owner's, and on to the log itself
    } finally {
      upstream.mockRestore();
      gateway.close();
    }
  });

  it("has doorbells off when DOORBELL_PROXIMITY is empty, and refuses forged rings when on", async () => {
    expect((await post("/doorbell", {})).status).toBe(404);
    const on = createApi(
      readEnv({
        SEPOLIA_RPC_URL: "http://127.0.0.1:9",
        RELAYER_PRIVATE_KEY: relayerKey,
        ARKIV_RPC_URL: "http://127.0.0.1:9",
        ARKIV_ACCESS_KEY: "test-only",
        BEE_URL: "http://127.0.0.1:9",
        POSTAGE_BATCH_ID: "00".repeat(32),
        ROOM_POW_DIFFICULTY: "16",
        DRIP_SEPOLIA_WEI: "1",
        DRIP_ARKIV_WEI: "1",
        DRIP_BATCH_SECONDS: "600",
        DOORBELL_PROXIMITY: "4",
      }),
    );
    try {
      const topic = doorbellTopic(new Uint8Array(32).fill(7), "0x1111111111111111111111111111111111111111");
      const key = mineGsocKey(topic, { overlay: `0x${"ab".repeat(32)}`, proximity: 4 });
      const ring = await signRing(key, await sealDoorbell(topic, key.address, { type: "file", arkivKey: `0x${"cd".repeat(32)}` }));
      const forged = { ...ring, owner: privateKeyToAccount(generatePrivateKey()).address };
      const res = await on.app.request("/doorbell", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(forged) });
      expect(res.status).toBe(403);
      const tooLong = { ...ring, data: `${ring.data}00` };
      expect((await on.app.request("/doorbell", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(tooLong) })).status).toBe(403);
      // (Bee isn't reachable from tests, so /config still reports doorbells as off)
      expect(((await (await on.app.request("/config")).json()) as { doorbell: unknown }).doorbell).toBeNull();
    } finally {
      on.close();
    }
  });

  it("allows any origin (no cookies anywhere)", async () => {
    const res = await api.app.request("/config", { headers: { origin: "chrome-extension://abc" } });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("swarm gateway", () => {
  it("refuses anything that isn't a Swarm reference", async () => {
    expect((await api.app.request("/bytes/not-a-ref")).status).toBe(404);
    expect((await api.app.request("/bytes/../../stamps")).status).toBe(404);
  });
});

describe("anonymous writes (add-on Z1)", () => {
  const folder = "0x1111111111111111111111111111111111111111";

  it("serves the pinned proving files and nothing else", async () => {
    for (const a of Object.values(ZK_ARTIFACTS)) {
      const res = await api.app.request(a.path);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("immutable");
      expect(toHex(sha256(new Uint8Array(await res.arrayBuffer())))).toBe(a.sha256);
    }
    expect((await api.app.request("/zk/semaphore-6.zkey")).status).toBe(404);
    expect((await api.app.request("/zk/..%2Fpackage.json")).status).toBe(404);
  });

  it("refuses malformed or unsigned joins before touching the network", async () => {
    const member = privateKeyToAccount(generatePrivateKey());
    const commitment = zkIdentity(generatePrivateKey(), folder).commitment.toString();
    expect((await post("/zk/join", { folder, member: member.address, commitment: "0", sig: "0x00" })).status).toBe(403);
    // signed by someone else
    const other = privateKeyToAccount(generatePrivateKey());
    const sig = await other.signTypedData(zkJoinTypedData({ folder, member: member.address, commitment }));
    const res = await post("/zk/join", { folder, member: member.address, commitment, sig });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/not signed by the member/);
  });

  it("refuses uploads and entries without a well-formed proof", async () => {
    expect((await api.app.request("/zk/upload", { method: "POST", body: new Uint8Array(65536) })).status).toBe(403);
    const stale = { "x-haven-folder": folder, "x-haven-time": "1", "x-haven-zk-proof": "0x00" };
    expect((await api.app.request("/zk/upload", { method: "POST", headers: stale, body: new Uint8Array(65536) })).status).toBe(403);
    const entry = { folder, fileId: "00".repeat(16), version: 1, epoch: 0, swarmRef: `0x${"ab".repeat(32)}`, meta: "0x00", proof: "0x00" };
    expect((await post("/zk/file", entry)).status).toBe(403);
    expect((await post("/zk/file", { ...entry, fileId: "../x" })).status).toBe(403);
  });

  it("sends Arkiv calls to the fallback when the keyed endpoint can't answer, but never sends a write twice", async () => {
    const urlOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const stub = (status: number, body: string) =>
      new Promise<Server>((ok) => {
        const server = createServer((_, res) => res.writeHead(status, { "content-type": "application/json" }).end(body));
        server.listen(0, "127.0.0.1", () => ok(server));
      });
    const exhausted = await stub(429, '{"error":"QUOTA_EXCEEDED"}');
    const broken = await stub(502, "bad gateway");
    const fallback = await stub(200, '{"jsonrpc":"2.0","id":1,"result":"0x76edaf"}');
    const ask = async (arkivUrl: string, method: string) => {
      const gateway = createApi({ ...testEnv, ARKIV_RPC_URL: arkivUrl, ARKIV_FALLBACK_RPC_URL: urlOf(fallback) });
      try {
        const res = await gateway.app.request("/arkiv-rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }) });
        return res.status;
      } finally {
        gateway.close();
      }
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const endpoint of [urlOf(exhausted), urlOf(broken), "http://127.0.0.1:9"]) {
        expect(await ask(endpoint, "eth_chainId"), endpoint).toBe(200);
      }
      // 429 means it was refused, so it's safe to send elsewhere. After anything else it may have gone through.
      expect(await ask(urlOf(exhausted), "eth_sendRawTransaction")).toBe(200);
      expect(await ask(urlOf(broken), "eth_sendRawTransaction")).toBe(502);
      expect(await ask("http://127.0.0.1:9", "eth_sendRawTransaction")).toBe(503);
    } finally {
      logged.mockRestore();
      for (const server of [exhausted, broken, fallback]) server.close();
    }
  });
});
