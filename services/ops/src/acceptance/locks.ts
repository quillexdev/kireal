import { lockDetail, type Report, tokenSchema } from "@kireal/api/schemas";
import { erc20Abi } from "@kireal/chain";
import { chainCursors } from "@kireal/db";
import { type Address, vested } from "@kireal/engine";
import { locksAbi, reportsAbi } from "@kireal/engine/abi";
import { sleep } from "@kireal/service-shared/shutdown";
import { eq } from "drizzle-orm";
import { bytesToHex, parseEther, type TransactionReceipt, zeroAddress } from "viem";
import type { OpsContext } from "../context.ts";
import { Api } from "../lib/api.ts";
import { refusalOf, write } from "../lib/calls.ts";
import { chainClock } from "../lib/clock.ts";
import { costOf, topUp } from "../lib/funding.ts";
import { infraAddress } from "../lib/infra.ts";
import { createLocks, readLock, releaseLock, type Schedule } from "../lib/locks.ts";
import { Market } from "../lib/market.ts";
import { approve, balanceOf, mint } from "../lib/test-tokens.ts";
import type { Wallet } from "../lib/wallets.ts";
import { ensure, equal, type Suite } from "./suite.ts";
import { longFile } from "./web/creating.ts";
import { stageOf } from "./web/ops.ts";
import { Site } from "./web/site.ts";

const HOUR = 3_600n;
const DAY = 24n * HOUR;
/** What the pool of L7 holds: 0.00001 ETH. */
const POOL = 10n ** 13n;
const addressOf = (wallet: Wallet) => wallet.account.address.toLowerCase() as Address;

/**
 * docs/12 section 3. Every number is compared with the engine, down to the smallest unit. L6 goes through the website,
 * and all the others straight to the contract.
 */
export async function locksSuite(t: Suite, context: OpsContext): Promise<void> {
  const { client, contracts, database, life, wallets } = context;
  const { locks, reports } = contracts;
  const [creator, alice, bob, stranger] = wallets.tests as [Wallet, Wallet, Wallet, Wallet];
  if (!wallets.testInfra || !stranger) throw new Error("These cases need the test wallets");
  const infra = addressOf(wallets.testInfra);
  const plain = infraAddress(infra, "plainToken");
  const clock = await chainClock(context);
  const api = new Api(context);

  const gasPrice = await client.getGasPrice();
  await topUp(context, creator, costOf(90_000_000n, gasPrice) + 2n * POOL);
  for (const wallet of [alice, bob, stranger]) await topUp(context, wallet, costOf(2_000_000n, gasPrice));

  /** Gives the creator tokens that KirealLocks may take. */
  const prepare = async (token: Address, amount: bigint) => {
    await mint(client, creator, token, amount);
    await approve(client, creator, token, locks, amount);
  };
  const lockedOf = (token: Address) =>
    client.readContract({ address: locks, abi: locksAbi, functionName: "lockedOf", args: [token] });
  const pendingOf = (id: bigint) =>
    client.readContract({ address: locks, abi: locksAbi, functionName: "pendingBeneficiary", args: [id] });
  const refusedRelease = (id: bigint, from = stranger) =>
    refusalOf(client, from, { address: locks, abi: locksAbi, functionName: "release", args: [id] });

  /** Waits until the indexer has read a block, then asks the API about these locks. */
  const indexed = async ({ blockNumber }: TransactionReceipt, ids: readonly bigint[]) => {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const [cursor] = await database.db.select().from(chainCursors).where(eq(chainCursors.stream, "locks"));
      if (cursor && cursor.headBlock >= blockNumber) break;
      ensure(Date.now() < deadline, `The indexer didn't reach block ${blockNumber} within a minute`);
      await sleep(500, life.signal);
    }
    return Promise.all(ids.map((id) => api.get(`/v1/locks/${id}`, lockDetail)));
  };
  const now = await clock.now();
  const schedule = (values: Partial<Schedule>): Schedule => ({
    beneficiary: addressOf(alice),
    amount: parseEther("1000"),
    start: now - HOUR,
    cliff: now - HOUR,
    duration: 30n * DAY,
    transferable: false,
    ...values,
  });

  await t.test("L1", "1 lock and 100 locks in one transaction", async () => {
    const gas: string[] = [];
    for (const [token, count] of [
      [plain, 1],
      [plain, 100],
      [infraAddress(infra, "noReturnToken"), 3],
    ] as const) {
      const schedules = Array.from({ length: count }, (_, i) =>
        schedule({
          beneficiary: addressOf(i % 2 === 0 ? alice : bob),
          amount: 10n ** 15n + BigInt(i) * 7_777_777n,
          // On a real test network, all of them end within the day in which it's being watched.
          cliff: now + BigInt(i) * 300n,
          duration: 2n * HOUR + BigInt(i) * 601n,
          transferable: i % 3 === 0,
        }),
      );
      const sum = schedules.reduce((total, s) => total + s.amount, 0n);
      await prepare(token, sum);
      const [balance, owed] = await Promise.all([balanceOf(client, token, locks), lockedOf(token)]);
      const { ids, receipt } = await createLocks(client, creator, locks, token, schedules);
      equal(ids.length, count, "events");
      equal(await balanceOf(client, token, locks), balance + sum, "tokens in KirealLocks");
      equal(await lockedOf(token), owed + sum, "lockedOf");
      const shown = await indexed(receipt, ids);
      const { timestamp } = await client.getBlock({ blockNumber: receipt.blockNumber });
      const about = { address: token, abi: erc20Abi } as const;
      const [symbol, name, decimals] = await Promise.all([
        client.readContract({ ...about, functionName: "symbol" }),
        client.readContract({ ...about, functionName: "name" }),
        client.readContract({ ...about, functionName: "decimals" }),
      ]);
      for (const [i, { amount, start, cliff, ...rest }] of schedules.entries()) {
        const { released, total, ...onChain } = await readLock(client, locks, ids[i] as bigint);
        const wanted = { token, creator: addressOf(creator), start, cliff, ...rest };
        const lower = { token: onChain.token, creator: onChain.creator, beneficiary: onChain.beneficiary };
        for (const [key, value] of Object.entries(lower)) Object.assign(onChain, { [key]: value.toLowerCase() });
        equal({ ...onChain }, wanted, `lock ${ids[i]} on the chain`);
        equal([total, released], [amount, 0n], `amounts of lock ${ids[i]}`);
        const { asOf, ...lock } = shown[i] as (typeof shown)[number];
        const { beneficiary, duration, transferable } = rest;
        const [created, now] = [Number(timestamp), BigInt(asOf)];
        ensure(now >= timestamp, "The API answers with a time before the lock");
        equal(
          lock,
          {
            id: String(ids[i]),
            token: { address: token, symbol, name, decimals },
            creator: wanted.creator,
            beneficiary,
            pendingBeneficiary: null,
            total: String(amount),
            released: "0",
            vested: String(vested(amount, start, cliff, duration, now)),
            start: Number(start),
            cliff: Number(cliff),
            duration: Number(duration),
            end: Number(start + duration),
            transferable,
            createdAt: created,
            createdTx: receipt.transactionHash,
            events: [
              {
                kind: "created",
                account: beneficiary,
                amount: String(amount),
                tx: receipt.transactionHash,
                at: created,
              },
            ],
            eventCount: 1,
          },
          `lock ${ids[i]} in the API`,
        );
      }
      gas.push(`${count}: ${receipt.gasUsed} gas`);
    }
    return gas.join(", ");
  });

  await t.test("L2", "releases before the cliff, at the cliff, in the middle and after the end", async () => {
    const total = parseEther("777") + 1n;
    await prepare(plain, total * 3n);
    const start = now - HOUR;
    const seen: string[] = [];
    // The contract pays what the engine says has vested by the time of the block, minus what it already paid.
    const release = async (id: bigint, s: Schedule, paid: bigint, gas?: bigint) => {
      const before = await balanceOf(client, plain, s.beneficiary);
      const { amount, at, receipt } = await releaseLock(client, stranger, locks, id, gas);
      const due = vested(s.amount, s.start, s.cliff, s.duration, at) - paid;
      equal(amount, due, `release of lock ${id}, ${at - s.start} s after its start`);
      equal(await balanceOf(client, plain, s.beneficiary), before + amount, "balance of the beneficiary");
      seen.push(`${at - s.start} s: ${amount}`);
      return { paid: paid + amount, receipt };
    };
    const schedules = [
      // Has only a part to pay now, and ends within hours.
      schedule({ amount: total, start, cliff: start + HOUR / 2n, duration: 2n * HOUR }),
      // Ended before it was made.
      schedule({ amount: total, start: now - 3n * HOUR, cliff: now - 3n * HOUR, duration: HOUR }),
      // Its cliff is still ahead.
      schedule({ amount: total, start, cliff: now + HOUR, duration: 3n * HOUR }),
    ] as const;
    const { ids } = await createLocks(client, creator, locks, plain, schedules);
    const [middle, ended, waiting] = ids as [bigint, bigint, bigint];

    equal((await release(ended, schedules[1], 0n)).paid, total, "everything from the lock that has ended");
    equal(await refusedRelease(ended), "NothingToRelease", "a second release after the end");
    let { paid } = await release(middle, schedules[0], 0n);
    ensure(paid > 0n && paid < total, "The middle of a schedule pays a part");
    equal(await refusedRelease(waiting), "NothingToRelease", "a release before the cliff");
    const vestedAt = (id: bigint, timestamp: bigint) =>
      client.readContract({ address: locks, abi: locksAbi, functionName: "vestedAt", args: [id, timestamp] });
    const { cliff } = schedules[2];
    equal(await vestedAt(waiting, cliff - 1n), 0n, "vested one second before the cliff");
    equal(await vestedAt(waiting, cliff), vested(total, start, cliff, 3n * HOUR, cliff), "vested at the cliff");
    if (!clock.at) return `${seen.join(", ")}. The rest is released while the network is being watched`;

    // Only the private chain can put a transaction into the exact second.
    const gas = 300_000n;
    const early = await clock
      .at(cliff - 1n, () => releaseLock(client, stranger, locks, waiting, gas))
      .then(
        () => "paid",
        (error: Error) => error.message,
      );
    ensure(/failed on the chain/.test(early), `One second before the cliff: ${early}`);
    const atCliff = await clock.at(cliff, () => release(waiting, schedules[2], 0n, gas));
    const end = schedules[2].start + schedules[2].duration;
    const last = await clock.at(end, () => release(waiting, schedules[2], atCliff.paid, gas));
    equal(last.paid, total, "everything at the end");
    ({ paid } = await release(middle, schedules[0], paid));
    equal(paid, total, "everything from the lock that was released in the middle");
    const [shown] = await indexed(last.receipt, [waiting]);
    equal([shown?.released, shown?.vested], [String(total), String(total)], "released according to the API");
    equal(
      shown?.events.map(({ kind, amount }) => [kind, amount]),
      [
        ["released", String(total - atCliff.paid)],
        ["released", String(atCliff.paid)],
        ["created", String(total)],
      ],
      "the history in the API",
    );
    return seen.join(", ");
  });

  await t.test("L3", "somebody else releases, and the beneficiary gets the tokens", async () => {
    const amount = parseEther("5");
    await prepare(plain, amount);
    const s = schedule({
      beneficiary: addressOf(bob),
      amount,
      start: now - 2n * HOUR,
      cliff: now - HOUR,
      duration: HOUR,
    });
    const { ids } = await createLocks(client, creator, locks, plain, [s]);
    const [before, own] = await Promise.all([bob, stranger].map((w) => balanceOf(client, plain, addressOf(w))));
    const { beneficiary } = await releaseLock(client, stranger, locks, ids[0] as bigint);
    equal(beneficiary, addressOf(bob), "receiver in the event");
    equal(await balanceOf(client, plain, addressOf(bob)), (before as bigint) + amount, "balance of the beneficiary");
    equal(await balanceOf(client, plain, addressOf(stranger)), own as bigint, "balance of the caller");
    return `${amount} went to the beneficiary, nothing to the caller`;
  });

  await t.test("L4", "a lock changes hands in two steps, and only if it may", async () => {
    const amount = parseEther("9");
    await prepare(plain, 2n * amount);
    const ending = { amount, start: now - 2n * HOUR, cliff: now - 2n * HOUR, duration: HOUR };
    const { ids } = await createLocks(client, creator, locks, plain, [
      schedule({ ...ending, transferable: true }),
      schedule({ ...ending, transferable: false }),
    ]);
    const [movable, fixed] = ids as [bigint, bigint];
    const offer = (id: bigint, to: Address) =>
      ({ address: locks, abi: locksAbi, functionName: "transferBeneficiary", args: [id, to] }) as const;
    const accept = (id: bigint) =>
      ({ address: locks, abi: locksAbi, functionName: "acceptBeneficiary", args: [id] }) as const;

    equal(await refusalOf(client, alice, offer(fixed, addressOf(bob))), "NotTransferable", "offering a fixed lock");
    equal(
      await refusalOf(client, creator, offer(movable, addressOf(bob))),
      "NotBeneficiary",
      "an offer by the creator",
    );
    equal(await refusalOf(client, bob, accept(movable)), "NotBeneficiary", "accepting without an offer");
    const offered = await write(client, alice, offer(movable, addressOf(bob)));
    equal((await pendingOf(movable)).toLowerCase(), addressOf(bob), "who the lock is offered to");
    equal((await indexed(offered, [movable]))[0]?.pendingBeneficiary, addressOf(bob), "the offer in the API");
    equal(await refusalOf(client, stranger, accept(movable)), "NotBeneficiary", "somebody else accepts");
    const withdrawn = await write(client, alice, offer(movable, zeroAddress));
    equal((await indexed(withdrawn, [movable]))[0]?.pendingBeneficiary, null, "the withdrawn offer in the API");
    equal(await refusalOf(client, bob, accept(movable)), "NotBeneficiary", "accepting a withdrawn offer");
    await write(client, alice, offer(movable, addressOf(bob)));
    const accepted = await write(client, bob, accept(movable));
    const [moved] = await indexed(accepted, [movable]);
    equal([moved?.beneficiary, moved?.pendingBeneficiary], [addressOf(bob), null], "the new beneficiary in the API");
    const paid = await releaseLock(client, stranger, locks, movable);
    equal([paid.beneficiary, paid.amount], [addressOf(bob), amount], "who the release paid");
    const [after] = await indexed(paid.receipt, [movable]);
    equal(
      after?.events.map(({ kind, account }) => [kind, account]),
      [
        ["released", addressOf(bob)],
        ["transferred", addressOf(bob)],
        ["offered", addressOf(bob)],
        ["offered", zeroAddress],
        ["offered", addressOf(bob)],
        ["created", addressOf(alice)],
      ],
      "the history in the API",
    );
    return "offered, withdrawn, offered again, accepted and paid to the new beneficiary";
  });

  await t.test("L5", "a token that takes a fee is refused, and nothing moves", async () => {
    const token = infraAddress(infra, "feeToken");
    await prepare(token, parseEther("10"));
    const balances = () =>
      Promise.all([balanceOf(client, token, addressOf(creator)), balanceOf(client, token, locks), lockedOf(token)]);
    const before = await balances();
    const args = [token, [schedule({ amount: parseEther("10") })]] as const;
    const refusal = await refusalOf(client, creator, { address: locks, abi: locksAbi, functionName: "create", args });
    equal(refusal, "UnsupportedToken", "creating a lock");
    equal(await balances(), before, "balances");
    return "UnsupportedToken";
  });

  await t.test("L6", "a file with 250 lines has 3 errors, and then becomes 250 locks in 3 transactions", async () => {
    const site = await Site.open(stageOf(context));
    try {
      const { ids, receipts, schedules } = await longFile(site, creator, plain);
      const [first, , last] = receipts as [TransactionReceipt, TransactionReceipt, TransactionReceipt];
      const shown = await indexed(last, ids);
      equal(
        shown.map(({ id, beneficiary, total, start, cliff, duration, transferable }) => ({
          id: BigInt(id),
          beneficiary,
          amount: BigInt(total),
          start: BigInt(start),
          cliff: BigInt(cliff),
          duration: BigInt(duration),
          transferable,
        })),
        schedules.map(({ beneficiary, ...terms }, i) => ({
          id: ids[i],
          beneficiary: beneficiary.toLowerCase(),
          ...terms,
        })),
        "all 250 locks in the API",
      );
      return `locks ${ids[0]} to ${ids.at(-1)}. The first transaction used ${first.gasUsed} gas`;
    } finally {
      await site.close();
    }
  });

  await t.test("L7", "locked tokens leave the report, and the next 90 days show when they come back", async () => {
    const market = new Market(context, creator);
    const supply = parseEther("1000000");
    const token = market.token({ supply });
    market.wrap(2n * POOL);
    const position = { from: -6_000, to: 120_000, quote: POOL };
    market.v3({ token, quoteToken: market.infra.weth, fee: 3_000, spacing: 60, positions: [position] });
    await market.build();
    const before = await api.report(token, "ETH");

    const schedules = [
      // Has its cliff in five days, and ends in thirty.
      schedule({ amount: supply / 2n, start: now - 10n * DAY, cliff: now + 5n * DAY, duration: 40n * DAY }),
      // Pays something every day, and ends after the 90 days.
      schedule({ amount: supply / 5n + 1n, start: now, cliff: now, duration: 200n * DAY }),
      // Has ended. Nobody has released it, but its tokens can be sold at any time.
      schedule({ amount: supply / 10n, start: now - 3n * DAY, cliff: now - 3n * DAY, duration: DAY }),
    ];
    const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);
    const total = sum(schedules.map(({ amount }) => amount));
    const vestedBy = (time: bigint) => sum(schedules.map((s) => vested(s.amount, s.start, s.cliff, s.duration, time)));
    await approve(client, creator, token, locks, total);
    const { ids, receipt } = await createLocks(client, creator, locks, token, schedules);
    await indexed(receipt, ids);

    // A report that is seconds old is given out again. So this asks until there is one from after the locks.
    let after: Report;
    const deadline = Date.now() + 90_000;
    for (;;) {
      after = await api.report(token, "ETH");
      if (BigInt(after.blockNumber) >= receipt.blockNumber) break;
      ensure(Date.now() < deadline, "There was no report from after the locks within 90 seconds");
      await sleep(3_000, life.signal);
    }
    const { timestamp } = await client.getBlock({ blockNumber: BigInt(after.blockNumber) });
    const locked = total - vestedBy(timestamp);
    equal(BigInt(before.sellable) - BigInt(after.sellable), locked, "how much less can be sold");
    equal(
      after.excluded.find(({ address }) => address === locks),
      { address: locks, reason: "lock", amount: String(locked) },
      "the row about locks",
    );
    equal(
      before.excluded.filter(({ address }) => address === locks).length,
      0,
      "rows about locks before there were any",
    );
    const { start, duration } = schedules[1] as Schedule;
    equal([before.lockedUntil, after.lockedUntil], [null, Number(start + duration)], "when the last token vests");
    const everything = (report: Report) => BigInt(report.sizes.at(-1)?.engine.out ?? 0);
    ensure(everything(after) < everything(before), "Selling less should pay less");

    const shown = await api.get(`/v1/tokens/${token}`, tokenSchema);
    const asOf = BigInt(shown.asOf);
    equal(
      shown.locks,
      { count: 3, active: 3, total: String(total), vested: String(vestedBy(asOf)), released: "0" },
      "the token's locks",
    );
    const end = asOf + 90n * DAY;
    const wanted: { day: number; amount: string }[] = [];
    let seen = vestedBy(asOf);
    for (let day = asOf - (asOf % DAY); day <= end; day += DAY) {
      const lastSecond = day + DAY - 1n;
      const now = vestedBy(lastSecond < end ? lastSecond : end);
      if (now > seen) wanted.push({ day: Number(day), amount: String(now - seen) });
      seen = now;
    }
    ensure(wanted.length > 85, `Only ${wanted.length} days have something`);
    equal(shown.unlocks, wanted, "what vests on each of the next 90 days");
    equal(shown.reports.ETH?.hash, after.hash, "the newest report on the token's page");
    return `${before.sellable} could be sold, now ${after.sellable}`;
  });

  await t.test("L8", "two wallets anchor the same report, and the first one stays first", async () => {
    const hash = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const block = await client.getBlockNumber();
    const call = { address: reports, abi: reportsAbi, functionName: "anchor", args: [hash, plain, block] } as const;
    await write(client, alice, call);
    const read = () =>
      client.readContract({ address: reports, abi: reportsAbi, functionName: "firstAnchor", args: [hash] });
    const first = await read();
    equal(first[0].toLowerCase(), addressOf(alice), "the first wallet");
    await write(client, bob, call);
    equal(await read(), first, "the first anchor after the second one");
    equal(await refusalOf(client, bob, call), "AlreadyAnchored", "the same wallet again");
    return `first at ${first[1]}`;
  });
}
