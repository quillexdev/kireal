/// <reference lib="dom" />
import { readFile } from "node:fs/promises";
import { BPS, curveBuy, curveSell, MATH_CALLS, mulDivUp, vested } from "@kireal/engine";
import { mathAbi } from "@kireal/engine/abi";
import { formatAmount, formatExact } from "@kireal/engine/format";
import type { Locator, Page } from "@playwright/test";
import type { Abi } from "viem";
import vectors from "../../../../../engine/vectors/functions.json" with { type: "json" };
import { ensure, equal } from "../suite.ts";
import { cell, tableOf } from "./creating.ts";
import { amountText, assetOf, dayText, exactText, ratioText, type Unit } from "./expected.ts";
import { openTables, read, type Site, says, textOf, until } from "./site.ts";
import { section } from "./token.ts";

const ONE = 10n ** 18n;
const ETH = assetOf("ETH");
/** Tokens have no name in the labs. */
const TOKENS: Unit = { symbol: null, decimals: 18 };
const [CURVE, VESTING, MATH] = ["/lab/curve", "/lab/vesting", "/lab/math"];

/** Everything that a page says, and everything that stands in its fields. */
async function everythingOn(page: Page) {
  const main = page.getByRole("main");
  await openTables(main);
  const fields = await main.evaluate((part) =>
    [...part.querySelectorAll<HTMLInputElement>("input, select, textarea")].map(({ type, value, checked }) =>
      type === "radio" ? checked : value,
    ),
  );
  const { text, facts, tables } = await read(main);
  return { fields, text, facts: [...facts], tables: [...tables] };
}

/** A link that somebody has copied from a page, and what was on the page then. */
interface Shared {
  readonly link: string;
  readonly all: Awaited<ReturnType<typeof everythingOn>>;
}
async function share(site: Site, page: Page): Promise<Shared> {
  const all = await everythingOn(page);
  return { link: await site.copy(page, "Copy link"), all };
}
/** Opens a copied link as somebody else, who then has to see the same. */
async function showsShared(
  site: Site,
  name: string,
  { link, all }: Shared,
  isReady: (page: Page) => Promise<unknown>,
): Promise<string> {
  const { web } = site.stage;
  ensure(link.startsWith(`${web}/lab/`) && link.includes("#"), `The copied link is ${link}`);
  await site.visit({ name, signed: true }, async (page) => {
    await site.open(page, link.slice(web.length));
    await isReady(page);
    equal(await everythingOn(page), all, "what somebody else sees behind the link");
  });
  return `a link with ${link.length} letters`;
}

/** Fails if one of these amounts isn't on the page down to the smallest unit. */
async function hasExact(page: Page, amounts: readonly string[]): Promise<void> {
  for (const amount of amounts)
    ensure((await page.getByTitle(amount, { exact: true }).count()) > 0, `No amount on the page is exactly ${amount}`);
}
/** An amount as a table shows it, and the exact one behind it. */
const withExact = (value: bigint, unit: Unit) => [amountText(value, unit), exactText(value, unit)];

/** What a curve counts with: ETH and tokens. */
interface Reserves {
  readonly x: bigint;
  readonly y: bigint;
}
/** The price of one token. Below a millionth of an ETH, four digits count. */
function priceText({ x, y }: Reserves): string {
  const price = (x * ONE) / y;
  if (price >= 10n ** 12n) return `${formatAmount(price, 18)} ETH`;
  const digits = String(price);
  return `${formatExact(BigInt(digits.slice(0, 4).padEnd(digits.length, "0")), 18)} ETH`;
}

/** W10. A launch curve and its trades, against the engine. */
export async function curveLab(site: Site): Promise<string> {
  const start: Reserves = { x: 30n * ONE, y: 1_073_000_000n * ONE };
  const sale = 793_100_000n * ONE;
  const feeBps = 125n;
  const k = start.x * start.y;
  /** The curve when this many tokens are sold. It rounds against whoever buys. */
  const after = (sold: bigint): Reserves => ({ x: mulDivUp(k, 1n, start.y - sold), y: start.y - sold });
  const end = after(sale);
  const withFee = (net: bigint) => mulDivUp(net, BPS, BPS - feeBps);
  const answer = [
    `Selling all ${amountText(sale, TOKENS)} would collect ${amountText(end.x - start.x, ETH)}.`,
    `The price would go from ${priceText(start)} to ${priceText(end)},`,
    `${formatAmount((end.x * start.y * ONE) / (start.x * end.y), 18, 3)} times as high.`,
    `With fees, buyers would pay about ${amountText(withFee(end.x - start.x), ETH)}.`,
  ].join(" ");

  // A buy, a sale of a part of it, and a buy that asks for more than there is.
  const first = curveBuy({ ...start, k, feeBps }, 5n * ONE);
  const sold = 100_000_000n * ONE;
  const second = curveSell({ x: first.x, y: first.y, k, feeBps, x0: start.x }, sold);
  const rest = end.x - second.x;
  const last = { used: withFee(rest), out: second.y - end.y, fee: withFee(rest) - rest };
  ensure(last.used < 1_000n * ONE, "The last buy should ask for more than there is");
  const trades = [
    {
      button: "Add a buy",
      field: "Trade 1, buy with ETH",
      text: "5",
      out: withExact(first.out, TOKENS),
      fee: first.fee,
      after: first,
    },
    {
      button: "Add a sell",
      field: "Trade 2, sell tokens",
      text: "100000000",
      out: withExact(second.out, ETH),
      fee: second.fee,
      after: second,
    },
    {
      button: "Add a buy",
      field: "Trade 3, buy with ETH",
      text: "1000",
      out: withExact(last.out, TOKENS),
      fee: last.fee,
      after: end,
    },
  ];
  const paid = 5n * ONE + last.used;
  const back = second.out + curveSell({ ...end, k, feeBps, x0: start.x }, sale).out;
  const goodbye = `If everyone sold back: ${amountText(back, ETH)}, ${ratioText(back, paid)} of what buyers put in. The rest is fees.`;

  const shared = await site.visit({ name: "W10", signed: true }, async (page) => {
    await site.open(page, CURVE);
    await says(page, "Enter the starting reserves to draw the curve.");
    equal(await page.getByRole("button", { name: "Copy link" }).count(), 0, "links to an empty curve");
    equal(await section(page, "Buys and sells").count(), 0, "places for trades without a curve");
    const field = (name: string) => page.getByRole("textbox", { name, exact: true });
    await field("Virtual ETH").fill("30");
    await field("Virtual tokens").fill("1,073,000,000");
    await says(page, `Enter the tokens for sale to draw the curve. The first price would be ${priceText(start)}.`);
    await field("Tokens for sale").fill("793100000");
    // As somebody types it who writes numbers with a comma.
    await field("Fee").pressSequentially("1,25");
    await field("Fee").blur();
    await says(page, answer);
    const collected = end.x - start.x;
    await hasExact(page, [exactText(sale, TOKENS), exactText(collected, ETH), exactText(withFee(collected), ETH)]);

    const slider = page.getByRole("slider", { name: "Price by tokens sold" });
    const at = async (key: string) => {
      await slider.press(key);
      return (await slider.getAttribute("aria-valuetext"))?.replace(/\s+/g, " ");
    };
    equal(
      [await at("Home"), await at("End")],
      [
        `Before the first buy: ${priceText(start)} each, and 0 ETH in the curve.`,
        `After ${amountText(sale, TOKENS)}: ${priceText(end)} each, and ${amountText(end.x - start.x, ETH)} in the curve.`,
      ],
      "both ends of the chart",
    );
    await slider.blur();

    const box = section(page, "Buys and sells");
    for (const { button, field: name, text } of trades) {
      await box.getByRole("button", { name: button }).click();
      const isReady = await field(name).evaluate((input) => input === document.activeElement);
      equal(isReady, true, "whether somebody can write into the new trade at once");
      await field(name).fill(text);
    }
    await says(box, goodbye);
    const lines = await Promise.all((await box.getByRole("listitem").all()).map(read));
    equal(
      lines.map(({ facts }) =>
        ["Gets", "Fee", "Price after"].flatMap((name) => [facts.get(name)?.text, ...(facts.get(name)?.exact ?? [])]),
      ),
      trades.map(({ out, fee, after: reserves }) => [...out, ...withExact(fee, ETH), priceText(reserves)]),
      "what each trade gets and pays",
    );
    await says(box, `This buys every token that's left, for only ${amountText(last.used, ETH)}.`);
    await hasExact(page, [exactText(back, ETH), exactText(last.used, ETH)]);

    await openTables(page);
    const { tables } = await read(page.getByRole("main"));
    equal(
      (tables.get("Price by tokens sold") ?? []).map((cells) => cells.flatMap(({ text, exact }) => [text, ...exact])),
      Array.from({ length: 11 }, (_, i) => (sale * BigInt(i)) / 10n).map((tokens) => {
        const now = after(tokens);
        return [...withExact(tokens, TOKENS), priceText(now), ...withExact(now.x - start.x, ETH)];
      }),
      "the table of the curve",
    );
    return share(site, page);
  });
  const link = await showsShared(site, "W10-link", shared, (page) => says(page, goodbye));
  return `${answer} ${goodbye} And ${link} shows the same`;
}

const seconds = (year: number, month: number, day: number, hour = 0) =>
  BigInt(Date.UTC(year, month - 1, day, hour) / 1_000);
/** The first moment of the next month. */
function nextMonth(time: bigint): bigint {
  const date = new Date(Number(time) * 1_000);
  return seconds(date.getUTCFullYear(), date.getUTCMonth() + 2, 1);
}
const MONTH = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "short", year: "numeric" });

/** W10. A vesting plan and its months, against the engine. */
export async function vestingLab(site: Site): Promise<string> {
  // All of it is years away, so that the page says the same today and tomorrow.
  const plan = [
    {
      name: "Team",
      amount: 40_000_000n * ONE,
      start: seconds(2031, 1, 31),
      cliff: seconds(2032, 1, 31),
      end: seconds(2035, 1, 31),
    },
    // Without a cliff, from the first day of a month on.
    {
      name: "Investors",
      amount: 25_000_000n * ONE + ONE / 2n,
      start: seconds(2031, 3, 1),
      cliff: seconds(2031, 3, 1),
      end: seconds(2033, 3, 1, 12),
    },
    {
      name: "Community",
      amount: 10_000_000n * ONE,
      start: seconds(2031, 6, 15),
      cliff: seconds(2032, 1, 31),
      end: seconds(2032, 1, 31),
    },
  ];
  const cells = [
    ["Team", "40000000", "2031-01-31", "2032-01-31", "2035-01-31"],
    ["Investors", "25,000,000.5", "2031-03-01", "", "2033-03-01 12:00"],
    ["Community", "10000000", "2031-06-15", "2032-01-31", "2032-01-31"],
  ];
  /** What a line has unlocked by a moment. A cliff at the first moment of a month belongs to that month. */
  const by = ({ amount, start, cliff, end }: (typeof plan)[number], time: bigint) =>
    time > cliff ? vested(amount, start, cliff, end - start, time) : 0n;
  const sum = (values: readonly bigint[]) => values.reduce((all, value) => all + value, 0n);
  const total = sum(plan.map(({ amount }) => amount));
  const [first, cliff, last] = [seconds(2031, 3, 1), seconds(2032, 1, 31), seconds(2035, 1, 31)];
  const jump = sum(
    plan
      .filter((one) => one.cliff === cliff)
      .map((one) => vested(one.amount, one.start, one.cliff, one.end - one.start, cliff)),
  );
  const answer = [
    `All ${amountText(total, TOKENS)} would be unlocked by ${dayText(Number(last))}.`,
    `Nothing would unlock before ${dayText(Number(first))}.`,
    `The largest unlock at once would be ${amountText(jump, TOKENS)} on ${dayText(Number(cliff))}, ${ratioText(jump, total)} of all.`,
  ].join(" ");
  const ends: bigint[] = [];
  for (let end = nextMonth(first); ends.length === 0 || (ends.at(-1) ?? 0n) < last; end = nextMonth(end))
    ends.push(end);
  const bare = (value: bigint) => formatAmount(value, 18);
  const months = ends.map((end, i) => {
    const amounts = plan.map((one) => by(one, end) - (i === 0 ? 0n : by(one, ends[i - 1] ?? 0n)));
    const soFar = sum(plan.map((one) => by(one, end)));
    return { name: MONTH.format(Number(end - 1n) * 1_000), amounts, soFar };
  });
  /** In the table, the heading already says that these are tokens. */
  const cellsOf = (values: readonly bigint[]) => values.flatMap((value) => [bare(value), exactText(value, TOKENS)]);
  const rows = months.map(({ name, amounts, soFar }) => [
    name,
    ...cellsOf([sum(amounts), soFar]),
    ratioText(soFar, total),
  ]);
  const split = months.map(({ name, amounts, soFar }) => [name, ...cellsOf([...amounts, sum(amounts), soFar])]);

  const shared = await site.visit({ name: "W10-vesting", signed: true }, async (page) => {
    await site.open(page, VESTING);
    await says(page, "Add a schedule to see when tokens unlock.");
    equal(await page.getByRole("button", { name: "Copy link" }).count(), 0, "links to an empty plan");
    for (const [index, texts] of cells.entries()) {
      if (index > 0) await page.getByRole("button", { name: "Add a line" }).click();
      for (const [i, name] of ["name", "amount", "start", "cliff", "end"].entries()) {
        await cell(page, index + 1, name).fill(texts[i] ?? "");
      }
    }
    await cell(page, 1, "name").focus();
    await says(page, answer);
    await hasExact(page, [exactText(total, TOKENS), exactText(jump, TOKENS)]);
    equal(
      await tableOf(page),
      cells.map((texts) => ({ cells: texts, problem: null })),
      "the lines of the plan",
    );

    const part = section(page, "Month by month");
    const table = async () =>
      ((await read(part)).tables.get("Tokens that unlock in each month") ?? []).map((row) =>
        row.flatMap(({ text, exact }) => [text, ...exact]),
      );
    equal(await table(), rows.slice(0, 12), "the first twelve months");
    await part.getByRole("button", { name: `Show all ${rows.length} months` }).click();
    equal(await table(), rows, "all months");
    await part.getByRole("button", { name: "Split by name" }).click();
    equal(await table(), split, "all months, name by name");
    await part.getByRole("button", { name: "Show only the sum" }).click();
    await part.getByRole("button", { name: "Show the first 12 months" }).click();

    const slider = page.getByRole("slider", { name: "Unlocked tokens over time" });
    await slider.press("End");
    equal(
      await slider.getAttribute("aria-valuetext"),
      `${dayText(Number(last))}: ${bare(total)} of ${amountText(total, TOKENS)} unlocked, 100%`,
      "the end of the chart",
    );
    await slider.blur();

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export CSV" }).click(),
    ]);
    equal(download.suggestedFilename(), "kireal-vesting.csv", "the name of the file");
    const file = await readFile(await download.path(), "utf8");
    const lines = cells.map((texts) =>
      [...texts, ""].map((text) => (text.includes(",") ? `"${text}"` : text)).join(","),
    );
    equal(file.split("\n"), ["beneficiary,amount,start,cliff,end,transferable", ...lines, ""], "the lines of the file");

    return share(site, page);
  });
  const link = await showsShared(site, "W10-vesting-link", shared, (page) => says(page, answer));
  return `${answer} ${rows.length} months, a file, and ${link}`;
}

/** What the page says about the result of one function. */
async function resultOf(part: Locator): Promise<{ readonly verdict: string; readonly values: readonly string[] }> {
  const verdict = await until("An answer of the contract", async () => {
    // The button that copies the result has a status of its own, which is empty until somebody uses it.
    const words = await textOf(part.getByRole("status").filter({ hasText: /./ }));
    return words !== "Asking the contract" && words;
  });
  const { facts } = await read(part);
  // The same list says what is known about a function.
  const values = [...facts].filter(([name]) => !/^(Proved|Tested)$/.test(name)).map(([, { text }]) => text);
  return { verdict, values };
}

/** The only function without a vector of its own. This is the first step in the vectors of `swapStep`. */
const NEXT_PRICE = {
  run: "nextSqrtPriceFromInput 79228162514264337593543950336 1000000000000000000 997000000000000 true",
  expect: "next:79149250711305166342700278159",
};

/** W10. Every formula gives the same in the browser and in the contract, and the page shows both. */
export async function mathLab(site: Site): Promise<string> {
  const { client, contracts } = site.stage;
  const both = (value: unknown) => `Your browser ${value} KirealMath ${value}`;
  const part = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

  const { typed, shared } = await site.visit({ name: "W10-math", signed: true }, async (page) => {
    await site.open(page, MATH);
    const one = part(page, "mulDiv");
    const empty = page.getByText("Fill in every field to see the result.");
    equal(await empty.count(), MATH_CALLS.length, "functions without numbers");
    const values = [12_345_678_901_234_567_890n, 987_654_321n, 7n] as const;
    const fields = ["First number", "Second number", "Divide by"];
    for (const [i, name] of fields.entries()) await one.getByRole("textbox", { name }).fill(String(values[i]));
    const wanted = await client.readContract({
      address: contracts.math,
      abi: mathAbi,
      functionName: "mulDiv",
      args: values,
    });
    equal(await resultOf(one), { verdict: "Same", values: [both(wanted)] }, `mulDiv(${values.join(", ")})`);
    const shared = await share(site, page);

    await one.getByRole("textbox", { name: "Divide by" }).fill("0");
    await says(one, "Both refuse these numbers. Nothing can be divided by zero.");
    await one.getByRole("button", { name: "Clear" }).click();
    await until("An empty form", async () => (await empty.count()) === MATH_CALLS.length);
    return { typed: wanted, shared };
  });
  await showsShared(site, "W10-math-link", shared, (page) => says(part(page, "mulDiv"), both(typed)));

  // A link with numbers for every function. The largest ones of the vectors that the contracts are tested with.
  const chosen = MATH_CALLS.map((call) => {
    const known = [...vectors, NEXT_PRICE]
      .map(({ run, expect }) => ({ run: run.split(" "), expect: expect.replaceAll(/\w+:/g, "").split(" ") }))
      .filter(({ run, expect }) => run[0] === call.name && expect.every((value) => /^-?\d+$/.test(value)));
    const [largest] = known.toSorted((a, b) => b.run.join("").length - a.run.join("").length);
    ensure(largest !== undefined, `There is no vector for ${call.name}`);
    return { call, inputs: largest.run.slice(1), outputs: largest.expect };
  });
  const values = chosen.flatMap(({ call, inputs }) =>
    call.inputs.map(({ name }, i): [string, string] => [`${call.name}.${name}`, inputs[i] ?? ""]),
  );
  await site.visit({ name: "W10-math-all", signed: true }, async (page) => {
    await site.open(page, `${MATH}#${new URLSearchParams(values)}`);
    for (const { call, inputs, outputs } of chosen) {
      const result = await resultOf(part(page, call.name));
      equal(result, { verdict: "Same", values: outputs.map(both) }, `${call.name}(${inputs.join(", ")})`);
      const args = inputs.map((value, i) => {
        const type = call.inputs[i]?.type ?? "";
        if (type === "bool") return value === "true";
        // viem takes small integers as numbers.
        return /int24$/.test(type) ? Number(value) : BigInt(value);
      });
      const theirs = await client.readContract({
        address: contracts.math,
        abi: mathAbi as Abi,
        functionName: call.name,
        args,
      });
      equal([theirs].flat().map(String), outputs, `what KirealMath says to ${call.name}(${inputs.join(", ")})`);
    }
  });
  return `mulDiv gives ${typed} on both sides, and ${chosen.length} functions agree with their vectors`;
}
