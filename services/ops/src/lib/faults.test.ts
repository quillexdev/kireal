import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Log } from "@kireal/service-shared/log";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpsContext } from "../context.ts";
import { type Fault, requestsTo, whileLooking, withFaults } from "./faults.ts";

const slow: Fault = { delayMs: 400 };

/** The door of the fault proxy that changes channels. */
let door: Server;
/** What the channels are doing wrong at the moment. */
let channels: Map<string, unknown>;
/** Every change that was asked for, in this order. */
let asked: string[];
/** How often the door refuses to repair a channel. */
let refusals: Record<string, number>;
let error: ReturnType<typeof vi.fn>;
let context: Pick<OpsContext, "env" | "log">;

beforeEach(async () => {
  channels = new Map();
  asked = [];
  refusals = {};
  error = vi.fn();
  door = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const channel = (request.url ?? "").split("/").at(-1) as string;
    asked.push(`${request.method} ${channel}`);
    if (request.method === "PUT") channels.set(channel, { ...JSON.parse(body), requests: 7 });
    if (request.method === "DELETE") {
      const left = refusals[channel] ?? 0;
      refusals[channel] = left - 1;
      if (left > 0) return void response.writeHead(502).end("{}");
      channels.delete(channel);
    }
    response.end(JSON.stringify(Object.fromEntries(channels)));
  });
  await new Promise<void>((done) => door.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(door.address() as AddressInfo).port}/a`;
  context = {
    env: { APP_ENV: "rehearsal", RPC_URLS_A: [url] } as unknown as OpsContext["env"],
    log: { error } as unknown as Log,
  };
});
afterEach(() => door.close());

const all = { a: slow, spare: slow, b: slow };
const works = () => withFaults(context, all, async () => [...channels.keys()].sort());

describe("withFaults", () => {
  it("breaks channels for as long as something runs, and repairs all of them", async () => {
    expect(await works()).toEqual(["a", "b", "spare"]);
    expect(channels.size).toBe(0);
    expect(await withFaults(context, { b: slow }, () => requestsTo(context, "b"))).toBe(7);
  });

  it("repairs the others if one of them can't be repaired, and tries that one again", async () => {
    refusals = { a: 1 };
    await works();
    expect(channels.size).toBe(0);
    expect(asked.filter((what) => what.startsWith("DELETE")).toSorted()).toEqual([
      "DELETE a",
      "DELETE a",
      "DELETE b",
      "DELETE spare",
    ]);
  });

  it("fails if a channel stays broken, and says which one", async () => {
    refusals = { spare: 2 };
    await expect(works()).rejects.toThrow('Still broken: spare. Error: The fault proxy answered 502 for "spare"');
    expect([...channels.keys()]).toEqual(["spare"]);
  });

  it("never hides what went wrong before the repair", async () => {
    refusals = { a: 2 };
    const failing = withFaults(context, all, () => Promise.reject(new Error("the report was wrong")));
    await expect(failing).rejects.toThrow("the report was wrong");
    expect([...channels.keys()]).toEqual(["a"]);
    expect(error).toHaveBeenCalledWith({ err: expect.any(Error) }, "the private chain stays broken");
  });

  it("repairs what it has already broken if the next channel can't be broken", async () => {
    const broken = { a: slow, b: { rewrite: 1n } as unknown as Fault };
    await expect(withFaults(context, broken, async () => "never")).rejects.toThrow("BigInt");
    expect([channels.size, asked]).toEqual([0, ["PUT a", "DELETE a", "DELETE b"]]);
  });

  it("only touches the private chain", async () => {
    const real = { ...context, env: { ...context.env, APP_ENV: "staging" } as OpsContext["env"] };
    await expect(withFaults(real, { a: slow }, async () => "never")).rejects.toThrow("Only the private chain");
    expect(asked).toEqual([]);
  });
});

describe("whileLooking", () => {
  const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const until = (check: () => unknown) => vi.waitFor(check, { timeout: 20_000, interval: 5 });

  it("looks again and again until the work is done, and not once more", async () => {
    let looks = 0;
    const work = async () => {
      await until(() => expect(looks).toBeGreaterThan(2));
      return "done";
    };
    expect(await whileLooking(async () => void looks++, 5, work)).toBe("done");
    const seen = looks;
    await later(30);
    expect(looks).toBe(seen);
  });

  it("stops if the work fails, and says why it did", async () => {
    let looks = 0;
    const look = async () => {
      looks++;
      if (looks > 1) throw new Error("the looking failed too");
    };
    const work = async () => {
      await until(() => expect(looks).toBe(2));
      throw new Error("the work failed");
    };
    await expect(whileLooking(look, 5, work)).rejects.toThrow("the work failed");
    await later(20);
    expect(looks).toBe(2);
  });

  it("keeps the first error of the looking, and throws it only when the work is done", async () => {
    let isDone = false;
    const look = () => Promise.reject(new Error("no answer under load"));
    const work = async () => {
      await later(40);
      isDone = true;
    };
    await expect(whileLooking(look, 5, work)).rejects.toThrow("no answer under load");
    expect(isDone).toBe(true);
  });
});
