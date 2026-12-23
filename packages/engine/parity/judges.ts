import { type ChildProcessByStdio, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  type Abi,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  createPublicClient,
  type Hex,
  http,
} from "viem";
import { mathAbi } from "../src/abi.ts";
import { ENGINE_EXIT, isEngineCode, KirealError, MATH_CALLS, type MathCall, type PoolState } from "../src/index.ts";
import { type End, fromJsbi, sdk, sellWithSdk, toJsbi } from "./sdk.ts";

/** Gives back what the work gives, or the code of its refusal. */
export function outcome(work: () => string): string {
  try {
    return work();
  } catch (error) {
    if (error instanceof KirealError) return error.code;
    throw error;
  }
}
/** Reads a formula with its arguments, such as "tickAtSqrtPrice 4295128739". */
export function readFormula(line: string): { readonly call: MathCall; readonly values: readonly bigint[] } {
  const [name, ...values] = line.split(" ");
  const call = MATH_CALLS.find((one) => one.name === name);
  if (!call) throw new Error(`${name} isn't a formula`);
  return { call, values: values.map(BigInt) };
}
/** What engine A says about such a formula: its numbers, or the code of a refusal. */
export function formulaA(line: string): string {
  const { call, values } = readFormula(line);
  return outcome(() => call.run(values).join(" "));
}

/** Somebody who computes the same formulas as engine A. */
export interface Judge {
  readonly name: string;
  /** The answers to such formulas: numbers, or a word for a refusal. */
  formulas(lines: readonly string[]): Promise<readonly string[]>;
  /** What this judge says if it agrees with engine A's answer. Null if it can't be asked about such a case. */
  expected(line: string, mine: string): string | null;
}

export interface SecondEngine extends Judge {
  /** The whole result for a snapshot, or the code of a refusal. */
  report(snapshot: Uint8Array): string;
}
export function secondEngine(program: string): SecondEngine {
  const run = (input: Uint8Array | string, ...args: string[]): string => {
    const options = { input, encoding: "latin1", maxBuffer: 2 ** 28, timeout: 120_000 } as const;
    const { status, stdout, stderr, error } = spawnSync(program, args, options);
    // A program that ends before it has read everything has still said something.
    if (error && status === null) throw error;
    if (status === 0 && stderr === "") return stdout;
    const code = stderr.trimEnd();
    if (stdout === "" && isEngineCode(code) && ENGINE_EXIT[code] === status) return code;
    return `exit code ${status}: ${code.slice(0, 500)}`;
  };
  return {
    name: "engine B",
    report: (snapshot) => run(snapshot),
    formulas: async (lines) => {
      const said = run(`${lines.join("\n")}\n`, "math");
      const answers = said.split("\n").slice(0, -1);
      // A program that fails says why instead, and that's its answer to every formula.
      return answers.length === lines.length ? answers : lines.map(() => said.slice(0, 500));
    },
    expected: (_, mine) => mine,
  };
}

export interface Sdk extends Judge {
  sale(pool: PoolState, amount: bigint): Promise<End>;
}

const { SwapMath, TickMath } = sdk;
function formulaOfSdk(line: string): string {
  const { call, values } = readFormula(line);
  const [first = 0n, target = 0n, liquidity = 0n, remaining = 0n, fee = 0n] = values;
  try {
    if (call.name === "sqrtPriceAtTick") return `${TickMath.getSqrtRatioAtTick(Number(first))}`;
    if (call.name === "tickAtSqrtPrice") return `${TickMath.getTickAtSqrtRatio(toJsbi(first))}`;
    const [next, amountIn, amountOut, paid] = SwapMath.computeSwapStep(
      toJsbi(first),
      toJsbi(target),
      toJsbi(liquidity),
      toJsbi(remaining),
      toJsbi(fee),
    );
    return `${next} ${fromJsbi(amountIn) + fromJsbi(paid)} ${amountOut}`;
  } catch {
    return "refused";
  }
}
export const uniswapSdk: Sdk = {
  name: "Uniswap's SDK",
  sale: sellWithSdk,
  formulas: async (lines) => lines.map(formulaOfSdk),
  expected(line, mine) {
    // It computes with numbers of any size, so it doesn't refuse what is too large for the contracts.
    if (isEngineCode(mine)) return null;
    if (!line.startsWith("swapStep")) return mine;
    // Uniswap v3 and v4 split what goes in and the fee differently inside of a step. Their sum is the same.
    const [next = 0n, amountIn = 0n, amountOut = 0n, fee = 0n] = mine.split(" ").map(BigInt);
    return `${next} ${amountIn + fee} ${amountOut}`;
  },
};

const here = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const PLACE = `0x${"4d".repeat(20)}` as const;
const MINUTE = 60_000;
/** Foundry's programs start several threads for each core, and the workbench only has 1,000 for everybody. */
const env = { ...process.env, RAYON_NUM_THREADS: "2", TOKIO_WORKER_THREADS: "2" };

/** The compiled KirealMath of this checkout. */
function mathCode(): Hex {
  // In a folder of its own, because somebody else may be building the contracts at the same time.
  const folder = mkdtempSync(join(tmpdir(), "kireal-math-"));
  // Without a free thread, a program can hang at its start and never end by itself.
  const limits = { timeout: MINUTE, killSignal: "SIGKILL" } as const;
  const options = { cwd: folder, env, stdio: "pipe", encoding: "utf8", ...limits } as const;
  try {
    cpSync(here("contracts/src"), join(folder, "src"), { recursive: true });
    cpSync(here("contracts/foundry.toml"), join(folder, "foundry.toml"));
    execFileSync(process.execPath, [here("contracts/script/collect-artifacts.mjs"), folder], options);
    execFileSync("forge", ["build", "--offline", "src/KirealMath.sol"], options);
    return JSON.parse(readFileSync(join(folder, "out/KirealMath.sol/KirealMath.json"), "utf8")).deployedBytecode.object;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
/** The address of a chain that has just been started. */
function addressOf(anvil: ChildProcessByStdio<null, Readable, null>): Promise<string> {
  return new Promise((done, stop) => {
    anvil.once("error", stop);
    anvil.once("exit", (status, signal) => stop(new Error(`anvil ended with ${status ?? signal}`)));
    setTimeout(() => stop(new Error("anvil didn't start within a minute")), MINUTE).unref();
    createInterface({ input: anvil.stdout }).on("line", (line) => {
      const [, address] = /^Listening on (\S+)$/.exec(line) ?? [];
      if (address) done(`http://${address}`);
    });
  });
}

/** Throws what isn't a refusal by the contract. viem also gives this error to every formula if the chain is gone. */
function assertRefused(error: Error, formula: string): void {
  const isOwn = error instanceof ContractFunctionExecutionError && error.functionName === formula;
  if (!isOwn || !(error.cause instanceof ContractFunctionRevertedError)) throw error;
}
/** KirealMath itself, on a private chain that ends with `stop`. It needs Foundry. */
export async function kirealMath(): Promise<Judge & { stop(): void }> {
  const code = mathCode();
  // One request is much larger than any that a real chain takes.
  const large = ["--disable-code-size-limit", "--gas-limit", "1000000000000"];
  const anvil = spawn("anvil", ["--port", "0", ...large], { env, stdio: ["ignore", "pipe", "inherit"] });
  // The chain has nothing to save.
  const stop = () => void anvil.kill("SIGKILL");
  try {
    const client = createPublicClient({ transport: http(await addressOf(anvil), { timeout: MINUTE, retryCount: 0 }) });
    await client.request<{ Parameters: [string, Hex]; ReturnType: null }>({
      method: "anvil_setCode",
      params: [PLACE, code],
    });
    const formulas = async (lines: readonly string[]): Promise<string[]> => {
      const contracts = lines.map((line) => {
        const { call, values } = readFormula(line);
        // viem takes small integers as numbers.
        const args = values.map((value, i) => (call.inputs[i]?.type.endsWith("int24") ? Number(value) : value));
        return { address: PLACE, abi: mathAbi as Abi, functionName: call.name, args };
      });
      const answers = await client.multicall({ contracts, deployless: true, batchSize: 200_000 });
      return answers.map(({ error, result }, i) => {
        if (!error) return [result].flat().join(" ");
        assertRefused(error, contracts[i]?.functionName ?? "");
        return "refused";
      });
    };
    return {
      name: "KirealMath",
      stop,
      formulas,
      expected: (_, mine) => (isEngineCode(mine) ? "refused" : mine),
    };
  } catch (error) {
    stop();
    throw error;
  }
}
