import { toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { expect, it } from "vitest";

import { haven } from "../src/addresses";
import { createDriveClient } from "../src/client";
import { memoryStore, passthroughAnon } from "../src/transport";

it("refreshes the tip at sign-in and retries a failed lookup without losing the signature checks", async () => {
  const head = BigInt(haven.driveRegistryImplBlock!) + 110_000n;
  let current = head;
  const ranges: bigint[] = [];
  let fail = false;
  const anon = passthroughAnon(async (_, init) => {
    const body = JSON.parse(String(init?.body));
    if (Array.isArray(body)) {
      expect(body).toHaveLength(3);
      return Response.json(body.map(({ id, params }) => {
        ranges.push(BigInt(params[0].fromBlock));
        return { id, result: [] };
      }).reverse());
    }
    const { id, method, params } = body;
    if (method === "eth_blockNumber") return Response.json({ id, result: toHex(current) });
    if (method === "eth_getCode") return Response.json({ id, result: "0x" });
    if (method !== "eth_getLogs") throw new Error("Unexpected method");
    ranges.push(BigInt(params[0].fromBlock));
    if (fail) return Response.json({ id, error: { code: 4444, message: "pruned history unavailable" } });
    return Response.json({ id, result: [] });
  });
  const url = "https://test.example";
  const client = createDriveClient({
    appOrigin: url, apiUrl: url, beeUrl: url, sepoliaRpcUrl: url,
    arkivRpcUrl: url, arkivAccessKey: "test", anon, storage: memoryStore(), demoMode: false,
  });
  const wallet = privateKeyToAccount(generatePrivateKey());
  const address = wallet.address;
  expect(await client.needsSecondSignature(address)).toBe(true);
  expect(ranges).toHaveLength(3);
  const signature = await wallet.signMessage({ message: client.signInMessage(address) });
  const source = { kind: "wallet" as const, address, signatures: [signature, signature] };
  current = head - 13n;
  await expect(client.signIn(source)).rejects.toMatchObject({ code: "NETWORK" });
  expect(ranges).toHaveLength(3);
  current = head;
  fail = true;
  await expect(client.signIn(source)).rejects.toMatchObject({ code: "NETWORK" });
  expect(await client.restore()).toBeNull();
  fail = false;
  await expect(client.signIn({ ...source, signatures: [signature] })).rejects.toThrow("2 signature");
  await expect(client.signIn(source)).resolves.toMatchObject({ wallet: address, ensName: null });
  expect(ranges.slice(3)).toEqual([head - 12n, head - 12n, head - 12n]);
});
