import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ETH, erc20Abi } from "@kireal/chain";
import { contract } from "@kireal/chain/testing";
import { chainCursors, locks, opsRuns } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address, Hex } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { type PublicClient, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import type { OpsContext } from "../context.ts";
import { LOCKS, type TestContext, testContext } from "../jobs/testing.ts";
import type { Detail } from "./steps.ts";
import { attemptWith } from "./testing.ts";
import { testnetSteps } from "./testnet.ts";

const START = 1_800_000_000;
const NEXT_YEAR = START + 365 * 86_400;
const account = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const [PLAIN, RUDE, STRANGE] = [account(0xa1), account(0xa2), account(0xa3)];
const [OWN, STRANGER] = [account(0xc1), account(0xc2)];
/** The first four bytes of `behave(uint8,uint8)`, which only the token has that suites can tell to misbehave. */
const BEHAVE = "cf2be682";
const abi = [
  {
    ...{ type: "function", name: "behave", stateMutability: "nonpayable", outputs: [] },
    inputs: ["texts", "balances"].map((name) => ({ name, type: "uint8", internalType: "enum RudeToken.Manners" })),
  },
];

let database: TestDatabase;
let test: TestContext;
let context: OpsContext;
/** What the contract has of each token. It owes 1,000 of each. */
let balances: Map<Address, bigint>;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  const folder = mkdtempSync(join(tmpdir(), "watch-"));
  mkdirSync(join(folder, "out/TestTokens.sol"), { recursive: true });
  const code = { object: "0x" };
  const artifact = JSON.stringify({ abi, bytecode: code, deployedBytecode: code });
  writeFileSync(join(folder, "out/TestTokens.sol/RudeToken.json"), artifact);
  test = testContext(database, { CONTRACTS_DIR: folder });
  const { chain } = test;
  const codes: Record<Address, Hex> = { [RUDE]: `0x6080604063${BEHAVE}1461` };
  const getCode = async ({ address }: { address: Address }) => codes[address] ?? "0x60806040";
  const client = { ...chain.client, getCode } as unknown as PublicClient;
  context = { ...test.context, client, wallets: { tests: [{ account: { address: OWN } }] } } as unknown as OpsContext;

  // None of these locks pays anything before next year.
  const all = [PLAIN, RUDE, STRANGE].map((token, i) => ({
    ...{ id: BigInt(i + 1), token, creator: token === STRANGE ? STRANGER : OWN, beneficiary: account(0xb1) },
    ...{ total: 1_000n, startAt: NEXT_YEAR, cliffAt: NEXT_YEAR, duration: 86_400, transferable: false },
    ...{ createdTx: toHex(i, { size: 32 }), createdBlock: 5n, createdAt: new Date(START * 1_000) },
  }));
  await database.db.insert(locks).values(all);
  await database.db.insert(chainCursors).values({ stream: "locks", firstBlock: 0n, nextBlock: 900n, headBlock: 990n });
  // Everybody knows that these tokens are in trouble. For the audit alone that is no news, and it passes.
  const known = { command: "lock-audit", commit: "c".repeat(40), passed: true, finishedAt: new Date() };
  const summary = { troubled: [PLAIN, RUDE, STRANGE], all: { count: 3, hash: "of these three" } };
  await database.db.insert(opsRuns).values({ ...known, summary });
  balances = new Map([PLAIN, RUDE, STRANGE].map((token) => [token, 1_000n]));
  chain.contracts.set(
    LOCKS,
    contract(locksAbi, {
      lockCount: () => 3n,
      getLock: (id: bigint) => {
        const { startAt, cliffAt, duration, ...lock } = all[Number(id) - 1] as (typeof all)[number];
        const times = { start: BigInt(startAt), cliff: BigInt(cliffAt), duration: BigInt(duration) };
        return { ...lock, ...times, released: 0n };
      },
      pendingBeneficiary: () => ETH,
      lockedOf: () => 1_000n,
    }),
  );
  for (const token of balances.keys()) {
    chain.contracts.set(token, contract(erc20Abi, { balanceOf: () => balances.get(token) ?? 0n }));
  }
});
afterEach(async () => {
  rmSync(context.env.CONTRACTS_DIR, { recursive: true });
  test.close();
  await database.close();
});

/** Watches for a day of the chain's time. Returns what the step has written down. */
async function watch(onKeep: (detail: Detail) => void = () => {}): Promise<Detail> {
  const { chain } = test;
  const onRest = (ms: number) => {
    chain.timestamp += BigInt(ms / 1_000);
  };
  const { attempt } = attemptWith({}, { onKeep, onRest });
  const step = testnetSteps(context, {} as Parameters<typeof testnetSteps>[1]).find(({ id }) => id === "T7");
  await step?.run(attempt);
  return attempt.detail;
}

describe("the watch over the test network", () => {
  it("ends after 24 audits, an hour apart, if the contract has every token that it owes", async () => {
    const { audits, note } = await watch();
    expect([audits, Number(test.chain.timestamp) - START]).toEqual([24, 24 * 3_600]);
    expect(note).toBe(
      "24 audits found no difference. All 0 test locks that have ended paid everything, and 2 longer ones have paid what was due",
    );
  });

  it("fails if the contract has lost some of a token of Kireal's own test locks", async () => {
    balances.set(PLAIN, 999n);
    const lost = `The contract has less than it owes of these tokens: ${PLAIN}`;
    await expect(watch()).rejects.toThrow(lost);
    // Also if that happened with the very last payments, after the last audit.
    balances.set(PLAIN, 1_000n);
    const loseLater = ({ audits }: Detail) => {
      if (audits === 24) balances.set(PLAIN, 0n);
    };
    await expect(watch(loseLater)).rejects.toThrow(lost);
  });

  it("doesn't mind tokens that are made to misbehave, or that belong to somebody else", async () => {
    balances.set(RUDE, 0n);
    balances.set(STRANGE, 0n);
    expect((await watch()).audits).toBe(24);
  });
});
