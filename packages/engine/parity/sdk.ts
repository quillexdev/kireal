import { createRequire } from "node:module";
import type * as CoreTypes from "@uniswap/sdk-core";
import type * as SdkTypes from "@uniswap/v3-sdk";
import type JsbiType from "jsbi";

// Load everything through one chain, so that the SDK and these tests share one copy of jsbi.
const require = createRequire(import.meta.url);
const inside = createRequire(require.resolve("@uniswap/v3-sdk"));
export const sdk = require("@uniswap/v3-sdk") as typeof SdkTypes;
export const core = inside("@uniswap/sdk-core") as typeof CoreTypes;
const loaded = inside("jsbi") as typeof JsbiType & { default?: typeof JsbiType };
export const JSBI = loaded.default ?? loaded;

export const toJsbi = (value: bigint) => JSBI.BigInt(value.toString());
export const fromJsbi = (value: { toString(): string }) => BigInt(value.toString());
