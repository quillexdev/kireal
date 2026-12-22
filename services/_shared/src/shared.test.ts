import { MAINNET } from "@kireal/chain";
import { describe, expect, it } from "vitest";
import { chainVars, EnvError, readChain, readEnv, secondSourceVars, serviceVars } from "./env.ts";
import { toJson } from "./json.ts";
import { describeError, scrub } from "./log.ts";

const a = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const { uniswap } = MAINNET;
const production = {
  APP_ENV: "production",
  APP_COMMIT: "a".repeat(40),
  CHAIN_ID: "4663",
  DATABASE_URL: "postgresql://user:secret@host:5432/db",
  RPC_URLS_A: "https://one.example/key1, https://two.example",
  RPC_URLS_B: "",
  UNISWAP_V2_FACTORY: String(uniswap.v2Factory),
  UNISWAP_V3_FACTORY: uniswap.v3Factory,
  UNISWAP_V3_QUOTER: uniswap.v3Quoter,
  UNISWAP_V4_POOL_MANAGER: uniswap.poolManager,
  UNISWAP_V4_STATE_VIEW: uniswap.stateView,
  UNISWAP_V4_QUOTER: uniswap.v4Quoter,
  UNISWAP_MULTICALL: uniswap.multicall,
  // Checksummed addresses are accepted too.
  WETH_ADDRESS: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
  USDG_ADDRESS: uniswap.usdg ?? "",
  MATH_ADDRESS: a(1),
  LOCKS_ADDRESS: a(2),
  REPORTS_ADDRESS: a(3),
};
const shape = { ...serviceVars, ...chainVars, ...secondSourceVars };
const problems = (work: () => unknown): readonly string[] => {
  try {
    work();
  } catch (error) {
    if (error instanceof EnvError) return error.names;
    throw error;
  }
  return [];
};

describe("environment", () => {
  it("is read with defaults, lists and lowercase addresses", () => {
    const env = readEnv(shape, production);
    expect(env).toMatchObject({ PORT: 8080, LOG_LEVEL: "info", CHAIN_ID: 4663, WETH_ADDRESS: uniswap.weth });
    expect(env.RPC_URLS_A).toEqual(["https://one.example/key1", "https://two.example"]);
    expect(env.RPC_URLS_B).toBeUndefined();
    expect(readChain(env)).toEqual({ config: MAINNET, contracts: { math: a(1), locks: a(2), reports: a(3) } });
  });

  it("names wrong variables without repeating their values", () => {
    const bad = {
      ...production,
      DATABASE_URL: "mysql://user:hunter2@host",
      MATH_ADDRESS: "0x12",
      APP_COMMIT: undefined,
    };
    expect(problems(() => readEnv(shape, bad))).toEqual(["APP_COMMIT", "DATABASE_URL", "MATH_ADDRESS"]);
    expect(() => readEnv(shape, bad)).not.toThrow(/hunter2|0x12/);
  });

  it("keeps production and test networks apart", () => {
    const wrong = (changes: Record<string, string>) =>
      problems(() => readChain(readEnv(shape, { ...production, ...changes })));
    expect(wrong({ UNISWAP_V3_QUOTER: a(9), USDG_ADDRESS: "" })).toEqual(["UNISWAP_V3_QUOTER", "USDG_ADDRESS"]);
    expect(wrong({ CHAIN_ID: "46630" })).toEqual(["CHAIN_ID"]);
    // A test environment that points at mainnet contracts.
    expect(wrong({ APP_ENV: "staging", CHAIN_ID: "46630" })).toContain("UNISWAP_V4_POOL_MANAGER");
    expect(wrong({ APP_ENV: "staging" })).toContain("CHAIN_ID");
  });
});

describe("logs", () => {
  it("keep only the host of a URL, and stay valid JSON", () => {
    const line = JSON.stringify({
      msg: 'HTTP request failed. URL: https://user:pw@rpc.example.com/v2/KEY?token=T "quoted"',
      db: "postgresql://postgres:pw@host:5432/railway",
      plain: "https://rpc.example.com and wss://ws.example.com:8546/KEY",
    });
    const clean = scrub(line);
    expect(JSON.parse(clean)).toEqual({
      msg: 'HTTP request failed. URL: https://rpc.example.com/[removed] "quoted"',
      db: "postgresql://[removed]",
      plain: "https://rpc.example.com and wss://ws.example.com:8546/[removed]",
    });
    expect(clean).not.toMatch(/KEY|pw|token/);
  });

  it("describe an error and its causes", () => {
    const error = new Error("outer", { cause: Object.assign(new TypeError("inner"), { code: "E1" }) });
    expect(describeError(error)).toMatchObject({
      type: "Error",
      message: "outer",
      cause: { type: "TypeError", code: "E1" },
    });
    expect(describeError("text")).toEqual({ message: "text" });
  });

  it("write large amounts as text", () => {
    expect(toJson({ amount: 2n ** 256n - 1n, list: [1n] })).toBe(`{"amount":"${2n ** 256n - 1n}","list":["1"]}`);
  });
});
