import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { serve } from "@hono/node-server";

import { createGateway } from "./gateway";

// apps/api/.env for local runs; on Fly the same names come from `fly secrets set`.
const envFile = resolve(dirname(fileURLToPath(import.meta.url)), "../.env");
if (process.env.API_MODE !== "gateway" && existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] !== "" && !process.env[m[1]!]) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

const port = Number(process.env.PORT);
if (!port) throw new Error("PORT is not set");
const hostname = process.env.HOST;
if (process.env.API_MODE === "gateway") {
  const app = createGateway(process.env);
  serve({ fetch: app.fetch, port, hostname }, () => console.log(`Haven read gateway on :${port}`));
} else {
  if (process.env.API_MODE && process.env.API_MODE !== "full") throw new Error("Unknown API_MODE");
  const { createApi, readEnv } = await import("./app");
  const env = readEnv(process.env);
  const { app, relayer, doorbellsOn } = createApi(env);
  const server = serve({ fetch: app.fetch, port, hostname }, () => console.log(`Haven API on :${port}, relayer ${relayer}`));
  if (doorbellsOn) {
    const { attachDoorbellProxy } = await import("./ws");
    attachDoorbellProxy(server as unknown as import("node:http").Server, env.BEE_URL);
  }
}
