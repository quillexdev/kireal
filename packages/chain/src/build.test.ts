import {
  type Address,
  computeReport,
  type HookedPool,
  KirealError,
  keccak256,
  MAX_SQRT_PRICE,
  MAX_TICKS,
  MAX_U128,
  MIN_SQRT_PRICE,
  type PoolState,
  parseResult,
  parseSnapshot,
  SIZES,
  sell,
  sqrtPriceAtTick,
} from "@kireal/engine";
import { describe, expect, it } from "vitest";
import { type Random, random } from "../../../engine/vectors/random.mjs";
import { buildSnapshot, type SnapshotRequest } from "./build.ts";
import type { SkippedPool, SkipReason } from "./choose.ts";
import { DEAD, ETH, MAINNET, type QuoteAsset } from "./config.ts";
import { RequestBudget } from "./multicall.ts";
import { type V4Pool, v4PoolId } from "./pools-v4.ts";
import {
  burnGas,
  DYNAMIC_FEE,
  FakeUniswap,
  gasLeft,
  hookRefusal,
  type Market,
  type Quote,
  Revert,
  randomMarket,
  sellAnywhere,
  useGas,
} from "./testing.ts";

const { weth, usdg: maybeUsdg, poolManager } = MAINNET.uniswap;
const usdg = maybeUsdg as Address;
/** Above WETH and below USDG, so it's on another side in the pools of each one. */
const TOKEN = `0x${"5e".repeat(20)}` as Address;
const LOCKS = `0x${"10".repeat(20)}` as Address;
/** The first of these hooks runs before each swap, the second one after it, and the last one only sees deposits. */
const HOOK = `0x${"c0".repeat(18)}0080` as Address;
const WATCHER = `0x${"c0".repeat(18)}0040` as Address;
const BYSTANDER = `0x${"c0".repeat(18)}0c00` as Address;
const SUPPLY = 10n ** 27n;
const BLOCK = 900n;
/** About a million tokens for one ETH. */
const TICK = 138_000;
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
/** The order in which a list of pools says why each one was left out. */
const REASONS = ["TOO_MANY_TICKS", "REFUSED", "EDGE_PRICE", "FULL_FEE", "NO_LIQUIDITY", "BEYOND_LIMIT"];
const byReason = (a: SkippedPool, b: SkippedPool) =>
  REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason) || byId(a, b);
const largest = (values: Iterable<bigint>) => [...values].reduce((most, value) => (value > most ? value : most), 0n);

/** A market where buyers wait from the current price up to `reach` ticks further on. */
function market(liquidity: bigint, { spacing = 60, tick = TICK, reach = 40_000 } = {}): Market {
  const at = (n: number) => Math.floor(n / spacing) * spacing;
  const positions = [{ lower: at(tick), upper: Math.max(at(tick) + spacing, at(tick + reach)), liquidity }];
  return { spacing, sqrtPrice: sqrtPriceAtTick(tick) + 1_000n, positions: liquidity === 0n ? [] : positions };
}
/** A world with a token, whose v4 pools are all for ETH. */
function setup(supply = SUPPLY, balances: Record<Address, bigint> = {}) {
  const world = new FakeUniswap();
  world.addToken(TOKEN, { supply, balances });
  const v4: V4Pool[] = [];
  let count = 0;
  const add = (state: Market, options: { hooks?: Address; fee?: number; quote?: Quote; pays?: Quote } = {}) => {
    const { hooks = ETH, fee = 3000 + count++, quote, pays } = options;
    const pool = world.addV4({ currency0: ETH, currency1: TOKEN, fee, hooks }, state);
    if (quote) world.quotes.set(pool.id, quote);
    if (pays) world.pays.set(pool.id, pays);
    v4.push(pool);
    return pool.id;
  };
  return { world, v4, add, build: (change?: Partial<SnapshotRequest>) => build(world, v4, change) };
}
const build = (world: FakeUniswap, v4Pools: readonly V4Pool[], change: Partial<SnapshotRequest> = {}) =>
  buildSnapshot(world.chain.client, {
    token: TOKEN,
    quote: "ETH",
    block: BLOCK,
    config: { ...MAINNET, uniswap: world.contracts },
    v4Pools,
    locks: null,
    ...change,
  });
const errorOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error) => (error instanceof KirealError ? { code: error.code, ...error.detail } : String(error)),
  );
const refuse = (): never => {
  throw hookRefusal(HOOK, "0xdeadbeef");
};

/** The price of the sale that got the most for each token, found by trying. It's rounded in the seller's favor. */
function priceOf(paid: readonly { amount: bigint; out: bigint }[], zeroForOne: boolean): bigint {
  let [low, high] = [0n, 1n << 160n];
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    const value = middle * middle;
    // Whether this price is still better for the buyer than what one of the sales got.
    const worse = zeroForOne
      ? paid.some(({ amount, out }) => value * amount < out << 192n)
      : paid.every(({ amount, out }) => value * out <= amount << 192n);
    if (worse) low = middle;
    else high = middle;
  }
  return zeroForOne ? high : low;
}

/** What a pool with a hook adds to a snapshot, or why it's left out. */
function quotedBy(world: FakeUniswap, pool: PoolState, sellable: bigint): HookedPool | SkipReason {
  const { id, zeroForOne } = pool;
  const paid: { bps: number | null; amount: bigint; out: bigint }[] = [];
  let [refused, ranOut] = [false, false];
  const parts = [1_000_000n, 100_000n, 10_000n].map((part) => ({ bps: null, amount: sellable / part }));
  for (const { bps, amount } of [
    ...parts,
    ...SIZES.map((bps) => ({ bps, amount: (sellable * BigInt(bps)) / 10_000n })),
  ]) {
    if (amount === 0n) continue;
    let [selling, dry] = [true, false];
    const usual = () => {
      const { used, out } = sellAnywhere(pool, amount);
      if (used === amount) return out;
      dry = selling;
      throw new Revert();
    };
    const says = (answers: ReadonlyMap<string, Quote>) => answers.get(id)?.(amount, usual);
    try {
      if (ranOut || amount >= 1n << 127n) throw new Revert();
      // First somebody sells. Then the quoter has to name what arrived.
      const out = says(world.pays) ?? says(world.quotes) ?? usual();
      selling = false;
      if ((says(world.quotes) ?? usual()) !== out) throw new Revert();
      paid.push({ bps, amount, out });
    } catch (error) {
      if (!(error instanceof Revert)) throw error;
      ranOut ||= error === OUT_OF_GAS;
      refused ||= !dry;
    }
  }
  const quotes = new Map(paid.flatMap(({ bps, out }) => (bps === null ? [] : [[bps, out] as const])));
  if (largest(quotes.values()) === 0n) return refused ? "REFUSED" : "NO_LIQUIDITY";
  return { id, zeroForOne, sqrtPrice: priceOf(paid, zeroForOne), quotes };
}
/** Stands for all the gas that a fake contract has used up, where nobody counts gas. */
const OUT_OF_GAS = new Revert();
const burn: Quote = () => {
  if (gasLeft() === Number.POSITIVE_INFINITY) throw OUT_OF_GAS;
  return burnGas();
};

/** Chooses pools as docs/04 section 2 says, from everything that is known about each one. */
function choose(
  world: FakeUniswap,
  pools: readonly { id: Address; zeroForOne: boolean; hooked?: boolean }[],
  sellable: bigint,
) {
  const skipped: SkippedPool[] = [];
  const exact: { pool: PoolState; out: bigint }[] = [];
  const quoted: { pool: HookedPool; out: bigint }[] = [];
  for (const { id, zeroForOne, hooked } of pools) {
    const pool = world.state(id, zeroForOne);
    const { sqrtPrice, fee } = pool;
    const skip = (reason: SkipReason) => skipped.push({ id, reason });
    if (sqrtPrice === 0n) continue;
    if (hooked) {
      const found = quotedBy(world, pool, sellable);
      if (typeof found === "string") skip(found);
      else quoted.push({ pool: found, out: largest(found.quotes.values()) });
    } else if (sqrtPrice === MIN_SQRT_PRICE) skip("EDGE_PRICE");
    else if (fee >= 1_000_000n) skip("FULL_FEE");
    else if (sell(pool, 1n).used === 0n) skip("NO_LIQUIDITY");
    else exact.push({ pool, out: sell(pool, sellable).out });
  }
  const best = <P extends { id: Address }>(list: { pool: P; out: bigint }[]): P[] => {
    list.sort((a, b) => (a.out === b.out ? byId(a.pool, b.pool) : a.out > b.out ? -1 : 1));
    for (const { pool } of list.splice(8)) skipped.push({ id: pool.id, reason: "BEYOND_LIMIT" });
    return list.map(({ pool }) => pool);
  };
  const kept = { pools: best(exact), hooked: best(quoted) };
  kept.pools.sort((a, b) => byId({ id: a.kind + a.id }, { id: b.kind + b.id }));
  kept.hooked.sort(byId);
  return { ...kept, skipped: skipped.sort(byReason) };
}

describe("a snapshot", () => {
  it("has everything that the chain says, and the engine can compute it", async () => {
    const balances: Record<Address, bigint> = { [ETH]: 1n, [DEAD]: 20n, [poolManager]: 300n };
    const { world, v4, add, build } = setup(SUPPLY, balances);
    world.chain.timestamp = 1_790_000_000n;
    const v3 = world.addV3(TOKEN, weth, 3000, market(5n * 10n ** 20n));
    const other = world.addV3(TOKEN, usdg, 500, market(10n ** 15n, { spacing: 10, tick: -334_000 }));
    Object.assign(balances, { [v3]: 4_000n, [other]: 50_000n });
    const exact = add(market(10n ** 21n), { hooks: BYSTANDER });
    const hooked = add(market(10n ** 19n), {
      hooks: WATCHER,
      quote: (amount) => (amount > 10n ** 26n ? refuse() : amount / 10n ** 7n),
    });
    const pair = world.addV2(TOKEN, weth, { token: 7n, other: 9n });
    const start = 1_789_999_900n;
    world.addLocks(LOCKS, [{ token: TOKEN, total: 6_000_000n, start, duration: 400n }]);

    const { bytes, meta } = await build({ locks: { contract: LOCKS, ids: [1n], next: 2n } });
    const snapshot = parseSnapshot(bytes);
    const held = 1n + 20n + 300n + 4_000n + 50_000n + 4_500_000n;
    const amounts = [10, 50, 100, 500, 1000].map((bps) => [bps, ((SUPPLY - held) * BigInt(bps)) / 10_000n] as const);
    const small = [1_000_000n, 100_000n, 10_000n].map((part) => (SUPPLY - held) / part);
    expect(snapshot).toEqual({
      chainId: 4663n,
      block: BLOCK,
      timestamp: 1_790_000_000n,
      token: { address: TOKEN, decimals: 18 },
      quote: { address: ETH, decimals: 18 },
      supply: SUPPLY,
      excluded: [
        { address: ETH, reason: "burn", amount: 1n },
        { address: DEAD, reason: "burn", amount: 20n },
        { address: LOCKS, reason: "lock", amount: 4_500_000n },
        { address: v3, reason: "pool", amount: 4_000n },
        // The token's pool for another asset holds some of it too.
        { address: other, reason: "pool", amount: 50_000n },
        { address: poolManager, reason: "pool", amount: 300n },
      ].sort((a, b) => (a.address < b.address ? -1 : 1)),
      pools: [world.state(v3, false), world.state(exact, false)],
      hooked: [
        {
          id: hooked,
          zeroForOne: false,
          // What the best of the sales got, whatever price the pool names itself.
          sqrtPrice: priceOf(
            [...small, ...amounts.map(([, amount]) => amount)].map((amount) => ({ amount, out: amount / 10n ** 7n })),
            false,
          ),
          quotes: new Map(amounts.map(([bps, amount]) => [bps, amount / 10n ** 7n])),
        },
      ],
    });
    expect(meta).toEqual({
      symbol: "TEST",
      name: "Test Token",
      v4Pools: [...v4].sort(byId),
      skipped: [],
      skippedCounts: {},
      v2: { pair, reserve: 9n },
      lockedUntil: Number(start) + 400,
    });

    const { result } = computeReport(bytes);
    const report = parseResult(result);
    expect(report).toMatchObject({ snapshotHash: keccak256(bytes), sellable: SUPPLY - held });
    for (const { sold, out, legs, best, quotes } of report.sizes) {
      expect(sold).toBe(legs.reduce((sum, leg) => sum + leg.sold, 0n));
      for (const pool of snapshot.pools) expect(out).toBeGreaterThanOrEqual(sell(pool, sold).out);
      expect(best.out).toBe(largest([out, ...quotes.map((quote) => quote.out)]));
    }
  });

  /** A token with random pools of every kind, and what a report about it has to contain. */
  function randomWorld(r: Random) {
    const token = r.pick([`0x${"01".repeat(20)}`, TOKEN, `0x${"fe".repeat(20)}`] as const);
    const quote: QuoteAsset = r.pick(["ETH", "USDG"]);
    const world = new FakeUniswap();
    // This is about the right pools. Another test is about the size of the requests.
    world.chain.mostData = Number.POSITIVE_INFINITY;
    const market = (spacing: number): Market => {
      // Not open, the lowest price, the one above it, the highest one, and mostly something in between.
      const special = r.pick([0n, MIN_SQRT_PRICE, MIN_SQRT_PRICE + 1n, MAX_SQRT_PRICE - 1n]);
      const sqrtPrice = r.chance(0.15) ? special : sqrtPriceAtTick(r.int(-600_000, 600_000));
      return r.chance(0.12) ? { spacing, sqrtPrice, positions: [] } : randomMarket(r, spacing, sqrtPrice);
    };
    const others = quote === "ETH" ? [ETH, weth] : [usdg];
    const pools: { id: Address; zeroForOne: boolean; hooked?: boolean }[] = [];
    const balances: Record<Address, bigint> = {};
    for (const [fee, spacing] of [
      [500, 10],
      [3000, 60],
      [10000, 200],
    ] as const) {
      const other = r.pick([weth, usdg]);
      if (r.chance(0.4)) continue;
      const id = world.addV3(token, other, fee, market(spacing));
      balances[id] = r.sized(60);
      if (others.includes(other)) pools.push({ id, zeroForOne: token < other });
    }
    const v4: V4Pool[] = [];
    // With more than sixteen hooks, a look at a few sizes would come first. Other tests are about that.
    let hooksLeft = 16;
    for (let i = r.pick([0, r.int(1, 10), r.int(1, 10), r.int(10, 45)]); i > 0; i--) {
      const other = r.pick(others);
      const [currency0, currency1] = token < other ? [token, other] : [other, token];
      // The last digits are what the hook may do. With the last two of these it has no part in swaps.
      const permissions = r.pick([null, "3f33", ...(hooksLeft > 0 ? ["0040", "0080", "0088", "0044", "00c0"] : [])]);
      const hooked = permissions !== null && permissions !== "3f33";
      if (hooked) hooksLeft--;
      const hooks: Address =
        permissions === null ? ETH : `0x${i.toString(16).padStart(2, "0").repeat(18)}${permissions}`;
      // With such a hook, nobody but the hook knows what a fee of 100% means.
      const fee = permissions === null ? 100 * i : r.pick([3000, DYNAMIC_FEE, 1_000_000]);
      const fees = {
        protocol: r.int(0, 1000) * 4096 + r.int(0, 1000),
        ...(fee === DYNAMIC_FEE && { lp: r.int(0, 50_000) }),
      };
      const pool = world.addV4({ currency0, currency1, fee, hooks }, market(r.pick([10, 60, 200])), fees);
      v4.push(pool);
      pools.push({ id: pool.id, zeroForOne: token < other, hooked });
      const limit = r.sized(100);
      const behaviors: Quote[] = [
        (_, usual) => usual() / 2n,
        (amount) => (amount > limit ? refuse() : amount % 2n ** 127n),
        (amount, usual) => (amount > limit ? burn(amount, usual) : 1n + amount / 7n),
        refuse,
        burn,
        () => 0n,
      ];
      if (hooked && r.chance(0.6)) world.quotes.set(pool.id, r.pick(behaviors));
      // Some of them don't pay what they promise, at any size or only at some of them.
      const lies: Quote[] = [refuse, (_, usual) => usual() + 1n, (amount, usual) => usual() + (amount % 2n), burn];
      if (hooked && r.chance(0.3)) world.pays.set(pool.id, r.pick(lies));
    }
    const supply = 10n ** 20n + r.sized(95);
    world.addToken(token, { supply, balances });
    const sellable = supply - Object.values(balances).reduce((sum, balance) => sum + balance, 0n);
    return { world, v4, request: { token, quote }, wanted: choose(world, pools, sellable) };
  }

  it("is the same from two sources, whatever comes first, and has the right pools", async () => {
    let empty = 0;
    const reasons = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      const { world, v4, request, wanted } = randomWorld(random(seed));
      const r = random(1_000 + seed);
      const again = () => {
        world.chain.before = () => new Promise((done) => setTimeout(done, r.int(0, 4)));
        // The index of another replica may have the pools in another order.
        const shuffled = v4.map((pool) => ({ pool, at: r.unit() })).sort((a, b) => a.at - b.at);
        const order = shuffled.map(({ pool }) => pool);
        return build(world, order, request).catch((error) => error);
      };
      const [a, b] = [await again(), await again()];
      expect(b, `seed ${seed}`).toEqual(a);
      if (wanted.pools.length + wanted.hooked.length === 0) {
        empty++;
        expect(a, `seed ${seed}`).toMatchObject({ code: "NO_POOLS" });
        continue;
      }
      const { pools, hooked } = parseSnapshot(a.bytes);
      expect({ pools, hooked, skipped: a.meta.skipped }, `seed ${seed}`).toEqual(wanted);
      const used = new Set([...pools, ...hooked].map(({ id }) => id));
      expect(a.meta.v4Pools).toEqual(v4.filter(({ id }) => used.has(id)).sort(byId));
      const counts: Record<string, number> = {};
      for (const { reason } of wanted.skipped) counts[reason] = (counts[reason] ?? 0) + 1;
      expect(a.meta.skippedCounts).toEqual(counts);
      for (const reason of Object.keys(counts)) reasons.add(reason);
      computeReport(a.bytes);
    }
    // The worlds were neither all empty nor all alike.
    expect(empty).toBeGreaterThan(0);
    expect(empty).toBeLessThan(20);
    expect([...reasons].sort()).toEqual(["BEYOND_LIMIT", "EDGE_PRICE", "FULL_FEE", "NO_LIQUIDITY", "REFUSED"]);
  });

  it("comes from one block, however far the chain is", async () => {
    const { world, add, build } = setup();
    world.chain.block = 5_000n;
    world.addV3(TOKEN, weth, 3000, market(10n ** 20n));
    add(market(10n ** 20n));
    add(market(10n ** 20n), { hooks: HOOK });
    world.addV2(TOKEN, weth, { token: 1n, other: 1n });
    world.addLocks(LOCKS, [{ token: TOKEN, total: 5n, start: 0n, duration: 2_000_000_000n }]);
    const { blockHash } = await build({ locks: { contract: LOCKS, ids: [], next: 1n } });
    expect(blockHash).toBe(world.chain.hashOf(BLOCK));
    expect(world.chain.requests.length).toBeGreaterThan(10);
    expect(new Set(world.chain.requests.map(({ block }) => block))).toEqual(new Set([BLOCK]));
  });

  it("isn't made with more requests than a report may use", async () => {
    const { world, add, build } = setup();
    add(market(10n ** 20n));
    const budget = new RequestBudget(400);
    await build({ budget });
    expect(budget.used).toBe(world.chain.requests.length);
    expect(await errorOf(build({ budget: new RequestBudget(budget.used) }))).toBeNull();
    expect(await errorOf(build({ budget: new RequestBudget(5) }))).toEqual({ code: "TOO_MANY_CALLS", limit: 5 });
    expect(await errorOf(build({ budget: new RequestBudget(400, Date.now() - 1) }))).toEqual({
      code: "REPORT_TIMEOUT",
    });
  });
});

describe("the pools of a snapshot", () => {
  it("are the eight that pay the most for everything, not those that look deep at the price", async () => {
    const { add, build } = setup();
    // The first four have a thousand times the liquidity of the others, but only next to the price.
    const shallow = Array.from({ length: 4 }, () => add(market(10n ** 24n, { spacing: 1, reach: 1 })));
    const deep = Array.from({ length: 8 }, (_, i) => add(market(10n ** 21n + BigInt(i))));
    const { bytes, meta } = await build();
    expect(new Set(parseSnapshot(bytes).pools.map(({ id }) => id))).toEqual(new Set(deep));
    expect(meta.skipped).toEqual(shallow.sort().map((id) => ({ id, reason: "BEYOND_LIMIT" })));
    expect(meta.skippedCounts).toEqual({ BEYOND_LIMIT: 4 });
  });

  it("include the deepest one also when hundreds of others only pretend to be deep", async () => {
    const { world, v4, add, build } = setup();
    // Some end at the next tick. Others end only behind the next word of the bitmap.
    const pretend = (i: number) =>
      i % 2 === 0
        ? add(market(10n ** 24n + BigInt(i), { spacing: 10, reach: 1 }))
        : add(market(5n * 10n ** 21n + BigInt(i), { spacing: 10, reach: 3_000 }));
    for (let i = 0; i < 200; i++) pretend(i);
    const deep = [add(market(2n * 10n ** 21n)), add(market(10n ** 21n, { spacing: 200 }))];
    for (let i = 200; i < 400; i++) pretend(i);
    const budget = new RequestBudget(400);
    const { bytes, meta } = await build({ budget });
    // Reading all of them in full would take more.
    expect(budget.used).toBeLessThan(42);
    const { pools } = parseSnapshot(bytes);
    const known = v4.map(({ id }) => ({ id, zeroForOne: false }));
    expect(pools).toEqual(choose(world, known, SUPPLY).pools);
    expect(pools.map(({ id }) => id)).toEqual(expect.arrayContaining(deep));
    // All of the others are counted, and the first hundred of them are named.
    expect(meta.skippedCounts).toEqual({ BEYOND_LIMIT: 394 });
    expect(meta.skipped).toHaveLength(100);
  });

  it("can be read from an RPC that takes at most 256 KB in one request", async () => {
    // Pools as a popular token has them, with the usual fees and tick spacings.
    const { world, add, build } = setup();
    const v3 = [
      world.addV3(TOKEN, weth, 500, market(10n ** 20n, { spacing: 10 })),
      world.addV3(TOKEN, weth, 3000, market(10n ** 20n)),
      world.addV3(TOKEN, weth, 10000, market(10n ** 20n, { spacing: 200 })),
    ];
    for (let i = 0; i < 8; i++) add(market(10n ** 21n, { spacing: 10 }));
    const { bytes, meta } = await build();
    expect(parseSnapshot(bytes).pools).toHaveLength(8);
    expect(meta.skipped.map(({ id }) => id)).toEqual(v3.sort());
  });

  it("can be read although anybody can open a hundred empty ones", async () => {
    // Opening a pool costs cents. With a tick spacing of 1, its bitmap has 3,467 words on each side of the price 1.
    const { world, add, build } = setup();
    const real = add(market(10n ** 21n));
    for (let i = 0; i < 99; i++) add(market(0n, { spacing: 1, tick: 0 }));
    // Both sources of a report share its requests.
    const budget = new RequestBudget(400);
    const first = await build({ budget });
    const second = await build({ budget });
    expect(second).toEqual(first);
    expect(parseSnapshot(first.bytes).pools).toEqual([world.state(real, false)]);
  });

  it("are left out if nobody buys there yet, whichever way the price is written", async () => {
    // A launch: the tokens are for sale from this price on, and nobody has paid anything into the pool. For USDG the
    // token is currency0, so the price is at the end of a range that Uniswap counts as active.
    for (const { quote, other, tick, range, further } of [
      { quote: "ETH", other: weth, tick: TICK, range: [-6_000, 0], further: [3_000, 6_000] },
      { quote: "USDG", other: usdg, tick: -300_000, range: [0, 6_000], further: [-6_000, -3_000] },
    ] as const) {
      const at = ([lower, upper]: readonly [number, number]) => ({ lower: tick + lower, upper: tick + upper });
      const launch = {
        spacing: 60,
        sqrtPrice: sqrtPriceAtTick(tick),
        positions: [{ ...at(range), liquidity: 10n ** 24n }],
      };
      const { world, build } = setup();
      const id = world.addV3(TOKEN, other, 3000, launch);
      expect(world.state(id, quote === "USDG").liquidity > 0n).toBe(quote === "USDG");
      expect(await errorOf(build({ quote }))).toEqual({ code: "NO_POOLS", quote, v2Pair: null, refused: 0 });

      // With a buyer further on, the price only has to get there.
      const positions = [...launch.positions, { ...at(further), liquidity: 10n ** 20n }];
      const second = setup();
      const kept = second.world.addV3(TOKEN, other, 3000, { ...launch, positions });
      const { bytes, meta } = await second.build({ quote });
      expect(parseSnapshot(bytes).pools).toEqual([second.world.state(kept, quote === "USDG")]);
      expect(meta.skipped).toEqual([]);
    }
  });

  it("are left out for one of six reasons, and each one is said", async () => {
    const { world, add, build } = setup();
    const kept = add(market(10n ** 21n));
    // One tick more than a snapshot may have.
    const positions = Array.from({ length: MAX_TICKS / 2 + 1 }, (_, i) => ({
      lower: TICK + 2 * i + 1,
      upper: TICK + 2 * i + 2,
      liquidity: 1n,
    }));
    const crowded = add({
      spacing: 1,
      sqrtPrice: sqrtPriceAtTick(TICK),
      positions: positions.slice(0, -1).concat({ lower: TICK - 5, upper: TICK + MAX_TICKS + 1, liquidity: 1n }),
    });
    const full = add({ spacing: 1, sqrtPrice: sqrtPriceAtTick(TICK), positions: positions.slice(0, -1) });
    const wanted = [
      { id: crowded, reason: "TOO_MANY_TICKS" },
      { id: add(market(10n ** 21n), { fee: 1_000_000 }), reason: "FULL_FEE" },
      { id: add({ ...market(0n), sqrtPrice: MIN_SQRT_PRICE }), reason: "EDGE_PRICE" },
      { id: add(market(0n)), reason: "NO_LIQUIDITY" },
      // Buyers only wait at a price that is already behind.
      { id: add({ ...market(10n ** 21n), sqrtPrice: sqrtPriceAtTick(TICK + 50_000) }), reason: "NO_LIQUIDITY" },
      // With a hook, nobody asks for the price of the pool or for its fee.
      { id: add({ ...market(0n), sqrtPrice: MIN_SQRT_PRICE }, { hooks: HOOK }), reason: "NO_LIQUIDITY" },
      { id: add(market(10n ** 21n), { hooks: HOOK, quote: refuse }), reason: "REFUSED" },
      { id: add(market(0n), { hooks: WATCHER, quote: refuse }), reason: "REFUSED" },
    ] as const;
    // Nobody has opened these yet, so there is nothing to say about them.
    add({ ...market(0n), sqrtPrice: 0n });
    world.addV3(TOKEN, weth, 3000, { ...market(0n), sqrtPrice: 0n });
    const { bytes, meta } = await build();
    expect(
      parseSnapshot(bytes)
        .pools.map(({ id, ticks }) => [id, ticks.length])
        .sort(),
    ).toEqual(
      [
        [kept, 1],
        [full, MAX_TICKS],
      ].sort(),
    );
    expect(meta.skipped).toEqual([...wanted].sort(byReason));
    const counts = { TOO_MANY_TICKS: 1, REFUSED: 2, EDGE_PRICE: 1, FULL_FEE: 1, NO_LIQUIDITY: 3 };
    expect(Object.entries(meta.skippedCounts)).toEqual(Object.entries(counts));
  });
});

describe("the pools with a hook", () => {
  const hooks = HOOK;
  const quotesOf = (bytes: Uint8Array) =>
    new Map(parseSnapshot(bytes).hooked.map(({ id, quotes }) => [id, [...quotes.keys()]]));
  const tenMillionth: Quote = (amount) => amount / 10n ** 7n;

  it("have the quotes that Uniswap gives, and none for a size that it refuses", async () => {
    const { add, build } = setup();
    const state = market(10n ** 21n);
    const all = add(state, { hooks, quote: tenMillionth });
    const small = add(state, { hooks, quote: (amount) => (amount > SUPPLY / 100n ? refuse() : 5n) });
    const never = add(state, { hooks, quote: refuse });
    // This one only watches, as far as its address says. It can still refuse every sale.
    const watcher = add(state, { hooks: WATCHER, quote: refuse });
    // The pool looks empty, because the hook keeps the money somewhere else.
    const inside = add(market(0n), { hooks, quote: () => 7n });
    // Nothing for a small amount is a quote like any other.
    const rounded = add(state, { hooks, quote: (amount) => amount / 10n ** 25n });
    const { bytes, meta } = await build();
    const sizes = [...SIZES];
    expect(quotesOf(bytes)).toEqual(
      new Map([
        [all, sizes],
        [small, [10, 50, 100]],
        [inside, sizes],
        [rounded, sizes],
      ]),
    );
    const found = parseSnapshot(bytes).hooked;
    expect(found.find(({ id }) => id === all)?.quotes.get(5000)).toBe(SUPPLY / 2n / 10n ** 7n);
    expect(found.find(({ id }) => id === rounded)?.quotes.get(10)).toBe(0n);
    expect(meta.skipped).toEqual([never, watcher].sort().map((id) => ({ id, reason: "REFUSED" })));
  });

  it("only count where somebody who sells really gets what the quoter says", async () => {
    const { add, build } = setup();
    const state = market(10n ** 21n);
    // The hook promises the quoter a fortune. When somebody sells, there is no money, or another amount of it.
    const promise = () => 10n ** 30n;
    const liars = [
      add(state, { hooks, quote: promise, pays: refuse }),
      add(state, { hooks, quote: promise, pays: () => 10n ** 30n - 1n }),
      add(state, { hooks, quote: promise, pays: () => 10n ** 30n + 1n }),
      add(state, { hooks, quote: refuse, pays: promise }),
      add(state, { hooks, quote: promise, pays: burn }),
    ];
    const sometimes = add(state, {
      hooks,
      quote: tenMillionth,
      pays: (amount) => (amount > SUPPLY / 20n ? refuse() : amount / 10n ** 7n),
    });
    const { bytes, meta } = await build();
    expect(quotesOf(bytes)).toEqual(new Map([[sometimes, [10, 50, 100, 500]]]));
    expect(meta.skipped).toEqual(liars.sort().map((id) => ({ id, reason: "REFUSED" })));
  });

  it("have the price that their best sale got, whatever price the pool itself names", async () => {
    // Such a hook has a curve of its own. The price in the pool can be anything, and nobody swaps at it.
    for (const sqrtPrice of [MIN_SQRT_PRICE, 1n << 96n, MAX_SQRT_PRICE - 1n]) {
      const { add, build } = setup();
      // The more somebody sells, the less each token gets. The first ones get a thousandth.
      const quote: Quote = (amount) => (amount * 10n ** 26n) / (1000n * (10n ** 26n + amount));
      add({ ...market(0n), sqrtPrice }, { hooks, quote });
      const { bytes } = await build();
      const [pool] = parseSnapshot(bytes).hooked;
      const smallest = SUPPLY / 1_000_000n;
      expect(pool?.sqrtPrice).toBe(priceOf([{ amount: smallest, out: quote(smallest, refuse) }], false));
      const report = parseResult(computeReport(bytes).result);
      for (const { faceValue, best } of report.sizes) expect(best.out).toBeLessThan(faceValue);
      // The face value of everything is a thousandth of it, but for what the smallest sale moved the price.
      const face = report.sizes.at(-1)?.faceValue ?? 0n;
      expect(face).toBeLessThan(SUPPLY / 1000n);
      expect(face).toBeGreaterThan((SUPPLY / 1000n / 100_000n) * 99_998n);
    }
  });

  it("have no quotes beyond a size that has used up all of its gas", async () => {
    const { add, build } = setup();
    const at = (bps: number) => (SUPPLY * BigInt(bps)) / 10_000n;
    const greedy = (from: number, to = from) =>
      add(market(10n ** 21n), { hooks, quote: (amount) => (amount >= at(from) && amount <= at(to) ? burnGas() : 6n) });
    const [last, middle, all] = [greedy(10_000), greedy(500, 1000), greedy(0, 10_000)];
    const { bytes, meta } = await build();
    expect(quotesOf(bytes)).toEqual(
      new Map([
        [last, [10, 50, 100, 500, 1000, 2500, 5000]],
        [middle, [10, 50, 100]],
      ]),
    );
    expect(meta.skipped).toEqual([{ id: all, reason: "REFUSED" }]);
  });

  it("may use five million gas for each sale, and not more", async () => {
    const { add, build } = setup();
    const needs = (gas: number): Quote => {
      return (amount) => {
        useGas(gas);
        return amount / 10n ** 7n;
      };
    };
    // The quoter's answer takes 6 gas itself.
    const enough = Array.from({ length: 5 }, () => add(market(10n ** 21n), { hooks, quote: needs(4_999_994) }));
    const tooMuch = add(market(10n ** 21n), { hooks, quote: needs(4_999_995) });
    const { bytes, meta } = await build();
    expect(quotesOf(bytes)).toEqual(new Map(enough.map((id) => [id, [...SIZES]])));
    expect(meta.skipped).toEqual([{ id: tooMuch, reason: "REFUSED" }]);
  });

  it("are the eight with the largest quotes, however many burn gas", async () => {
    const { add, build } = setup();
    const paying = Array.from({ length: 10 }, (_, i) => add(market(1n), { hooks, quote: () => BigInt(i + 1) }));
    for (let i = 0; i < 30; i++) add(market(10n ** 21n), { hooks, quote: burnGas });
    const budget = new RequestBudget(400);
    const { bytes, meta } = await build({ budget });
    expect(budget.used).toBeLessThan(35);
    expect(new Set(quotesOf(bytes).keys())).toEqual(new Set(paying.slice(2)));
    expect(meta.skippedCounts).toEqual({ REFUSED: 30, BEYOND_LIMIT: 2 });
  });

  it("can't make a report impossible, whatever hundreds of them do", async () => {
    const { add, build } = setup();
    const first = add(market(0n), { hooks, quote: () => 2n });
    // Each sale takes nearly as much gas as it may, and pays. So these are tried at every size.
    const slow: Quote = () => {
      useGas(4_999_000);
      return 1n;
    };
    for (let i = 0; i < 700; i++) add(market(0n), { hooks, quote: slow });
    const budget = new RequestBudget(400);
    const { bytes, meta } = await build({ budget });
    // Both sources share the 400 requests of a report.
    expect(budget.used).toBeLessThan(130);
    expect(quotesOf(bytes).size).toBe(8);
    expect(quotesOf(bytes).get(first)).toEqual([...SIZES]);
    expect(meta.skippedCounts).toEqual({ BEYOND_LIMIT: 693 });
  });

  it("include the one with the largest quote, also if a hundred others show more liquidity", async () => {
    // Such a hook has its own rules, and keeps the money outside of the pool. The pool itself shows no liquidity.
    const { add, build } = setup();
    for (let i = 0; i < 50; i++) add(market(10n ** 10n), { hooks, quote: () => 1n });
    const best = add(market(0n), { hooks, quote: (amount) => (amount > SUPPLY / 1000n ? refuse() : 2n) });
    for (let i = 0; i < 55; i++) add(market(10n ** 10n), { hooks, quote: () => 1n });
    const { bytes } = await build();
    expect([...quotesOf(bytes).keys()]).toContain(best);
  });

  it("are looked at from the oldest one on, so nobody can push one out by opening others later", async () => {
    const { world, v4, add, build } = setup();
    const old = add(market(0n), { hooks, quote: () => 5n });
    for (let i = 0; i < 605; i++) add(market(0n), { hooks, quote: i < 599 ? refuse : () => 6n });
    const { bytes, meta } = await build();
    // The last ones pay more, but there are six hundred older ones.
    expect([...quotesOf(bytes).keys()]).toEqual([old]);
    expect(meta.skippedCounts).toEqual({ REFUSED: 599, BEYOND_LIMIT: 6 });

    // Of all v4 pools, with or without a hook, the first 20,000 count.
    const key = { currency0: ETH, currency1: TOKEN, tickSpacing: 60, hooks: ETH };
    const unknown = Array.from({ length: 20_000 - 1 }, (_, fee) => ({ ...key, fee, id: v4PoolId({ ...key, fee }) }));
    const late = add(market(10n ** 21n), { fee: 500_000 });
    const [first, last] = [v4[0] as V4Pool, v4.at(-1) as V4Pool];
    const many = await build({ v4Pools: [first, ...unknown, last] });
    expect(parseSnapshot(many.bytes)).toMatchObject({ pools: [], hooked: [{ id: old }] });
    expect(many.meta.skipped).toEqual([{ id: late, reason: "BEYOND_LIMIT" }]);
    expect(world.chain.requests.length).toBeLessThan(120);
  });

  it("have no quote for an amount that the quoter can't take", async () => {
    // It turns the amount into an int128. From 2^127 on that is negative, which asks for an exact output instead. So
    // the answer for the whole supply would be 5: not what a sale of all tokens pays, but what somebody seems to want.
    const supply = MAX_U128 - 4n;
    const { world, add, build } = setup(supply);
    const id = add(market(10n ** 35n), { hooks });
    const { bytes } = await build();
    const pays = (bps: number) => sell(world.state(id, false), (supply * BigInt(bps)) / 10_000n).out;
    const [pool] = parseSnapshot(bytes).hooked;
    expect(pool?.quotes).toEqual(new Map(SIZES.slice(0, -1).map((bps) => [bps, pays(bps)])));
  });
});

describe("a report that can't be made", () => {
  it("says that there are no pools, and names a v2 pair if there is one", async () => {
    const { world, add, build } = setup();
    expect(await errorOf(build())).toEqual({ code: "NO_POOLS", quote: "ETH", v2Pair: null, refused: 0 });
    // Pools that can't be used are as good as none.
    add(market(0n));
    add(market(10n ** 21n), { fee: 1_000_000 });
    add({ ...market(0n), sqrtPrice: MIN_SQRT_PRICE });
    for (const hooks of [HOOK, WATCHER]) add(market(10n ** 21n), { hooks, quote: refuse });
    world.addV3(TOKEN, usdg, 3000, market(10n ** 20n));
    const pair = world.addV2(TOKEN, weth, { token: 10n, other: 10n });
    // It also says how many pools refuse every sale.
    expect(await errorOf(build())).toEqual({ code: "NO_POOLS", quote: "ETH", v2Pair: pair, refused: 2 });
    // An empty pair isn't worth a mention.
    world.addV2(TOKEN, usdg, { token: 10n, other: 0n });
    world.addV3(TOKEN, usdg, 3000, market(0n));
    expect(await errorOf(build({ quote: "USDG", v4Pools: [] }))).toEqual({
      code: "NO_POOLS",
      quote: "USDG",
      v2Pair: null,
      refused: 0,
    });
  });

  it("says that an asset isn't sold for itself, without asking anybody", async () => {
    const world = new FakeUniswap();
    for (const token of [weth, ETH])
      expect(await errorOf(build(world, [], { token }))).toEqual({ code: "NO_POOLS", quote: "ETH" });
    const self = { token: usdg, quote: "USDG" } as const;
    expect(await errorOf(build(world, [], self))).toEqual({ code: "NO_POOLS", quote: "USDG" });
    const without = { ...MAINNET, uniswap: { ...MAINNET.uniswap, usdg: null } };
    expect(await errorOf(build(world, [], { quote: "USDG", config: without }))).toEqual({
      code: "NO_POOLS",
      quote: "USDG",
    });
    expect(world.chain.requests).toEqual([]);
  });

  it("says that every pool has too many ticks, if that is the reason", async () => {
    const { add, build } = setup();
    const positions = Array.from({ length: MAX_TICKS + 1 }, (_, i) => ({
      lower: TICK - 1,
      upper: TICK + i + 1,
      liquidity: 1n,
    }));
    add({ spacing: 1, sqrtPrice: sqrtPriceAtTick(TICK), positions });
    add(market(0n));
    expect(await errorOf(build())).toEqual({ code: "TOO_MANY_TICKS", quote: "ETH", v2Pair: null, refused: 0 });
  });

  it("says when the supply doesn't fit what is held, or when nothing is left to sell", async () => {
    const some = market(10n ** 21n);
    const held: Record<Address, bigint> = { [DEAD]: 600n, [poolManager]: 401n };
    const wrong = setup(1_000n, held);
    wrong.add(some);
    expect(await errorOf(wrong.build())).toEqual({ code: "BAD_SUPPLY", supply: "1000", held: "1001" });
    held[DEAD] = 599n;
    expect(await errorOf(wrong.build())).toEqual({ code: "NOTHING_SELLABLE" });
    held[DEAD] = 598n;
    const { bytes } = await wrong.build();
    // One unit is left, so only the largest size sells something.
    expect(parseResult(computeReport(bytes).result).sizes.map(({ amount }) => amount)).toEqual([
      0n,
      0n,
      0n,
      0n,
      0n,
      0n,
      0n,
      1n,
    ]);
    const nothing = setup(0n);
    nothing.add(some);
    expect(await errorOf(nothing.build())).toEqual({ code: "NOTHING_SELLABLE" });
    const locked = setup(1_000n);
    locked.add(some);
    locked.world.addLocks(LOCKS, [{ token: TOKEN, total: 1_000n, start: 0n, cliff: 1n << 40n, duration: 1n << 41n }]);
    expect(await errorOf(locked.build({ locks: { contract: LOCKS, ids: [1n], next: 2n } }))).toEqual({
      code: "NOTHING_SELLABLE",
    });
  });

  it("says when the address isn't a token, also if somebody opened pools for it", async () => {
    const { world, add, build } = setup();
    add(market(10n ** 21n));
    world.addToken(TOKEN, { supply: 1n, decimals: 37 });
    expect(await errorOf(build())).toEqual({ code: "BAD_DECIMALS", decimals: "37" });
    world.chain.contracts.set(TOKEN, () => "0x");
    expect(await errorOf(build())).toEqual({ code: "NOT_ERC20", token: TOKEN });
    world.chain.contracts.delete(TOKEN);
    expect(await errorOf(build())).toEqual({ code: "TOKEN_NOT_FOUND", token: TOKEN });
  });
});

describe("other places where a token is sold", () => {
  it("are mentioned: a v2 pair, with what it holds of the asset", async () => {
    // WETH comes before this token, and USDG comes after it.
    const { world, add, build } = setup();
    add(market(10n ** 21n));
    world.addV3(TOKEN, usdg, 500, { ...market(10n ** 20n, { spacing: 10 }) });
    const [first, second] = [weth, usdg].map((other, i) =>
      world.addV2(TOKEN, other, { token: 99n, other: BigInt(i + 1) }),
    );
    expect((await build()).meta.v2).toEqual({ pair: first, reserve: 1n });
    expect((await build({ quote: "USDG" })).meta.v2).toEqual({ pair: second, reserve: 2n });
    world.addV2(TOKEN, weth, { token: 99n, other: 0n });
    expect((await build()).meta.v2).toBeNull();
    const without = { ...world.contracts, v2Factory: null };
    expect((await build({ config: { ...MAINNET, uniswap: without } })).meta.v2).toBeNull();
  });

  it("don't stop WETH and USDG from being sold for each other", async () => {
    const world = new FakeUniswap();
    for (const token of [weth, usdg]) world.addToken(token, { supply: 10n ** 24n });
    const pool = world.addV3(weth, usdg, 500, {
      spacing: 10,
      sqrtPrice: 1n << 96n,
      positions: [{ lower: -50_000, upper: 50_000, liquidity: 10n ** 20n }],
    });
    const direct = world.addV4(
      { currency0: ETH, currency1: usdg, fee: 500, hooks: ETH },
      market(10n ** 20n, { tick: 0 }),
    );
    const sold = parseSnapshot((await build(world, [], { token: weth, quote: "USDG" })).bytes);
    expect(sold).toMatchObject({ quote: { address: usdg, decimals: 6 }, pools: [world.state(pool, true)] });
    const bought = parseSnapshot((await build(world, [direct], { token: usdg, quote: "ETH" })).bytes);
    expect(bought).toMatchObject({
      quote: { address: ETH, decimals: 18 },
      pools: [world.state(pool, false), world.state(direct.id, false)],
    });
  });
});
