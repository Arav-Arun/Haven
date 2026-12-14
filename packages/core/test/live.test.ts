import { afterEach, expect, it, vi } from "vitest";
import type { ClientCore } from "../src/client/core";
import { subscribe } from "../src/client/live";

const folder = "0x1111111111111111111111111111111111111111";
const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../src/client/holdings", () => ({ holding: async () => ({ address: folder }) }));
vi.mock("../src/client/folder-state", () => ({ readFolder: read }));

class Socket {
  static connections: Socket[] = [];
  onopen?: () => void;
  onclose?: () => void;
  close = vi.fn();
  constructor() { Socket.connections.push(this); }
}

function watch() {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  read.mockResolvedValue({
    reading: {
      files: [], latestVersion: 1, refreshOpen: false,
      versions: new Map([[1, { key: "0x01", t0: Math.floor(Date.now() / 1000), epochLength: 3600 }]]),
    },
    copies: new Map([[1, { kind: "epoch", index: 2, key: new Uint8Array(32) }]]),
  });
  const ctx = {
    cfg: { apiUrl: "https://example.test" }, direct: new Set(), gsocKeys: new Map(),
    info: async () => ({ doorbell: { overlay: "0x" + "00".repeat(32), proximity: 0 } }),
  } as unknown as ClientCore;
  const status = vi.fn();
  const stop = subscribe(ctx, [folder], vi.fn(), status);
  return { status, stop };
}

afterEach(() => {
  Socket.connections = [];
  read.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("waits for both topics, reconciles while connected and stops all timers on unsubscribe", async () => {
  const { status, stop } = watch();
  await vi.advanceTimersByTimeAsync(0);
  expect(Socket.connections).toHaveLength(2);
  Socket.connections[0]!.onopen!();
  expect(status).not.toHaveBeenCalled();
  Socket.connections[1]!.onopen!();
  expect(status).toHaveBeenCalledWith({ folder, mode: "live" });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(read).toHaveBeenCalledTimes(2);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("closes stalled connections, polls Arkiv and cancels the pending retry", async () => {
  const { status, stop } = watch();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(status).toHaveBeenCalledWith(expect.objectContaining({ mode: "polling" }));
  for (const ws of Socket.connections) expect(ws.close).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(read).toHaveBeenCalledTimes(2);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});
