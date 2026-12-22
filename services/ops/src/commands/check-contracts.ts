import { activeFeeTiers, checkContracts, MAINNET } from "@kireal/chain";
import { createPublicClient, http, type PublicClient } from "viem";

/** check-contracts <url>: confirms every mainnet address in docs/10 and how the contracts refer to each other. */
export async function checkMainnetContracts(args: readonly string[]): Promise<boolean> {
  const [url] = args;
  if (!url) throw new Error("Usage: check-contracts <mainnet RPC URL>");
  const client: PublicClient = createPublicClient({ transport: http(url, { retryCount: 3, timeout: 15_000 }) });
  const checks = await checkContracts(client, MAINNET);
  console.log("| Check | Result | Value |\n|---|---|---|");
  for (const c of checks) console.log(`| ${c.id} | ${c.passed ? "pass" : "FAIL"} | \`${c.detail}\` |`);
  const tiers = await activeFeeTiers(client, MAINNET.uniswap.v3Factory);
  console.log(`\nActive v3 fee tiers: ${[...tiers].map(([fee, spacing]) => `${fee} (spacing ${spacing})`).join(", ")}`);
  return checks.every((c) => c.passed);
}
