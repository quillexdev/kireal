import { KirealError } from "@kireal/engine";
import { describe, expect, it } from "vitest";
import { random } from "../../../../engine/vectors/random.mjs";
import { networkOf, RateLimiter } from "./limits.ts";

describe("RateLimiter", () => {
  function limiter(max: number) {
    let now = 1_800_000_000_123;
    const own = new RateLimiter(max, () => now);
    /** For how many seconds a client has to wait, or 0 if its request is allowed. */
    const ask = (client: string) => {
      try {
        own.take(client);
        return 0;
      } catch (error) {
        if (error instanceof KirealError && error.code === "RATE_LIMITED") return error.detail.seconds;
        throw error;
      }
    };
    const wait = (ms: number) => {
      now += ms;
    };
    const remembered = () => (own as unknown as { readonly minutes: ReadonlyMap<string, unknown> }).minutes.size;
    return { ask, wait, remembered };
  }

  it("gives every client a minute that starts with its first request", () => {
    const { ask, wait } = limiter(3);
    expect([ask("a"), ask("a")]).toEqual([0, 0]);
    wait(20_000);
    expect([ask("a"), ask("a"), ask("b")]).toEqual([0, 40, 0]);
    // What was refused doesn't make the wait any longer.
    wait(39_000);
    expect([ask("a"), ask("a")]).toEqual([1, 1]);
    wait(999);
    expect(ask("a")).toBe(1);
    wait(1);
    expect([ask("a"), ask("a"), ask("a"), ask("a")]).toEqual([0, 0, 0, 60]);
    // The other client's minute has nothing to do with this one.
    expect([ask("b"), ask("b"), ask("b")]).toEqual([0, 0, 20]);
  });

  it("never says that no time is left, and never more than a minute", () => {
    const { ask, wait } = limiter(1);
    ask("a");
    for (let ms = 0; ms < 60_000; ms += 7) {
      const seconds = Number(ask("a"));
      expect(seconds >= 1 && seconds <= 60 && seconds * 1_000 >= 60_000 - ms).toBe(true);
      wait(7);
    }
  });

  it("forgets clients whose minute is over", () => {
    const { ask, wait, remembered } = limiter(3);
    for (let n = 0; n < 5_000; n++) ask(`early ${n}`);
    wait(30_000);
    for (let n = 0; n < 100; n++) ask(`late ${n}`);
    // These were already here, so they aren't new and their minute isn't either.
    for (let n = 0; n < 100; n++) ask(`early ${n}`);
    expect(remembered()).toBe(5_100);
    wait(30_000);
    ask("late 0");
    expect(remembered()).toBe(100);
    wait(60_000);
    ask("somebody");
    expect(remembered()).toBe(1);
  });
});

describe("a client", () => {
  it("is one IPv4 address, however it's written", () => {
    expect(networkOf("203.0.113.7")).toBe("203.0.113.7");
    expect(networkOf("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(networkOf("::FFFF:203.0.113.8")).toBe("203.0.113.8");
  });

  it("is a whole IPv6 network, because one visitor has all of its addresses", () => {
    const r = random(64);
    const short = (groups: readonly string[]) => new URL(`http://[${groups.join(":")}]`).hostname.slice(1, -1);
    const group = () => (r.chance(0.5) ? "0" : r.int(1, 0xffff).toString(16));
    for (let n = 0; n < 2_000; n++) {
      const [network, one, other] = [0, 1, 2].map(() => Array.from({ length: 4 }, group)) as [
        string[],
        string[],
        string[],
      ];
      const wanted = network.join(":");
      const long = [...network, ...one].map((part) => part.padStart(4, "0").toUpperCase()).join(":");
      expect([networkOf(long), networkOf(short([...network, ...one]))]).toEqual([wanted, wanted]);
      expect(networkOf(short([...network, ...other]))).toBe(wanted);
      const place = r.int(0, 3);
      const neighbour = network.with(place, network[place] === "1" ? "2" : "1");
      expect(networkOf(short([...neighbour, ...one]))).not.toBe(wanted);
    }
  });
});
