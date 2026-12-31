import { describe, expect, it } from "vitest";
import { memo } from "./memo.ts";

/** A question that is answered by hand, and a clock that is moved by hand. */
function setUp(max?: number) {
  const clock = { now: 1_000_000 };
  const asked: { readonly key: string; readonly answer: (text: string) => void; readonly fail: (e: Error) => void }[] =
    [];
  const ask = memo(
    { ttlMs: 1_000, now: () => clock.now, ...(max && { max }) },
    (key) =>
      new Promise<string>((answer, fail) => {
        asked.push({ key, answer, fail });
      }),
  );
  return { ask, asked, clock };
}

describe("the memory for slow answers", () => {
  it("asks once for everybody who comes while the question runs, or soon after its answer", async () => {
    const { ask, asked, clock } = setUp();
    const early = [ask(), ask(), ask()];
    // However long it takes, nobody asks the same again in the meantime.
    clock.now += 60_000;
    early.push(ask());
    asked[0]?.answer("first");
    expect(await Promise.all(early)).toEqual(Array(4).fill("first"));
    clock.now += 999;
    expect(await ask()).toBe("first");
    expect(asked).toHaveLength(1);
    clock.now += 1;
    const next = ask();
    asked[1]?.answer("second");
    expect(await next).toBe("second");
    expect(asked).toHaveLength(2);
  });

  it("forgets a failure at once, but everybody who waited hears of it", async () => {
    const { ask, asked } = setUp();
    const waiting = [ask(), ask()];
    asked[0]?.fail(new Error("down"));
    expect((await Promise.allSettled(waiting)).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    const again = ask();
    asked[1]?.answer("up again");
    expect(await again).toBe("up again");
    expect(await ask()).toBe("up again");
    expect(asked).toHaveLength(2);
  });

  it("only calls the last word before a question if it has to be asked", async () => {
    const { ask, asked, clock } = setUp();
    let calls = 0;
    const count = () => {
      calls++;
    };
    const refuse = () => {
      throw new Error("refused");
    };
    expect(() => ask("a", refuse)).toThrow("refused");
    expect(asked).toHaveLength(0);
    const waiting = [ask("a", count), ask("a", count), ask("a", refuse)];
    asked[0]?.answer("first");
    expect(await Promise.all(waiting)).toEqual(Array(3).fill("first"));
    expect([await ask("a", refuse), calls]).toEqual(["first", 1]);
    clock.now += 1_000;
    expect(() => ask("a", refuse)).toThrow("refused");
    expect(asked).toHaveLength(1);
  });

  it("isn't confused by an old question that ends late", async () => {
    for (const end of ["fails", "is answered"]) {
      const { ask, asked, clock } = setUp(1);
      const old = ask("a");
      // There is only room for one, so this pushes the first question out while it still runs.
      const other = ask("b");
      const fresh = ask("a");
      asked[1]?.answer("b");
      asked[2]?.answer("fresh");
      expect([await other, await fresh]).toEqual(["b", "fresh"]);
      clock.now += 999;
      if (end === "fails") asked[0]?.fail(new Error("too late"));
      else asked[0]?.answer("old");
      await old.catch(() => {});
      expect(await ask("a"), end).toBe("fresh");
      // It doesn't make the newer answer younger either.
      clock.now += 1;
      void ask("a");
      expect(asked, end).toHaveLength(4);
    }
  });

  it("keeps each question apart, and only so many of them", async () => {
    const asked: string[] = [];
    let now = 0;
    const ask = memo({ ttlMs: 1_000, max: 3, now: () => now }, async (key) => {
      asked.push(key);
      return `about ${key}`;
    });
    /** Which of these it doesn't remember. */
    const unknown = async (...keys: string[]) => {
      asked.length = 0;
      for (const key of keys) expect(await ask(key)).toBe(`about ${key}`);
      return [...asked];
    };
    expect(await unknown("a", "b", "c", "c", "b", "a")).toEqual(["a", "b", "c"]);
    // The oldest one has to go.
    expect(await unknown("d", "b", "c", "d")).toEqual(["d"]);
    expect(await unknown("a", "c", "d")).toEqual(["a"]);
    // One that is asked again is young again.
    now += 1_000;
    expect(await unknown("c", "x", "y", "c", "a")).toEqual(["c", "x", "y", "a"]);
  });
});
