import { EventEmitter } from "node:events";
import { Server } from "node:http";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { attachDoorbellProxy } from "../src/ws";

const requests = vi.hoisted(() => vi.fn());
vi.mock("node:http", async (load) => ({ ...await load<typeof import("node:http")>(), request: requests }));

afterEach(() => {
  requests.mockReset();
  vi.useRealTimers();
});

it("counts pending subscriptions, frees each slot once and expires stalled handshakes", () => {
  vi.useFakeTimers();
  const server = new Server();
  const proxy = attachDoorbellProxy(server, "http://localhost", 2);
  const connect = () => {
    const client = new PassThrough();
    server.emit("upgrade", { url: "/doorbell/subscribe/" + "a".repeat(64), headers: {} }, client, Buffer.alloc(0));
    return client;
  };
  const upstream = () => Object.assign(new EventEmitter(), { end: vi.fn(), destroy: vi.fn() });
  const first = upstream(), second = upstream();
  requests.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const client = connect();
  connect();
  connect();
  expect(requests).toHaveBeenCalledTimes(2);
  expect(proxy.open()).toBe(2);
  const peer = new PassThrough();
  // Don't loop the handshake bytes back through these in-memory test streams.
  vi.spyOn(peer, "pipe").mockImplementation((dest) => dest);
  first.emit("upgrade", { headers: {} }, peer, Buffer.alloc(0));
  client.emit("close");
  peer.emit("close");
  expect(proxy.open()).toBe(1);
  vi.advanceTimersByTime(10_000);
  expect(proxy.open()).toBe(0);
  expect(second.destroy).toHaveBeenCalledTimes(1);
});
