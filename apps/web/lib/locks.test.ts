import { describe, expect, it } from "vitest";
import type { Lock, LockDetail } from "./api";
import { amountsAt, isReleasing, type LockEvent, lockTitle, mergeLocks, missingIn, withEvents } from "./locks";

const [ANNA, BEN, TOKEN, NOBODY] = ["a", "b", "c", "0"].map((digit) => `0x${digit.repeat(40)}` as const) as [
  `0x${string}`,
  `0x${string}`,
  `0x${string}`,
  `0x${string}`,
];
const START = 1_800_000_000;
const lock = (id: number, change: Partial<Lock> = {}): Lock => ({
  id: String(id),
  token: { address: TOKEN, symbol: "REH", name: "Rehearsal Token", decimals: 18 },
  creator: BEN,
  beneficiary: ANNA,
  pendingBeneficiary: null,
  total: String(1_000n * 10n ** 18n),
  released: "0",
  vested: "0",
  start: START,
  cliff: START + 250,
  duration: 1_000,
  end: START + 1_000,
  transferable: true,
  createdAt: START,
  createdTx: `0x${"1".repeat(64)}`,
  asOf: START,
  ...change,
});
const event = (kind: LockEvent["kind"], digit: string, account: `0x${string}`, amount: string | null = null) =>
  ({ kind, account, amount, tx: `0x${digit.repeat(64)}`, at: START + 500 }) as LockEvent;
const detail = (change: Partial<LockDetail> = {}): LockDetail => ({
  ...lock(3),
  events: [event("created", "1", ANNA, lock(3).total)],
  eventCount: 1,
  ...change,
});

describe("words about a lock", () => {
  it("name the token and the amount", () => {
    expect(lockTitle(lock(3))).toBe("Lock 3: 1,000 REH");
    expect(lockTitle(lock(3, { token: { address: TOKEN, symbol: null, name: null, decimals: 18 } }))).toBe(
      "Lock 3: 1,000 tokens",
    );
  });
  it("count a token that nobody can read in its smallest unit", () => {
    const unread = { address: TOKEN, symbol: null, name: null, decimals: null };
    expect(lockTitle(lock(2, { token: unread, total: "2500" }))).toBe("Lock 2: 2,500 units");
  });
});

describe("amountsAt", () => {
  const whole = (n: number) => BigInt(n) * 10n ** 18n;
  it("splits a lock like the contract does", () => {
    const some = lock(1, { released: String(whole(300)) });
    expect(amountsAt(lock(1), START + 249)).toMatchObject({ vested: 0n, locked: whole(1_000), ready: 0n });
    expect(amountsAt(some, START + 500)).toEqual({
      total: whole(1_000),
      released: whole(300),
      vested: whole(500),
      locked: whole(500),
      ready: whole(200),
    });
    expect(amountsAt(some, START + 1_000)).toMatchObject({ vested: whole(1_000), locked: 0n, ready: whole(700) });
  });
  it("never has more released than vested", () => {
    expect(amountsAt(lock(1, { released: String(whole(501)) }), START + 500)).toMatchObject({
      vested: whole(501),
      ready: 0n,
    });
  });
});

describe("isReleasing", () => {
  it("lasts from the cliff to the last release", () => {
    expect(isReleasing(lock(1), START + 249)).toBe(false);
    expect(isReleasing(lock(1), START + 250)).toBe(true);
    expect(isReleasing(lock(1, { released: "1" }), START + 5_000)).toBe(true);
    expect(isReleasing(lock(1, { released: lock(1).total }), START + 5_000)).toBe(false);
  });
});

describe("mergeLocks", () => {
  const list = (ids: number[], nextCursor: string | null, filter = {}) => ({
    filter,
    page: { items: ids.map((id) => lock(id)), nextCursor },
  });
  const idsOf = ({ items }: { items: readonly Lock[] }) => items.map(({ id }) => Number(id));

  it("puts lists together without doubles, the newest first", () => {
    const merged = mergeLocks([list([10, 9, 2], null), list([], null), list([12, 9], null)]);
    expect(idsOf(merged)).toEqual([12, 10, 9, 2]);
    expect(merged.next).toBeNull();
  });
  it("holds back what a longer list could still have something before", () => {
    const [token, anna, ben] = [{ token: TOKEN }, { beneficiary: ANNA }, { creator: BEN }];
    const merged = mergeLocks([list([50, 40, 30], "30", token), list([45, 20, 10], null, anna), list([99], null, ben)]);
    expect(idsOf(merged)).toEqual([99, 50, 45, 40, 30]);
    // The third list has nothing more to say.
    expect(merged.next).toEqual({ cursor: "30", filters: [token, anna] });
  });
  it("goes on from the end that comes first", () => {
    const merged = mergeLocks([list([50, 40], "40"), list([49, 9], "9")]);
    expect(idsOf(merged)).toEqual([50, 49, 40]);
    expect(merged.next?.cursor).toBe("40");
  });
});

describe("withEvents", () => {
  it("shows what a transaction did before the index knows it", () => {
    const after = withEvents(detail(), [event("released", "2", ANNA, "500"), event("offered", "3", BEN)]);
    expect(after).toMatchObject({ released: "500", pendingBeneficiary: BEN, eventCount: 3 });
    expect(after.events.map(({ kind }) => kind)).toEqual(["offered", "released", "created"]);
  });
  it("doesn't count anything twice", () => {
    const released = event("released", "2", ANNA, "500");
    const known = detail({ released: "500", events: [released, ...detail().events], eventCount: 2 });
    expect(withEvents(known, [released])).toEqual(known);
    expect(missingIn(known, [released])).toEqual([]);
  });
  it("follows an offer to its end", () => {
    const offered = detail({ pendingBeneficiary: BEN });
    expect(withEvents(offered, [event("offered", "4", NOBODY)]).pendingBeneficiary).toBeNull();
    expect(withEvents(offered, [event("transferred", "5", BEN)])).toMatchObject({
      beneficiary: BEN,
      pendingBeneficiary: null,
    });
  });
});
