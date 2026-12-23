import { pageOf, reportItem } from "@kireal/api/schemas";
import { settings } from "@kireal/db";
import type { Hex } from "@kireal/engine";
import { reportsAbi } from "@kireal/engine/abi";
import type { Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { parseAbi, type TransactionReceipt } from "viem";
import { anchorReport, createLock, releaseLock } from "../acceptance/web/canary.ts";
import { stageOf } from "../acceptance/web/ops.ts";
import { seeEverything } from "../acceptance/web/preview.ts";
import { Site } from "../acceptance/web/site.ts";
import { TestWallet } from "../acceptance/web/wallet.ts";
import type { OpsContext } from "../context.ts";
import { Api } from "../lib/api.ts";
import { write } from "../lib/calls.ts";
import { chainClock } from "../lib/clock.ts";
import { costOf, giveBack, topUp } from "../lib/funding.ts";
import { hasCode } from "../lib/infra-state.ts";
import { lockEventsIn } from "../lib/locks.ts";
import { checkPayment, endOf, locksBy, type OwnLock } from "../lib/own-locks.ts";
import type { Wallet } from "../lib/wallets.ts";
import type { Attempt } from "./steps.ts";

/** In wei: 0.0001 ETH, so that a mistake costs next to nothing. */
export const CANARY_AMOUNT = 10n ** 14n;
/** Wrapping, approving, locking, releasing twice, anchoring, unwrapping, and sending the rest back. */
export const CANARY_GAS = 1_200_000n;
const HOUR = 3_600n;

const wethAbi = parseAbi([
  "function deposit() payable",
  "function withdraw(uint256 amount)",
  "function balanceOf(address owner) view returns (uint256)",
]);

/** Its own wallet in production. The rehearsal has none, so one of the test wallets does the same there. */
export function canaryWallet({ wallets }: OpsContext): Wallet {
  const wallet = wallets.canary ?? wallets.tests[0];
  if (!wallet) throw new Error("There is no wallet for the canary here");
  return wallet;
}
const wethOf = ({ client, chain }: OpsContext, wallet: Wallet) =>
  client.readContract({
    address: chain.uniswap.weth,
    abi: wethAbi,
    functionName: "balanceOf",
    args: [wallet.account.address],
  });
/** The canary's locks. No other test locks WETH. */
const canaryLocks = async (context: OpsContext) =>
  (await locksBy(context, [canaryWallet(context)])).filter(({ token }) => token === context.chain.uniswap.weth);

const isUnfinished = ({ released, total }: OwnLock) => released < total;

/** What the canary already has, in wei, so that nobody is asked for it again. */
export async function canaryHolds(context: OpsContext): Promise<bigint> {
  const wallet = canaryWallet(context);
  const [ether, wrapped] = await Promise.all([
    context.client.getBalance({ address: wallet.account.address }),
    wethOf(context, wallet),
  ]);
  return ether + wrapped;
}
/** Whether the amount for the canary is in a lock right now. */
export async function canaryIsLocked(context: OpsContext): Promise<boolean> {
  return (await hasCode(context.client, context.contracts.locks)) && (await canaryLocks(context)).some(isUnfinished);
}

/**
 * docs/12 section 7: locks a little WETH through the website, which only opens for this visitor yet, releases it in the
 * middle and at the end, anchors a report, and takes everything back. An attempt that was stopped goes on with its lock.
 */
export async function runCanary(context: OpsContext, wait: Attempt["wait"]): Promise<{ note: string; tx: Hex | null }> {
  const { client, chain, contracts, log } = context;
  const wallet = canaryWallet(context);
  const me = wallet.account.address;
  const { weth } = chain.uniswap;
  const clock = await chainClock(context);
  const unfinished = async () => (await canaryLocks(context)).find(isUnfinished);

  let lock = await unfinished();
  let tx: Hex | null = null;
  if (!lock) {
    const wrapped = await wethOf(context, wallet);
    const missing = wrapped < CANARY_AMOUNT ? CANARY_AMOUNT - wrapped : 0n;
    await topUp(context, wallet, missing + costOf(CANARY_GAS, await client.getGasPrice()));
    if (missing > 0n) {
      await write(client, wallet, { address: weth, abi: wethAbi, functionName: "deposit", args: [], value: missing });
    }
    const start = (await clock.now()) - HOUR;
    const line = { token: weth, decimals: 18, beneficiary: me, amount: CANARY_AMOUNT, start, end: start + 2n * HOUR };
    const receipt = await onSite(context, wallet, "canary-create", (site, page) => createLock(site, page, line));
    tx = receipt.transactionHash;
    lock = await unfinished();
    if (!lock) throw new Error("The website says that the lock exists, but it isn't in the contract");
    if (lock.total !== CANARY_AMOUNT || lock.start !== start || lock.duration !== 2n * HOUR) {
      throw new Error("The lock in the contract isn't the one from the website");
    }
  }
  // Public lists are about other people's locks.
  await hideLocks(
    context,
    (await canaryLocks(context)).map(({ id }) => id),
  );

  const pay = async (current: OwnLock): Promise<OwnLock> => {
    const { id } = current;
    const receipt = await onSite(context, wallet, "canary-release", (site, page) => releaseLock(site, page, id));
    const [payment] = lockEventsIn(receipt, contracts.locks, "LockReleased");
    const { timestamp } = await client.getBlock({ blockNumber: receipt.blockNumber });
    checkPayment(current, payment?.args.amount, timestamp);
    const released = current.released + (payment?.args.amount ?? 0n);
    log.info({ lock: String(id), released: String(released), at: String(timestamp) }, "the canary's lock has paid");
    return { ...current, released };
  };
  const isLate = lock.released === 0n && endOf(lock) <= (await clock.now());
  if (lock.released === 0n) lock = await pay(lock);
  if (isLate) throw new Error("The lock had already ended, so it couldn't pay in the middle");
  for (;;) {
    const left = endOf(lock) - (await clock.now());
    if (left <= 0n) break;
    if (clock.skip) await clock.skip(left);
    else
      await wait("The lock has paid the first half. The rest follows at its end", Math.min(Number(left), 300) * 1_000);
  }
  lock = await pay(lock);
  if (lock.released !== lock.total) throw new Error(`Lock ${lock.id} has ended, but it didn't pay everything`);

  const [report] = (await new Api(context).get("/v1/reports?limit=1", pageOf(reportItem))).items;
  if (!report) throw new Error("There is no report to anchor");
  const about = { address: contracts.reports, abi: reportsAbi, functionName: "hasAnchored" } as const;
  const isAnchored = () => client.readContract({ ...about, args: [report.hash, me] });
  if (!(await isAnchored())) {
    await onSite(context, wallet, "canary-anchor", (site, page) => anchorReport(site, page, report.hash));
    if (!(await isAnchored())) throw new Error("The website says that the report is anchored, but it isn't");
  }

  if ((await wethOf(context, wallet)) < CANARY_AMOUNT) throw new Error("The canary didn't get everything back");
  const note = `Lock ${lock.id} paid the right amount in the middle and at the end, and a report was anchored`;
  const isBack = await returnRest(context);
  return { note: isBack ? note : `${note}. What is left of the funds is still in the canary's wallet`, tx };
}

/**
 * Does one thing on the website with the canary's wallet, and returns the receipt of its last transaction. The website
 * shows the locks to this visitor even if they're still closed.
 */
async function onSite(
  context: OpsContext,
  wallet: Wallet,
  name: string,
  act: (site: Site, page: Page) => Promise<void>,
): Promise<TransactionReceipt> {
  const { client, env, log } = context;
  const sent: Hex[] = [];
  const sendTransaction = async (request: Parameters<Wallet["sendTransaction"]>[0]) => {
    const hash = await wallet.sendTransaction(request);
    log.info({ tx: hash, for: name }, "the canary has sent a transaction");
    sent.push(hash);
    return hash;
  };
  const signer = new TestWallet({ ...wallet, sendTransaction } as Wallet, client);
  const site = await Site.open(stageOf(context));
  try {
    // What the browser complains about is the business of the suite "web". Here only the funds count.
    await site.visit({ name, wallet: signer, allow: /./ }, async (page) => {
      await seeEverything(page, env.WEB_URL, env.PREVIEW_SECRET);
      await act(site, page);
    });
  } finally {
    await site.close();
  }
  const hash = sent.at(-1);
  if (!hash) throw new Error("The website says that it's done, but the wallet didn't send anything");
  return client.waitForTransactionReceipt({ hash, timeout: 60_000 });
}

async function hideLocks({ database: { db } }: OpsContext, ids: readonly bigint[]): Promise<void> {
  const [row] = await db.select().from(settings).where(eq(settings.key, "hidden_locks"));
  const known = Array.isArray(row?.value) ? row.value.map(String) : [];
  const value = [...new Set([...known, ...ids.map(String)])];
  await db
    .insert(settings)
    .values({ key: "hidden_locks", value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

/**
 * Unwraps what the canary has and sends it to the Treasury, so that the owner finds everything in one place. The
 * contracts have done their work by then, so if this doesn't work, the launch goes on. Returns whether it did.
 */
export async function returnRest(context: OpsContext): Promise<boolean> {
  const { chain, client, life, log } = context;
  const wallet = canaryWallet(context);
  try {
    const amount = await wethOf(context, wallet);
    const weth = { address: chain.uniswap.weth, abi: wethAbi } as const;
    if (amount > 0n) await write(client, wallet, { ...weth, functionName: "withdraw", args: [amount] });
    await giveBack(context, wallet);
    return true;
  } catch (err) {
    life.signal.throwIfAborted();
    log.warn({ err }, "the canary couldn't send the rest back to the Treasury");
    return false;
  }
}
