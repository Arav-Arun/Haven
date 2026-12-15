import { stallWatch } from "@haven/core";
import { Hono } from "hono";
import { cors } from "hono/cors";

/** The longest one download may hold a place, however slowly it moves. */
const MAX_TRANSFER_MS = 15 * 60_000;

type Nodes = { BEE_URL?: string; BEE_READ_URLS?: string };

function readNodes(env: Nodes) {
  if (!env.BEE_URL) throw new Error("BEE_URL is required");
  const urls = [env.BEE_URL, ...(env.BEE_READ_URLS ?? "").split(",")].map((s) => s.trim()).filter(Boolean);
  const unique = new Set(urls.map((value) => {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
      throw new Error("Invalid Bee endpoint");
    }
    return url.href.replace(/\/+$/, "");
  }));
  if (!unique.size || unique.size > 4) throw new Error("Configure one to four Bee nodes");
  return [...unique];
}

/** No wallet, postage, upload or RPC routes. Only the operator chooses upstreams. */
export function createGateway(env: Nodes) {
  const app = new Hono();
  app.use("*", cors({ origin: "*", allowMethods: ["GET", "HEAD"], exposeHeaders: ["content-length"] }));
  app.get("/health", (c) => c.json({ ok: true }));
  attachReads(app, env);
  return app;
}

export function attachReads(app: Hono, env: Nodes) {
  const nodes = readNodes(env);
  let next = 0;
  let active = 0;

  app.get("/bytes/:ref", async (c) => {
    const ref = c.req.param("ref");
    if (!/^[0-9a-f]{64}([0-9a-f]{64})?$/i.test(ref)) return c.notFound();
    if (active >= 64) return c.body(null, 503, { "Retry-After": "2" });
    const start = next;
    next = (next + 1) % nodes.length;
    const method = c.req.method === "HEAD" ? "HEAD" : "GET";
    const client = c.req.raw.signal;
    let missing = 0;
    let released = false;
    active++;
    let watch: ReturnType<typeof stallWatch> | undefined;
    const release = () => {
      if (released) return;
      released = true;
      watch?.stop();
      active--;
    };
    for (let i = 0; i < nodes.length && !client.aborted; i++) {
      const url = nodes[(start + i) % nodes.length]!;
      const attempt = new AbortController();
      const ended = new AbortController();
      const signal = AbortSignal.any([client, ended.signal, AbortSignal.timeout(MAX_TRANSFER_MS)]);
      const timer = setTimeout(() => attempt.abort(), nodes.length > 1 ? 12_000 : 60_000);
      let response: Response;
      try {
        response = await fetch(`${url}/bytes/${ref}`, {
          method, signal: AbortSignal.any([attempt.signal, signal]), redirect: "error",
        });
      } catch {
        continue;
      } finally {
        clearTimeout(timer);
      }
      if (response.status !== 200 || (method === "GET" && !response.body)) {
        if (response.status === 404) missing++;
        await response.body?.cancel().catch(() => {});
        continue;
      }
      const headers = new Headers({
        "content-type": "application/octet-stream",
        "x-content-type-options": "nosniff",
        "cache-control": "public, max-age=31536000, immutable",
      });
      const length = response.headers.get("content-length");
      if (length && !response.headers.has("content-encoding")) headers.set("content-length", length);
      if (method === "HEAD") {
        release();
        return new Response(null, { headers });
      }
      // Once bytes reach the browser, never splice another node's body into this response. A slow connection gets the
      // time it needs; one that stops taking data gives its place back.
      const reader = response.body!.getReader();
      const moving = (watch = stallWatch());
      moving.signal.addEventListener("abort", () => ended.abort(), { once: true });
      signal.addEventListener("abort", release, { once: true });
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { value, done } = await reader.read();
            if (!done) {
              moving.alive();
              return controller.enqueue(value);
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
          release();
        },
        cancel(reason) {
          release();
          return reader.cancel(reason);
        },
      }), { headers });
    }
    release();
    return c.body(null, missing === nodes.length ? 404 : 503, { "cache-control": "no-store" });
  });
}
