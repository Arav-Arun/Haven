import { afterEach, describe, expect, it, vi } from "vitest";
import { createGateway } from "../src/gateway";

const path = "/bytes/" + "ab".repeat(32);
const nodes = { BEE_URL: "http://first", BEE_READ_URLS: "http://second" };
afterEach(() => vi.unstubAllGlobals());

describe("read replicas", () => {
  it("serves only health and valid reads without relayer credentials", async () => {
    const app = createGateway(nodes);
    expect((await app.request("/health")).status).toBe(200);
    for (const route of ["/upload", "/config", "/arkiv-rpc", "/bytes/no", "/stamps"]) {
      expect((await app.request(route)).status).toBe(404);
    }
    expect((await app.request(path, { method: "POST" })).status).toBe(404);
    expect(() => createGateway({ BEE_URL: "file:///tmp" })).toThrow();
  });

  it("rotates nodes, strips credentials, and retries missing content before streaming", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response("ciphertext", { headers: { "set-cookie": "private" } }))
      .mockResolvedValueOnce(new Response(null));
    vi.stubGlobal("fetch", fetcher);
    const app = createGateway(nodes);
    const response = await app.request(path, { headers: { authorization: "secret" } });
    expect(await response.text()).toBe("ciphertext");
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(fetcher.mock.calls[0]![1]).not.toHaveProperty("headers");
    expect((await app.request(path, { method: "HEAD" })).body).toBeNull();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["http://first" + path, "http://second" + path, "http://second" + path]);
    expect(fetcher.mock.calls[2]![1].method).toBe("HEAD");
  });

  it("bounds open streams and returns a slot on cancellation", async () => {
    const fetcher = vi.fn(async () => new Response(new ReadableStream()));
    vi.stubGlobal("fetch", fetcher);
    const app = createGateway(nodes);
    const open = await Promise.all(Array.from({ length: 64 }, () => app.request(path)));
    expect((await app.request(path)).status).toBe(503);
    expect(fetcher).toHaveBeenCalledTimes(64);
    await open.pop()!.body!.cancel();
    const next = await app.request(path);
    expect(next.status).toBe(200);
    await Promise.all([...open, next].map((r) => r.body!.cancel()));
  });

  it("frees a slot once a download stops moving, however long a slow one takes", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", async (_: string, init: RequestInit) =>
        new Response(new ReadableStream({
          start: (c) => init.signal!.addEventListener("abort", () => c.error(new Error("aborted"))),
          pull: (c) => c.enqueue(new Uint8Array(1)),
        }, { highWaterMark: 0 })));
      const app = createGateway(nodes);
      const reader = (await app.request(path)).body!.getReader();
      for (let i = 0; i < 5; i++) {
        expect((await reader.read()).done).toBe(false);
        await vi.advanceTimersByTimeAsync(45_000);
      }
      const rest = await Promise.all(Array.from({ length: 63 }, () => app.request(path)));
      expect((await app.request(path)).status).toBe(503);
      await vi.advanceTimersByTimeAsync(61_000); // nobody reads any of them
      expect((await app.request(path)).status).toBe(200);
      await Promise.allSettled(rest.map((r) => r.body!.cancel()));
    } finally {
      vi.useRealTimers();
    }
  });

  it("distinguishes outages from unanimous misses and never returns upstream errors", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async () => new Response("private", { status: 404 }));
    vi.stubGlobal("fetch", fetcher);
    const app = createGateway(nodes);
    expect((await app.request(path)).status).toBe(503);
    const miss = await app.request(path);
    expect(miss.status).toBe(404);
    expect(await miss.text()).toBe("");
  });
});
