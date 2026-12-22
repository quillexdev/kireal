// The reference engine, copied from docs/04 section 10 by extract.mjs. Tests compare the product engines with it.
import { keccak256, toBytes } from 'viem';

const MAX256 = (1n << 256n) - 1n, MAX160 = (1n << 160n) - 1n, MAX128 = (1n << 128n) - 1n;
const Q96 = 1n << 96n, PIPS = 1_000_000n, BPS = 10_000n;
export const MIN_TICK = -887272, MAX_TICK = 887272;
export const MIN_SQRT = 4295128739n, MAX_SQRT = 1461446703485210103287273052203988822378723970342n;
export const SIZES = [10, 50, 100, 500, 1000, 2500, 5000, 10000]; // bps of the sellable supply
export const SLICES = 64n;

export class EngineError extends Error { constructor(code) { super(code); this.code = code; } }
const fail = (code) => { throw new EngineError(code); };

// ---------------------------------------------------------------- integers
export function mulDiv(a, b, d) { if (d === 0n) fail('DIV_ZERO'); const r = (a * b) / d; return r <= MAX256 ? r : fail('OVERFLOW'); }
export function mulDivUp(a, b, d) { if (d === 0n) fail('DIV_ZERO'); const r = (a * b + d - 1n) / d; return r <= MAX256 ? r : fail('OVERFLOW'); }
const divUp = (a, b) => (a + b - 1n) / b;

// ---------------------------------------------------------------- ticks and prices
const FACTORS = [
  0xfffcb933bd6fad37aa2d162d1a594001n, 0xfff97272373d413259a46990580e213an, 0xfff2e50f5f656932ef12357cf3c7fdccn,
  0xffe5caca7e10e4e61c3624eaa0941cd0n, 0xffcb9843d60f6159c9db58835c926644n, 0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n, 0xfe5dee046a99a2a811c461f1969c3053n, 0xfcbe86c7900a88aedcffc83b479aa3a4n,
  0xf987a7253ac413176f2b074cf7815e54n, 0xf3392b0822b70005940c7a398e4b70f3n, 0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n, 0xa9f746462d870fdf8a65dc1f90e061e5n, 0x70d869a156d2a1b890bb3df62baf32f7n,
  0x31be135f97d08fd981231505542fcfa6n, 0x9aa508b5b7a84e1c677de54f3e99bc9n, 0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n, 0x48a170391f7dc42444e8fa2n,
];
const priceCache = new Map(); // a full sale visits the same boundaries many times
export function sqrtPriceAtTick(tick) {
  const known = priceCache.get(tick);
  if (known !== undefined) return known;
  const abs = Math.abs(tick);
  if (!Number.isInteger(tick) || abs > MAX_TICK) fail('BAD_TICK');
  let p = 1n << 128n;
  for (let i = 0; i < 20; i++) if (abs & (1 << i)) p = (p * FACTORS[i]) >> 128n;
  if (tick > 0) p = MAX256 / p;
  p = (p + 0xffffffffn) >> 32n;
  if (priceCache.size < 100_000) priceCache.set(tick, p);
  return p;
}
/** The greatest tick whose price is at most `sqrtPrice`. Same result as Uniswap's logarithm. */
export function tickAtSqrtPrice(sqrtPrice) {
  if (sqrtPrice < MIN_SQRT || sqrtPrice >= MAX_SQRT) fail('BAD_PRICE');
  let lo = MIN_TICK, hi = MAX_TICK - 1;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (sqrtPriceAtTick(mid) <= sqrtPrice) lo = mid; else hi = mid - 1; }
  return lo;
}

// ---------------------------------------------------------------- amounts
export function amount0Delta(a, b, liquidity, up) {
  if (a > b) [a, b] = [b, a];
  if (a === 0n) fail('BAD_PRICE');
  const n = liquidity << 96n, d = b - a;
  return up ? divUp(mulDivUp(n, d, b), a) : mulDiv(n, d, b) / a;
}
export function amount1Delta(a, b, liquidity, up) {
  const d = a > b ? a - b : b - a;
  return up ? mulDivUp(liquidity, d, Q96) : mulDiv(liquidity, d, Q96);
}
export function nextSqrtPriceFromInput(p, liquidity, amountIn, zeroForOne) {
  if (p === 0n || liquidity === 0n) fail('BAD_PRICE');
  if (zeroForOne) {
    if (amountIn === 0n) return p;
    const n = liquidity << 96n, product = amountIn * p;
    // The two forms round differently, and Uniswap picks one by overflow. Keep both.
    if (product <= MAX256 && n + product <= MAX256) return mulDivUp(n, p, n + product);
    return divUp(n, n / p + amountIn);
  }
  const next = p + mulDiv(amountIn, Q96, liquidity);
  return next <= MAX160 ? next : fail('OVERFLOW');
}
/** One exact-input step. Amounts are positive. */
export function swapStep(price, target, liquidity, remaining, feePips) {
  const zeroForOne = price >= target;
  const lessFee = mulDiv(remaining, PIPS - feePips, PIPS);
  let amountIn = zeroForOne ? amount0Delta(target, price, liquidity, true) : amount1Delta(price, target, liquidity, true);
  let next, fee;
  if (lessFee >= amountIn) {
    next = target;
    fee = feePips === PIPS ? amountIn : mulDivUp(amountIn, feePips, PIPS - feePips);
  } else {
    amountIn = lessFee;
    next = nextSqrtPriceFromInput(price, liquidity, lessFee, zeroForOne);
    fee = remaining - amountIn;
  }
  const amountOut = zeroForOne ? amount1Delta(next, price, liquidity, false) : amount0Delta(price, next, liquidity, false);
  return { next, amountIn, amountOut, fee };
}

// ---------------------------------------------------------------- pools
/** The next step boundary. Uniswap stops at the edge of each 256-tick word even when no tick there is initialized. */
export function nextBoundary(ticks, tick, spacing, zeroForOne) {
  const c = Math.floor(tick / spacing) + (zeroForOne ? 0 : 1); // floor, also for negative ticks
  const word = Math.floor(c / 256), edge = (zeroForOne ? word * 256 : word * 256 + 255) * spacing;
  // `ticks` ascends, so a binary search finds the nearest initialized tick on the right side of `c`.
  let lo = 0, hi = ticks.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (zeroForOne ? ticks[m].tick <= c * spacing : ticks[m].tick < c * spacing) lo = m + 1; else hi = m; }
  const near = ticks[zeroForOne ? lo - 1 : lo];
  const best = near && Math.floor(near.tick / spacing / 256) === word ? near : null;
  return best ? { tick: best.tick, net: best.net, initialized: true } : { tick: edge, net: 0n, initialized: false };
}
/** Sells `amountIn`, or as much as the pool can absorb. */
export function sell(pool, amountIn) {
  let { sqrtPrice, tick, liquidity } = pool, left = amountIn, out = 0n;
  const limit = pool.zeroForOne ? MIN_SQRT + 1n : MAX_SQRT - 1n;
  while (left > 0n && sqrtPrice !== limit) {
    const b = nextBoundary(pool.ticks, tick, pool.spacing, pool.zeroForOne);
    const bt = Math.max(MIN_TICK, Math.min(MAX_TICK, b.tick));
    const edge = sqrtPriceAtTick(bt);
    const target = pool.zeroForOne ? (edge > limit ? edge : limit) : (edge < limit ? edge : limit);
    const start = sqrtPrice;
    const s = swapStep(sqrtPrice, target, liquidity, left, pool.fee);
    sqrtPrice = s.next; left -= s.amountIn + s.fee; out += s.amountOut;
    if (sqrtPrice === edge) {
      if (b.initialized) {
        liquidity += pool.zeroForOne ? -b.net : b.net;
        if (liquidity < 0n || liquidity > MAX128) fail('BAD_LIQUIDITY');
      }
      tick = pool.zeroForOne ? bt - 1 : bt;
    } else if (sqrtPrice !== start) tick = tickAtSqrtPrice(sqrtPrice);
  }
  return { used: amountIn - left, out, state: { ...pool, sqrtPrice, tick, liquidity } };
}
/** Splits a sale across pools in 64 slices, then prices each pool's share as one swap. */
export function route(pools, amount) {
  const share = pools.map(() => 0n);
  if (pools.length === 1) share[0] = amount;
  else {
    const states = pools.slice(), quotes = pools.map(() => null);
    const slice = divUp(amount, SLICES);
    let left = amount, size = 0n;
    while (left > 0n) {
      const next = slice < left ? slice : left;
      if (next !== size) { size = next; quotes.fill(null); }
      let best = -1;
      // Only the pool that took the last slice has changed, so every other quote still holds.
      states.forEach((p, i) => { const q = (quotes[i] ??= sell(p, size)); if (q.out > 0n && (best < 0 || q.out > quotes[best].out)) best = i; });
      if (best < 0) break;
      const pick = quotes[best];
      states[best] = pick.state; share[best] += pick.used; left -= pick.used; quotes[best] = null;
    }
  }
  const total = (legs) => ({ legs, used: legs.reduce((s, l) => s + l.used, 0n), out: legs.reduce((s, l) => s + l.out, 0n) });
  const price = (shares) => total(pools.map((p, i) => { const q = sell(p, shares[i]); return { used: q.used, out: q.out }; }));
  let best = price(share);
  // Never do worse than sending everything to one pool. The lowest index wins a tie.
  if (pools.length > 1) pools.forEach((_, i) => { const r = price(pools.map((__, j) => (i === j ? amount : 0n))); if (r.out > best.out) best = r; });
  return best;
}
/** Value of `amount` at the pool's current price, rounded down, before fees. */
export function spotValue(pool, amount) {
  const p = pool.sqrtPrice;
  return pool.zeroForOne ? mulDiv(mulDiv(amount, p, Q96), p, Q96) : mulDiv(mulDiv(amount, Q96, p), Q96, p);
}

// ---------------------------------------------------------------- launch curve and vesting
export function curveBuy({ x, y, k, feeBps }, ethIn) {
  const fee = divUp(ethIn * feeBps, BPS), net = ethIn - fee, x2 = x + net, y2 = divUp(k, x2);
  if (y2 > y) fail('BAD_CURVE');
  return { x: x2, y: y2, fee, out: y - y2 };
}
export function curveSell({ x, y, k, feeBps, x0 }, tokensIn) {
  const y2 = y + tokensIn;
  if (y2 > k / x0) fail('EXCEEDS_CIRCULATING'); // k = x0 * y0, so this is y2 > y0
  const x2 = divUp(k, y2);
  if (x2 > x) fail('BAD_CURVE');
  const gross = x - x2, fee = divUp(gross * feeBps, BPS);
  return { x: x2, y: y2, fee, out: gross - fee };
}
export function vested(total, start, cliff, duration, t) {
  if (t < cliff || t < start) return 0n;
  if (t >= start + duration) return total;
  return mulDiv(total, t - start, duration);
}

// ---------------------------------------------------------------- snapshot file
const dec = (s) => (/^(0|[1-9][0-9]{0,77})$/.test(s) && BigInt(s) <= MAX256 ? BigInt(s) : fail('BAD_NUMBER'));
const int = (s) => (/^(0|-?[1-9][0-9]{0,38})$/.test(s) ? BigInt(s) : fail('BAD_NUMBER'));
const addr = (s) => (/^0x[0-9a-f]{40}$/.test(s) ? s : fail('BAD_ADDRESS'));
const small = (s, max) => { const n = dec(s); return n <= BigInt(max) ? Number(n) : fail('BAD_NUMBER'); };

export function run(text) {
  if (!text.endsWith('\n') || /[^\x20-\x7e\n]/.test(text)) fail('BAD_ENCODING');
  const lines = text.slice(0, -1).split('\n').map((l) => l.split(','));
  let at = 0;
  const take = (key, n) => { const l = lines[at++]; return l && l[0] === key && l.length === n + 1 ? l.slice(1) : fail('BAD_HEADER'); };
  if (take('kireal-snapshot', 1)[0] !== '1') fail('BAD_VERSION');
  dec(take('chain', 1)[0]); take('block', 2).forEach(dec);
  const [token, tokenDec] = take('token', 2); addr(token); small(tokenDec, 255);
  const [quote, quoteDec] = take('quote', 2); addr(quote); small(quoteDec, 255);
  const supply = dec(take('supply', 1)[0]);
  let held = 0n, last = '', body = 0;
  for (; lines[at]?.[0] === 'x'; at++, body++) {
    const l = lines[at]; if (l.length !== 4) fail('BAD_LINE');
    const a = addr(l[1]); if (a <= last) fail('BAD_ORDER'); last = a;
    if (!['burn', 'pool', 'lock'].includes(l[2])) fail('BAD_LINE');
    held += dec(l[3]);
  }
  if (held > supply) fail('SUPPLY_MISMATCH');
  const pools = []; last = '';
  for (; lines[at]?.[0] === 'p'; ) {
    const l = lines[at++]; body++; if (l.length !== 10) fail('BAD_LINE');
    const [, kind, id, dir, price, tick, liq, fee, spacing, count] = l;
    if (kind !== 'v3' && kind !== 'v4') fail('BAD_LINE');
    if (!(kind === 'v3' ? /^0x[0-9a-f]{40}$/ : /^0x[0-9a-f]{64}$/).test(id)) fail('BAD_ADDRESS');
    if (kind + id <= last) fail('BAD_ORDER'); last = kind + id;
    if (dir !== '0' && dir !== '1') fail('BAD_LINE');
    const p = { kind, id, zeroForOne: dir === '1', sqrtPrice: dec(price), tick: Number(int(tick)), liquidity: dec(liq), fee: dec(fee), spacing: small(spacing, 32767), ticks: [] };
    if (p.sqrtPrice <= MIN_SQRT || p.sqrtPrice >= MAX_SQRT) fail('BAD_PRICE');
    if (Math.abs(p.tick) > MAX_TICK || p.spacing < 1 || p.fee >= PIPS || p.liquidity > MAX128) fail('BAD_LINE');
    let prev = -Infinity;
    for (let n = small(count, 20000); n > 0; n--) {
      const t = lines[at++]; body++; if (!t || t[0] !== 'i' || t.length !== 3) fail('BAD_LINE');
      const k = Number(int(t[1])), net = int(t[2]);
      if (Math.abs(k) > MAX_TICK || k % p.spacing !== 0 || k <= prev) fail('BAD_ORDER'); prev = k;
      if (p.zeroForOne ? k > p.tick : k <= p.tick) fail('BAD_ORDER');
      p.ticks.push({ tick: k, net });
    }
    pools.push(p);
  }
  // Pools whose hook can change a swap. The engine can't model them, so it carries the chain's own quotes.
  const hooked = []; last = '';
  for (; lines[at]?.[0] === 'h'; ) {
    const l = lines[at++]; body++; if (l.length !== 5) fail('BAD_LINE');
    const [, id, dir, price, count] = l;
    if (!/^0x[0-9a-f]{64}$/.test(id)) fail('BAD_ADDRESS');
    if (id <= last) fail('BAD_ORDER'); last = id;
    if (dir !== '0' && dir !== '1') fail('BAD_LINE');
    const h = { id, zeroForOne: dir === '1', sqrtPrice: dec(price), quotes: new Map() };
    if (h.sqrtPrice <= MIN_SQRT || h.sqrtPrice >= MAX_SQRT) fail('BAD_PRICE');
    let prev = -1;
    for (let n = small(count, SIZES.length); n > 0; n--) {
      const q = lines[at++]; body++; if (!q || q[0] !== 'q' || q.length !== 3) fail('BAD_LINE');
      const k = SIZES.indexOf(small(q[1], 10000)); if (k <= prev) fail('BAD_ORDER'); prev = k;
      h.quotes.set(SIZES[k], dec(q[2]));
    }
    hooked.push(h);
  }
  if (dec(take('end', 1)[0]) !== BigInt(body) || at !== lines.length) fail('BAD_END');
  if (pools.length + hooked.length === 0 || pools.length > 8 || hooked.length > 8) fail('BAD_POOLS');
  const sellable = supply - held; if (sellable === 0n) fail('NOTHING_SELLABLE');

  // The reference price comes from the pool with the most to give for the whole supply.
  // A hooked pool counts with its largest quoted size. Earlier pools win a tie.
  let ref = null, name = '', most = -1n;
  pools.forEach((p, i) => { const o = sell(p, sellable).out; if (o > most) { most = o; ref = p; name = `p${i}`; } });
  hooked.forEach((h, i) => { const o = [...h.quotes.values()].at(-1) ?? 0n; if (o > most) { most = o; ref = h; name = `h${i}`; } });
  const face = spotValue(ref, sellable), rows = [];
  for (const bps of SIZES) {
    const amount = mulDiv(sellable, BigInt(bps), BPS);
    const r = pools.length ? route(pools, amount) : { legs: [], used: 0n, out: 0n };
    rows.push(`s,${bps},${amount},${r.used},${r.out},${spotValue(ref, amount)}`);
    r.legs.forEach((l, i) => { if (l.used > 0n) rows.push(`l,${bps},${i},${l.used},${l.out}`); });
    let best = pools.length ? 'engine' : 'none', top = r.out;
    hooked.forEach((h, i) => { const q = h.quotes.get(bps); if (q === undefined) return; rows.push(`q,${bps},${i},${q}`); if (q > top || best === 'none') { best = `h${i}`; top = q; } });
    rows.push(`b,${bps},${best},${top}`);
  }
  const result = ['kireal-result,1', `snapshot,${keccak256(toBytes(text))}`, `sellable,${sellable}`, `reference,${name}`, `face,${face}`, ...rows, `end,${rows.length}`].join('\n') + '\n';
  return { result, hash: keccak256(toBytes(result)), pools, hooked, sellable };
}
