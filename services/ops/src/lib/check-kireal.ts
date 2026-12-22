import type { Check, KirealContracts } from "@kireal/chain";
import { MATH_CALLS } from "@kireal/engine";
import { locksAbi, mathAbi, reportsAbi } from "@kireal/engine/abi";
import {
  type Abi,
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  type PublicClient,
} from "viem";
import vectors from "../../../../engine/vectors/functions.json" with { type: "json" };
import { readArtifact } from "./artifacts.ts";

const HOUR = 3_600;
const DAY = 24 * HOUR;
/** docs/03 section 3. */
const CONSTANTS = { MAX_BATCH: 100, MIN_DURATION: HOUR, MAX_DURATION: 3_650 * DAY, MAX_PAST_START: 365 * DAY } as const;

/**
 * Confirms that the three contracts on the chain are the ones we built (docs/11 section 8): the same code, the same
 * constants, and the engine's answer to every single formula in docs/04 section 11.
 */
export async function checkKirealContracts(
  client: PublicClient,
  contracts: KirealContracts,
  contractsDir: string,
): Promise<Check[]> {
  const checks: Check[] = [];
  const compare = (id: string, actual: unknown, expected: unknown) =>
    checks.push({ id, passed: String(actual) === String(expected), detail: String(actual).slice(0, 200) });

  for (const [name, address, abi] of [
    ["KirealMath", contracts.math, mathAbi],
    ["KirealLocks", contracts.locks, locksAbi],
    ["KirealReports", contracts.reports, reportsAbi],
  ] as const) {
    const code = await client.getCode({ address });
    const { deployed } = readArtifact(contractsDir, name);
    const same = code !== undefined && code === deployed;
    checks.push({
      id: `${name} has the tested code`,
      passed: same,
      detail: `${address}, ${((code?.length ?? 2) - 2) / 2} bytes`,
    });
    if (!same) continue;
    const version = await client.readContract({ address, abi: abi as Abi, functionName: "VERSION" });
    compare(`${name}.VERSION()`, version, 1n);
  }
  if (!checks.every((c) => c.passed)) return checks;

  for (const [name, expected] of Object.entries(CONSTANTS)) {
    const actual = await client.readContract({
      address: contracts.locks,
      abi: locksAbi,
      functionName: name as keyof typeof CONSTANTS,
    });
    compare(`KirealLocks.${name}()`, actual, expected);
  }
  const answers = await Promise.all(
    vectors.map(async ({ run, expect }) => {
      const [name = "", ...values] = run.split(" ");
      const call = MATH_CALLS.find((c) => c.name === name);
      if (!call) throw new Error(`KirealMath has no function ${name}`);
      const args = values.map((v) => (v === "true" || v === "false" ? v === "true" : BigInt(v)));
      // viem takes small integers as numbers.
      const typed = args.map((v, i) =>
        call.inputs[i]?.type === "int24" || call.inputs[i]?.type === "uint24" ? Number(v) : v,
      );
      // An expected answer is a list of numbers. Anything else is the code of a refusal.
      const wanted = expect.replaceAll(/\w+:/g, "");
      const refusal = !/^-?\d/.test(wanted);
      try {
        const result = await client.readContract({
          address: contracts.math,
          abi: mathAbi as Abi,
          functionName: name,
          args: typed,
        });
        const text = [result].flat().join(" ");
        return { run, right: !refusal && text === wanted };
      } catch (error) {
        // Refused by the contract, and not by the network.
        const cause =
          error instanceof BaseError
            ? error.walk(
                (e) => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError,
              )
            : null;
        if (!cause) throw error;
        return { run, right: refusal };
      }
    }),
  );
  const wrong = answers.filter((a) => !a.right).map((a) => a.run);
  checks.push({
    id: "KirealMath answers every vector like the engine",
    passed: wrong.length === 0,
    detail: wrong.length === 0 ? `${answers.length} of ${answers.length}` : wrong.join("; ").slice(0, 300),
  });
  return checks;
}
