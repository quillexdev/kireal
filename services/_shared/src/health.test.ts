import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Conditions, readiness, serveHealth } from "./health.ts";

afterEach(() => void vi.useRealTimers());

describe("the readiness of a service", () => {
  it("begins once it has had everything, and doesn't end with a trouble that a restart can't repair", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const has: Record<string, () => boolean | Promise<boolean>> = { database: () => true, rpc: () => false };
    const ready = readiness({ database: () => has.database?.() ?? false, rpc: () => has.rpc?.() ?? false });
    const later = () => {
      vi.setSystemTime(Date.now() + 2_000);
      return ready();
    };
    expect(await later()).toEqual({ ok: false, checks: { database: true, rpc: false } });
    has.rpc = () => Promise.reject(new Error("a secret"));
    expect(await later()).toEqual({ ok: false, checks: { database: true, rpc: false } });
    has.database = () => {
      throw new Error("a secret");
    };
    has.rpc = async () => true;
    // It needs them at the same time.
    expect(await later()).toEqual({ ok: false, checks: { database: false, rpc: true } });
    has.database = async () => true;
    expect(await later()).toEqual({ ok: true, checks: { database: true, rpc: true } });
    has.rpc = () => false;
    expect(await later()).toEqual({ ok: true, checks: { database: true, rpc: false } });
    has.database = () => false;
    expect(await later()).toEqual({ ok: true, checks: { database: false, rpc: false } });
  });

  it("is looked up once for everybody who asks within two seconds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let looked = 0;
    const ready = readiness({ rpc: async () => ++looked > 0 });
    await Promise.all(Array.from({ length: 1_000 }, () => ready()));
    vi.setSystemTime(Date.now() + 1_999);
    await ready();
    expect(looked).toBe(1);
    vi.setSystemTime(Date.now() + 1);
    await ready();
    expect(looked).toBe(2);
  });

  it("doesn't wait forever for something that never answers", async () => {
    vi.useFakeTimers();
    const ready = readiness({ database: () => true, rpc: () => new Promise(() => {}) });
    let answer: unknown;
    void ready().then((result) => {
      answer = result;
    });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toEqual({ ok: false, checks: { database: true, rpc: false } });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the health checks over HTTP", () => {
  let server: Server | undefined;
  afterEach(async () => {
    if (server) await Promise.all([once(server, "close"), server.close(), server.closeAllConnections()]);
    server = undefined;
  });

  it("say whether the process lives and whether it can work", async () => {
    let started = false;
    const conditions: Conditions = { started: () => started };
    server = await serveHealth(0, conditions);
    const { port } = server.address() as AddressInfo;
    const get = async (path: string) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return [response.status, await response.json()];
    };
    expect(await get("/healthz")).toEqual([200, { ok: true }]);
    expect(await get("/readyz?a=1")).toEqual([503, { ok: false, checks: { started: false } }]);
    expect(await get("/")).toEqual([404, { ok: false }]);
    started = true;
    await expect.poll(() => get("/readyz"), { timeout: 5_000 }).toEqual([200, { ok: true, checks: { started: true } }]);
  });
});
