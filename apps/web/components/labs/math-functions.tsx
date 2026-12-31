import { type EngineCode, MATH_CALLS, type MathCall } from "@kireal/engine";
// The unit tests don't know the site's short paths.
import { bpsText, feeText, momentText, spanText } from "../../lib/format";

export type Choices = readonly (readonly [value: boolean, meaning: string])[];
export interface InputText {
  readonly label: string;
  readonly hint?: string;
  /** The hint once there's a number that also means something else, such as a date. Null if it doesn't. */
  readonly meaning?: (value: bigint) => string | null;
  /** For an input that is true or false: what each of them means, in the order to show them. */
  readonly choices?: Choices;
}
export interface MathFunction {
  readonly call: MathCall;
  /** The formula in one sentence. */
  readonly sentence: string;
  /** In the order of the function's own inputs. */
  readonly inputs: readonly InputText[];
  readonly outputs: readonly string[];
  /** Why it refuses some numbers. */
  readonly refusals: Partial<Record<EngineCode, string>>;
  /** The statements in verdict.json that are about this function, or about the steps and sales that need it. */
  readonly properties: readonly string[];
}

const PRICE_HINT = "The square root of the price, times 2^96.";
const RAW = "In the smallest unit, so 1 ETH is 1e18.";
const TOO_LARGE = "The result is too large. It has to stay below 2^256.";
const RESERVES_HINT = "With the virtual part, in wei.";
const ROUNDING: InputText = {
  label: "Rounding",
  choices: [
    [false, "Round down"],
    [true, "Round up"],
  ],
};
const LIQUIDITY: InputText = { label: "Liquidity", hint: "How deep the pool is, as Uniswap counts it." };

/** The last moment that a calendar with four digits for the year can show. */
const LAST_MOMENT = 253_402_300_799n;
const time = (value: bigint) => (value <= LAST_MOMENT ? `In Unix seconds. That's ${momentText(Number(value))}.` : null);

const CURVE_INPUTS: readonly InputText[] = [
  { label: "ETH in the curve", hint: RESERVES_HINT },
  { label: "Tokens in the curve", hint: "With the virtual part, in the smallest unit." },
  { label: "The product to keep", hint: "ETH times tokens at the start. It never changes." },
  {
    label: "Fee",
    hint: "In basis points: 100 is 1%.",
    meaning: (value) => (value <= 10_000n ? `In basis points. That's ${bpsText(Number(value))}.` : null),
  },
];
const TEXTS: readonly {
  readonly title: string;
  readonly functions: Readonly<Record<string, Omit<MathFunction, "call">>>;
}[] = [
  {
    title: "Exact division",
    functions: {
      mulDiv: {
        sentence:
          "Multiplies two numbers, divides by a third one and rounds down. The product can have more than 256 bits, but the result can't.",
        inputs: [{ label: "First number" }, { label: "Second number" }, { label: "Divide by" }],
        outputs: ["Result"],
        refusals: { DIV_ZERO: "Nothing can be divided by zero.", OVERFLOW: TOO_LARGE },
        properties: ["E1"],
      },
      mulDivUp: {
        sentence: "Multiplies two numbers, divides by a third one, and rounds up if anything is left over.",
        inputs: [{ label: "First number" }, { label: "Second number" }, { label: "Divide by" }],
        outputs: ["Result"],
        refusals: { DIV_ZERO: "Nothing can be divided by zero.", OVERFLOW: TOO_LARGE },
        properties: ["E1"],
      },
    },
  },
  {
    title: "Prices and ticks",
    functions: {
      sqrtPriceAtTick: {
        sentence:
          "Turns one of Uniswap's price steps, a tick, into a price: the square root of 1.0001 to the power of the tick, times 2^96. One tick up is a price that's 0.01% higher.",
        inputs: [{ label: "Tick", hint: "From \u2212887,272 to 887,272." }],
        outputs: ["Price"],
        refusals: { BAD_TICK: "Uniswap has no prices beyond tick 887,272 on either side." },
        properties: ["E5", "E6"],
      },
      tickAtSqrtPrice: {
        sentence: "The way back: the highest tick whose price isn't above this one.",
        inputs: [{ label: "Price", hint: PRICE_HINT }],
        outputs: ["Tick"],
        refusals: {
          BAD_PRICE:
            "Uniswap's prices go from 4295128739 to 1461446703485210103287273052203988822378723970341, and this one is outside.",
        },
        properties: ["E6"],
      },
    },
  },
  {
    title: "Amounts between prices",
    functions: {
      amount0Delta: {
        sentence:
          "How much of a pool's first token, token0, lies between two prices with this much liquidity. The order of the prices doesn't matter.",
        inputs: [
          { label: "One price", hint: PRICE_HINT },
          { label: "Other price", hint: PRICE_HINT },
          LIQUIDITY,
          ROUNDING,
        ],
        outputs: ["Amount of token0"],
        refusals: { BAD_PRICE: "A price can't be zero." },
        properties: ["E2"],
      },
      amount1Delta: {
        sentence:
          "The same for the pool's second token, token1: how much of it lies between two prices with this much liquidity.",
        inputs: [
          { label: "One price", hint: PRICE_HINT },
          { label: "Other price", hint: PRICE_HINT },
          LIQUIDITY,
          ROUNDING,
        ],
        outputs: ["Amount of token1"],
        refusals: {},
        properties: ["E2"],
      },
    },
  },
  {
    title: "Selling in a pool",
    functions: {
      nextSqrtPriceFromInput: {
        sentence:
          "Where the price ends up when an amount goes into a pool. The fee is already gone, and the liquidity stays the same on the way. A step of a sale uses this when it ends before its target.",
        inputs: [
          { label: "Price now", hint: PRICE_HINT },
          LIQUIDITY,
          { label: "Amount that goes in", hint: RAW },
          {
            label: "What goes in",
            choices: [
              [true, "token0, the price falls"],
              [false, "token1, the price rises"],
            ],
          },
        ],
        outputs: ["Price after that"],
        refusals: {
          BAD_PRICE: "The price and the liquidity can't be zero.",
          OVERFLOW: "The price would be too large. It has to stay below 2^160.",
        },
        properties: ["E3", "E4"],
      },
      swapStep: {
        sentence:
          "One step of a sale. It takes the fee and sells the rest, until the amount is used up or the price has reached the target.",
        inputs: [
          { label: "Price now", hint: PRICE_HINT },
          { label: "Target price", hint: "Below the price now, token0 is sold. Above it, token1." },
          LIQUIDITY,
          { label: "Amount left to sell", hint: RAW },
          {
            label: "Fee",
            hint: "In millionths: 3000 is 0.3%.",
            meaning: (value) => (value <= 1_000_000n ? `In millionths. That's ${feeText(Number(value))}.` : null),
          },
        ],
        outputs: ["Price after the step", "Goes in, without the fee", "Comes out", "Fee"],
        refusals: {
          BAD_PRICE: "A price can't be zero.",
          BAD_NUMBER: "The fee has to stay below 1,000,000, because that would be all of it.",
          OVERFLOW: "These numbers are too large for one step.",
        },
        properties: ["E3", "E4"],
      },
    },
  },
  {
    title: "Launch curves",
    functions: {
      curveBuy: {
        sentence:
          "A buy on a launch curve. The fee comes off first. Then as many tokens come out as keep the curve's ETH times its tokens the same.",
        inputs: [...CURVE_INPUTS, { label: "ETH that goes in", hint: "With the fee, in wei. 1 ETH is 1e18." }],
        outputs: ["ETH in the curve after", "Tokens in the curve after", "Fee", "Tokens that come out"],
        refusals: {
          OVERFLOW: TOO_LARGE,
          BAD_CURVE:
            "No curve has these numbers. The fee can't be more than 10,000, the ETH can't be zero, and ETH times tokens can't be less than the product to keep.",
        },
        properties: ["C1", "C2"],
      },
      curveSell: {
        sentence:
          "A sale back to the same curve. It pays from the ETH that buyers put in, and never takes back more tokens than it has sold.",
        inputs: [
          ...CURVE_INPUTS,
          { label: "ETH at the start", hint: "Only virtual, before anyone had bought. In wei." },
          { label: "Tokens that go in", hint: "In the smallest unit." },
        ],
        outputs: ["ETH in the curve after", "Tokens in the curve after", "Fee", "ETH that comes out"],
        refusals: {
          OVERFLOW: TOO_LARGE,
          DIV_ZERO: "A curve without tokens has no price.",
          EXCEEDS_CIRCULATING: "That's more than the curve has sold.",
          BAD_CURVE:
            "No curve has these numbers. The fee can't be more than 10,000, the ETH at the start can't be zero, and ETH times tokens can't be less than the product to keep.",
        },
        properties: ["C1", "C2", "C3"],
      },
    },
  },
  {
    title: "Vesting",
    functions: {
      vested: {
        sentence:
          "How much of a lock has vested at one moment: nothing before the cliff, then a share that grows evenly from the start to the end.",
        inputs: [
          { label: "Locked amount", hint: "In the smallest unit." },
          { label: "Start", hint: "In Unix seconds.", meaning: time },
          { label: "Cliff", hint: "In Unix seconds. Nothing vests before it.", meaning: time },
          {
            label: "Duration",
            hint: "In seconds, from the start to the end.",
            meaning: (value) => (value <= LAST_MOMENT ? `In seconds. That's ${spanText(Number(value))}.` : null),
          },
          { label: "Moment to look at", hint: "In Unix seconds.", meaning: time },
        ],
        outputs: ["Vested"],
        refusals: {},
        properties: ["V1", "V2"],
      },
    },
  },
];

/** Every function of KirealMath, in groups that say what they are for. */
export const MATH_GROUPS: readonly { readonly title: string; readonly functions: readonly MathFunction[] }[] =
  TEXTS.map(({ title, functions }) => ({
    title,
    functions: MATH_CALLS.flatMap((call) => {
      const text = functions[call.name];
      return text ? [{ call, ...text }] : [];
    }),
  }));
export const MATH_FUNCTIONS = MATH_GROUPS.flatMap(({ functions }) => functions);
