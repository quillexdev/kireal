import { decodeAscii, encodeAscii } from "./ascii.ts";
import { readAddress, readInt, readSmall, readUint, readWord } from "./fields.ts";
import { fail, MAX_U128, PIPS } from "./int.ts";
import { MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE } from "./ticks.ts";
import type { ExcludedReason, ExcludedRow, HookedPool, PoolState, Snapshot, TickRow } from "./types.ts";

/** Sale sizes in basis points of the sellable supply. */
export const SIZES = [10, 50, 100, 500, 1000, 2500, 5000, 10000] as const;
export const MAX_POOLS = 8;
export const MAX_TICKS = 20_000;

const REASONS: readonly string[] = ["burn", "pool", "lock"];

/** Reads and validates a `kireal-snapshot,1` file. The order of the checks is part of the format: engines must agree. */
export function parseSnapshot(bytes: Uint8Array): Snapshot {
  const lines = decodeAscii(bytes).slice(0, -1).split("\n");
  let at = 0;
  const key = () => {
    const line = lines[at];
    if (line === undefined) return undefined;
    const comma = line.indexOf(",");
    return comma < 0 ? line : line.slice(0, comma);
  };
  const header = (name: string, count: number): string[] => {
    const fields = lines[at++]?.split(",");
    return fields && fields[0] === name && fields.length === count + 1 ? fields.slice(1) : fail("BAD_HEADER");
  };
  const row = (count: number): string[] => {
    const fields = lines[at++]?.split(",");
    return fields && fields.length === count ? fields : fail("BAD_LINE");
  };

  if (header("kireal-snapshot", 1)[0] !== "1") fail("BAD_VERSION");
  const [chain = ""] = header("chain", 1);
  const chainId = readUint(chain);
  const [blockText = "", timeText = ""] = header("block", 2);
  const block = readUint(blockText);
  const timestamp = readUint(timeText);
  const [tokenText = "", tokenDecimals = ""] = header("token", 2);
  const token = { address: readAddress(tokenText), decimals: readSmall(tokenDecimals, 255) };
  const [quoteText = "", quoteDecimals = ""] = header("quote", 2);
  const quote = { address: readAddress(quoteText), decimals: readSmall(quoteDecimals, 255) };
  const [supplyText = ""] = header("supply", 1);
  const supply = readUint(supplyText);

  let body = 0;
  let last = "";
  let held = 0n;
  const excluded: ExcludedRow[] = [];
  while (key() === "x") {
    const [, addressText = "", reason = "", amountText = ""] = row(4);
    body++;
    const address = readAddress(addressText);
    if (address <= last) fail("BAD_ORDER");
    last = address;
    if (!REASONS.includes(reason)) fail("BAD_LINE");
    const amount = readUint(amountText);
    held += amount;
    excluded.push({ address, reason: reason as ExcludedReason, amount });
  }
  if (held > supply) fail("SUPPLY_MISMATCH");

  const pools: PoolState[] = [];
  last = "";
  while (key() === "p") {
    const [
      ,
      kind = "",
      idText = "",
      direction = "",
      priceText = "",
      tickText = "",
      liquidityText = "",
      feeText = "",
      spacingText = "",
      countText = "",
    ] = row(10);
    body++;
    if (kind !== "v3" && kind !== "v4") fail("BAD_LINE");
    const id = kind === "v3" ? readAddress(idText) : readWord(idText);
    if (kind + id <= last) fail("BAD_ORDER");
    last = kind + id;
    if (direction !== "0" && direction !== "1") fail("BAD_LINE");
    const zeroForOne = direction === "1";
    const sqrtPrice = readUint(priceText);
    const tick = readInt(tickText);
    const liquidity = readUint(liquidityText);
    const fee = readUint(feeText);
    const spacing = readSmall(spacingText, 32767);
    if (sqrtPrice <= MIN_SQRT_PRICE || sqrtPrice >= MAX_SQRT_PRICE) fail("BAD_PRICE");
    if (outsideTicks(tick) || spacing < 1 || fee >= PIPS || liquidity > MAX_U128) fail("BAD_LINE");
    const current = Number(tick);
    const ticks: TickRow[] = [];
    let previous = Number.NEGATIVE_INFINITY;
    for (let n = readSmall(countText, MAX_TICKS); n > 0; n--) {
      const [name, atText = "", netText = ""] = row(3);
      if (name !== "i") fail("BAD_LINE");
      body++;
      const position = readInt(atText);
      const net = readInt(netText);
      if (outsideTicks(position)) fail("BAD_ORDER");
      const here = Number(position);
      if (here % spacing !== 0 || here <= previous) fail("BAD_ORDER");
      previous = here;
      // Only ticks in the direction of the sale belong here.
      if (zeroForOne ? here > current : here <= current) fail("BAD_ORDER");
      ticks.push({ tick: here, net });
    }
    pools.push({ kind, id, zeroForOne, sqrtPrice, tick: current, liquidity, fee, spacing, ticks });
  }

  // Pools whose hook can change a swap. The engine can't model them, so the file carries the chain's own quotes.
  const hooked: HookedPool[] = [];
  last = "";
  while (key() === "h") {
    const [, idText = "", direction = "", priceText = "", countText = ""] = row(5);
    body++;
    const id = readWord(idText);
    if (id <= last) fail("BAD_ORDER");
    last = id;
    if (direction !== "0" && direction !== "1") fail("BAD_LINE");
    const sqrtPrice = readUint(priceText);
    if (sqrtPrice <= MIN_SQRT_PRICE || sqrtPrice >= MAX_SQRT_PRICE) fail("BAD_PRICE");
    const quotes = new Map<number, bigint>();
    let previous = -1;
    for (let n = readSmall(countText, SIZES.length); n > 0; n--) {
      const [name, bpsText = "", outText = ""] = row(3);
      if (name !== "q") fail("BAD_LINE");
      body++;
      const bps = readSmall(bpsText, 10_000);
      const index = (SIZES as readonly number[]).indexOf(bps);
      if (index <= previous) fail("BAD_ORDER");
      previous = index;
      quotes.set(bps, readUint(outText));
    }
    hooked.push({ id, zeroForOne: direction === "1", sqrtPrice, quotes });
  }

  const [endText = ""] = header("end", 1);
  if (readUint(endText) !== BigInt(body) || at !== lines.length) fail("BAD_END");
  if (pools.length + hooked.length === 0 || pools.length > MAX_POOLS || hooked.length > MAX_POOLS) fail("BAD_POOLS");
  if (supply === held) fail("NOTHING_SELLABLE");
  return { chainId, block, timestamp, token, quote, supply, excluded, pools, hooked };
}

function outsideTicks(tick: bigint): boolean {
  return tick > BigInt(MAX_TICK) || tick < BigInt(-MAX_TICK);
}

/** The supply that is neither burned, in a pool, nor locked. */
export function sellableSupply(snapshot: Snapshot): bigint {
  return snapshot.excluded.reduce((left, row) => left - row.amount, snapshot.supply);
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Writes a `kireal-snapshot,1` file. It sorts every row, and refuses anything that a reader would refuse. */
export function writeSnapshot(s: Snapshot): Uint8Array {
  const rows: string[] = [];
  for (const x of [...s.excluded].sort((a, b) => byText(a.address, b.address))) {
    rows.push(`x,${x.address},${x.reason},${x.amount}`);
  }
  for (const p of [...s.pools].sort((a, b) => byText(a.kind + a.id, b.kind + b.id))) {
    rows.push(
      `p,${p.kind},${p.id},${p.zeroForOne ? 1 : 0},${p.sqrtPrice},${p.tick},${p.liquidity},${p.fee},${p.spacing},${p.ticks.length}`,
    );
    for (const t of [...p.ticks].sort((a, b) => a.tick - b.tick)) rows.push(`i,${t.tick},${t.net}`);
  }
  for (const h of [...s.hooked].sort((a, b) => byText(a.id, b.id))) {
    rows.push(`h,${h.id},${h.zeroForOne ? 1 : 0},${h.sqrtPrice},${h.quotes.size}`);
    for (const [bps, out] of [...h.quotes].sort((a, b) => a[0] - b[0])) rows.push(`q,${bps},${out}`);
  }
  const lines = [
    "kireal-snapshot,1",
    `chain,${s.chainId}`,
    `block,${s.block},${s.timestamp}`,
    `token,${s.token.address},${s.token.decimals}`,
    `quote,${s.quote.address},${s.quote.decimals}`,
    `supply,${s.supply}`,
    ...rows,
    `end,${rows.length}`,
  ];
  const bytes = encodeAscii(`${lines.join("\n")}\n`);
  parseSnapshot(bytes);
  return bytes;
}
