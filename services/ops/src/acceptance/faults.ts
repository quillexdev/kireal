import { existsSync, rmSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { jobSchema, type Report, reportSchema } from "@kireal/api/schemas";
import { cleanText } from "@kireal/chain";
import { alarms, heartbeats, reports } from "@kireal/db";
import { type Address, type ApiCode, computeReport } from "@kireal/engine";
import type { AlarmName } from "@kireal/service-shared/alarms";
import { sleep } from "@kireal/service-shared/shutdown";
import { count, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { indexRebuild } from "../commands/index-rebuild.ts";
import type { OpsContext } from "../context.ts";
import { backup, restoreTest } from "../jobs/backup.ts";
import { Api, Refused } from "../lib/api.ts";
import { type Channel, type Fault, requestsTo, whileLooking, withFaults } from "../lib/faults.ts";
import { type Manners, Market, type Position } from "../lib/market.ts";
import { balanceOf } from "../lib/test-tokens.ts";
import { launchSuite } from "./launch.ts";
import { ensure, equal, type Suite } from "./suite.ts";
import { stageOf } from "./web/ops.ts";
import { recompute } from "./web/report.ts";
import { Site, says, settle, until } from "./web/site.ts";

/** What a pool holds: 0.00001 ETH. */
const E = 10n ** 13n;
const SUPPLY = 10n ** 24n;
const TIER = { fee: 3_000, spacing: 60 } as const;
const WIDE: readonly Position[] = [{ from: -6_000, to: 120_000, quote: E }];

/** F6: so many requests at once, about so many tokens. */
const REQUESTS = 200;
const TOKENS = 25;
/** docs/07 section 1. */
const NEW_REPORTS_A_MINUTE = 6;

/** What only somebody with a shell in the reporter's container can do. */
type Hand = "change-engine" | "restore-engine" | "kill-reporter";

/**
 * docs/12 section 5: everything that can go wrong around Kireal, one thing at a time. It only runs on the private
 * chain, and it repairs whatever it breaks. F1 and F7 need a hand in the reporter's container, so this is started with
 * `node scripts/ops.mjs rehearsal acceptance faults`. F9 empties the whole environment, so it comes last.
 */
export async function faultsSuite(t: Suite, context: OpsContext): Promise<void> {
  const { client, database, env, life, log } = context;
  const { db } = database;
  const { play, ...stage } = stageOf(context);
  if (env.APP_ENV !== "rehearsal" || !play) throw new Error("Only the rehearsal environment may break");
  const api = new Api(context);
  const pictures = `${env.DATA_DIR}/faults`;

  /** Asks whoever has started this suite to do something, and waits until it's done. */
  const lend = async (hand: Hand): Promise<void> => {
    const done = `${env.DATA_DIR}/hand-${hand}`;
    rmSync(done, { force: true });
    log.info({ hand }, "needs a hand");
    await until(`"${hand}" by scripts/ops.mjs`, async () => existsSync(done), 180);
    rmSync(done);
  };
  /** Builds something with a wallet that nobody else uses meanwhile. */
  const build = <T>(plan: (market: Market) => T): Promise<T> =>
    play.withWallet(async (wallet) => {
      const market = new Market(context, wallet);
      market.wrap(2n * E);
      const planned = plan(market);
      await market.build();
      return planned;
    });
  const tokenWithPool = (rude?: { readonly name: string; readonly symbol: string }) =>
    build((market) => {
      const token = market.token({ supply: SUPPLY, ...(rude ? { rude } : {}) });
      return { token, pool: market.v3({ token, quoteToken: market.infra.weth, ...TIER, positions: WIDE }) };
    });

  /** A report that somebody waits for, or why there is none. */
  const outcomeOf = async (report: Promise<Report>): Promise<Report | Refused> => {
    try {
      return await report;
    } catch (error) {
      if (error instanceof Refused) return error;
      throw error;
    }
  };
  const outcome = (token: Address) => outcomeOf(api.report(token, "ETH"));
  const jobOf = (id: string) => api.get(`/v1/jobs/${id}`, jobSchema);
  const reportOf = async (id: string) => api.get(`/v1/reports/${await api.wait(id)}`, reportSchema);
  /** Asks for a report, and comes back with its job when that is in the middle of reading. */
  const beginReading = async (token: Address): Promise<string> => {
    const answer = await api.fetch(`/v1/tokens/${token}/reports`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quote: "ETH" }),
    });
    const { jobId } = z.object({ jobId: z.string() }).parse(await answer.json());
    await until("The start of the report", async () => {
      const { state, blockNumber } = await jobOf(jobId);
      // Every job that runs says that it's reading. Only one that a node has already answered knows its block.
      return state === "reading" && blockNumber !== null;
    });
    return jobId;
  };
  /** Fails unless there is no report, for exactly this reason. */
  const refuses = async (token: Address, code: ApiCode): Promise<void> => {
    const answer = await outcome(token);
    ensure(answer instanceof Refused, `There is a report, and not ${code}`);
    equal(answer.code, code, "why there is no report");
    equal(await reportsOf([token]), 0, "reports in the database");
  };
  const reportsOf = async (tokens: readonly Address[]): Promise<number> => {
    const [row] = await db.select({ count: count() }).from(reports).where(inArray(reports.token, tokens));
    return row?.count ?? 0;
  };
  /** Fails unless everything is as if nothing had happened: two sources, two engines, and Uniswap's quoter agree. */
  const isWhole = (report: Report): void =>
    equal([report.sources, report.chainCheck], [2, "match"], "sources and chain check");
  const works = async (token: Address): Promise<Report> => {
    // A node that has just come back can need a moment.
    const report = await until("A report after the repair", async () => {
      const answer = await outcome(token);
      return answer instanceof Refused ? null : answer;
    });
    isWhole(report);
    return report;
  };
  const timesOf = async (name: AlarmName): Promise<number> => {
    const [row] = await db.select({ times: alarms.times }).from(alarms).where(eq(alarms.name, name));
    return row?.times ?? 0;
  };
  /** A service that is alive says so in the database, twice a minute. */
  const areAlive = async (): Promise<void> => {
    const rows = await db
      .select({ service: heartbeats.service, age: sql<number>`extract(epoch from now() - ${heartbeats.at})::int` })
      .from(heartbeats);
    const alive = rows.flatMap(({ service, age }) => (age < 90 ? [service] : [])).sort();
    equal(alive, ["api", "indexer", "reporter"], "services that are alive");
    const { status } = await api.fetch("/readyz");
    equal(status, 200, "what the API says about itself");
  };
  const visit = async <T>(run: (site: Site) => Promise<T>): Promise<T> => {
    const site = await Site.open({ ...stage, play, pictures });
    try {
      return await run(site);
    } finally {
      await site.close();
    }
  };

  await t.test("F1", "one wrong rounding in an engine: no report, and an alarm", async () => {
    const { token } = await tokenWithPool();
    const before = await timesOf("ENGINES_DISAGREE");
    await lend("change-engine");
    try {
      await refuses(token, "ENGINES_DISAGREE");
      await until("The alarm", async () => (await timesOf("ENGINES_DISAGREE")) === before + 1);
    } finally {
      await lend("restore-engine");
    }
    const { hash } = await works(token);
    return `refused with an alarm. With the right engine: ${hash}`;
  });

  await t.test("F2", "one source with a wrong balance: no report", async () => {
    const { token, pool } = await tokenWithPool();
    const balance = await balanceOf(client, token, pool.id);
    const word = (value: bigint) => value.toString(16).padStart(64, "0");
    const rewrite = [{ method: "eth_call", find: word(balance), replace: word(balance + 1n) }];
    await withFaults(context, { b: { rewrite } }, () => refuses(token, "SOURCES_DISAGREE"));
    const { hash } = await works(token);
    return `${balance} and ${balance + 1n} tokens in the pool: refused. Without the difference: ${hash}`;
  });

  await t.test("F3", "a node that goes away in the middle of a report", async () => {
    const seen: string[] = [];
    // Its spare is slow too. So there is time to see how far the report was when the node went away.
    const slow: Fault = { delayMs: 800 };
    // How many requests it still answers after the reading has begun. The indexer and the API ask it too.
    for (const downAfter of [0, 2, 4, 7, 10]) {
      const { token } = await tokenWithPool();
      const [stage, answer] = await withFaults(context, { a: slow, spare: slow }, async () => {
        const id = await beginReading(token);
        return withFaults(context, { a: { ...slow, downAfter } }, async () => {
          await until("The end of the node", async () => (await requestsTo(context, "a")) > downAfter);
          const { state } = await jobOf(id);
          return [state, await outcomeOf(reportOf(id))] as const;
        });
      });
      ensure(stage !== "done" && stage !== "failed", `The report was already ${stage} when the node went away`);
      if (answer instanceof Refused) {
        equal(answer.code, "UPSTREAM_UNAVAILABLE", `the refusal while ${stage}`);
        equal(await reportsOf([token]), 0, "reports in the database");
      } else isWhole(answer);
      const end = answer instanceof Refused ? "refused" : "a whole report";
      seen.push(`${downAfter} requests after the start, while ${stage}: ${end}`);
    }
    // Now its spare is gone too, and only the second source is left.
    const { token } = await tokenWithPool();
    const gone: Fault = { down: true };
    await withFaults(context, { a: gone, spare: gone }, () => refuses(token, "UPSTREAM_UNAVAILABLE"));
    await works(token);
    await areAlive();
    return `${seen.join(". ")}. Without any main node refused, and afterwards as always`;
  });

  await t.test("F4", "a changed byte in the database: the browser finds it", async () => {
    const { token } = await tokenWithPool();
    const { hash } = await api.report(token, "ETH");
    const where = eq(reports.hash, hash);
    const [row] = await db.select({ kept: reports.snapshotGzip }).from(reports).where(where);
    ensure(row !== undefined, "The report isn't in the database");
    const right = gunzipSync(row.kept).toString("latin1");
    // Another digit in the supply. The file still looks like any other one.
    const wrong = right.replace(/^(supply,\d+)(\d)/m, (_, digits, last) => `${digits}${(Number(last) + 1) % 10}`);
    ensure(wrong !== right && wrong.length === right.length, "The snapshot has no supply that could be changed");
    return visit(async (site) => {
      const verdict = (name: string) =>
        site.visit({ name }, async (page) => {
          await site.open(page, `/r/${hash}`);
          const said = await (await recompute(page)).innerText();
          await site.picture(page, name);
          return /^(No match|Match)/.exec(said.trim())?.[0];
        });
      await db
        .update(reports)
        .set({ snapshotGzip: gzipSync(Buffer.from(wrong, "latin1")) })
        .where(where);
      try {
        equal(await verdict("F4-changed"), "No match", "what the browser says about the changed snapshot");
      } finally {
        await db.update(reports).set({ snapshotGzip: row.kept }).where(where);
      }
      equal(await verdict("F4-restored"), "Match", "what the browser says about the right one");
      return "No match with one other digit, and Match without it";
    });
  });

  await t.test("F5", "tokens with bad manners: endless answers, no gas left, and names that are code", async () => {
    const [name, symbol] = ["<img src=x onerror=alert(1)>", "\u202E<script>\u0000\u2066KCAH</script>"] as const;
    const { token: nasty } = await tokenWithPool({ name, symbol });
    const report = await api.report(nasty, "ETH");
    isWhole(report);
    const texts = [cleanText(name), cleanText(symbol)];
    equal([report.token.name, report.token.symbol], texts, "the texts of the token");
    ensure(!/[\p{Cc}\p{Cf}]/u.test(texts.join("")), "There is an invisible character in the texts");
    await visit(async (site) => {
      for (const [i, path] of [`/t/${nasty}`, `/r/${report.hash}`, "/"].entries()) {
        await site.visit({ name: `F5-${i}`, width: 360 }, async (page) => {
          await page.exposeFunction("alert", () => Promise.reject(new Error("The name of the token ran as a script")));
          await site.open(page, path);
          await says(page, texts[1] as string);
          await settle(page);
          equal(await page.locator('img[src="x"], main script').count(), 0, "elements that came from the texts");
          const width = await page.evaluate(() => document.documentElement.scrollWidth);
          ensure(width <= 360, `The page is ${width} pixels wide on a phone`);
          await site.picture(page, `F5-${i}`);
        });
      }
    });

    const plain = { name: "Bad Manners", symbol: "BAD" };
    const seen: string[] = [];
    const behaves = async (texts: Manners, balances: Manners, check: (token: Address) => Promise<unknown>) => {
      const { token } = await tokenWithPool(plain);
      await build((market) => market.behave(token, texts, balances));
      const started = Date.now();
      await check(token);
      seen.push(`${texts} texts and ${balances} balances in ${Date.now() - started} ms`);
    };
    const hasNoTexts = async (token: Address) => {
      const report = await api.report(token, "ETH");
      isWhole(report);
      equal([report.token.name, report.token.symbol], [null, null], "the texts of the token");
    };
    await behaves("endless", "good", hasNoTexts);
    await behaves("greedy", "good", hasNoTexts);
    await behaves("good", "endless", (token) => refuses(token, "NOT_ERC20"));
    await behaves("good", "greedy", (token) => refuses(token, "NOT_ERC20"));
    await areAlive();
    await works((await tokenWithPool()).token);
    return `${texts.join(" and ")} are only text. ${seen.join(", ")}`;
  });

  await t.test("F6", `${REQUESTS} requests at once: one job for each token, and limits for visitors`, async () => {
    const tokens = await Promise.all(Array.from({ length: TOKENS }, () => play.newToken()));
    const ask = (signed: boolean) =>
      Promise.all(
        Array.from({ length: REQUESTS }, async (_, i) => {
          const token = tokens[i % TOKENS] as Address;
          const answer = await api.fetch(`/v1/tokens/${token}/reports`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ quote: "ETH" }),
            signed,
          });
          const body = z.object({ jobId: z.string().optional() }).parse(await answer.json());
          return { token, status: answer.status, retryAfter: answer.headers.get("retry-after"), ...body };
        }),
      );
    let slowest = 0;
    const lookAtApi = async () => {
      const started = performance.now();
      const { status } = await api.fetch("/healthz");
      equal(status, 200, "what the API says about itself under load");
      slowest = Math.max(slowest, performance.now() - started);
    };
    const seconds = await whileLooking(lookAtApi, 200, async () => {
      const started = Date.now();
      const answers = await ask(true);
      const accepted = answers.filter(({ status }) => status === 202);
      ensure(
        answers.every(({ status }) => status === 202 || status === 200),
        `Some of Kireal's own requests were refused: ${JSON.stringify(tally(answers.map(({ status }) => status)))}`,
      );
      const jobs = new Map(accepted.map(({ token, jobId }) => [jobId as string, token]));
      equal([jobs.size, new Set(jobs.values()).size], [TOKENS, TOKENS], "jobs, and the tokens that they're about");
      const hashes = await Promise.all([...jobs.keys()].map((id) => api.wait(id)));
      const seconds = ((Date.now() - started) / 1_000).toFixed(1);
      equal([new Set(hashes).size, await reportsOf(tokens)], [TOKENS, TOKENS], "reports, and rows in the database");
      return seconds;
    });

    // A report counts as new for half a minute. Whoever asks for it then doesn't need a job.
    await sleep(35_000, life.signal);
    const visitors = tally(
      (await ask(false)).map(({ status, retryAfter }) => (retryAfter ? `${status} later` : status)),
    );
    const { 202: made = 0, "429 later": later = 0 } = visitors;
    ensure(made <= NEW_REPORTS_A_MINUTE, `A visitor got ${made} new reports within a minute`);
    equal(made + later, REQUESTS, `answers that are one or the other, of ${JSON.stringify(visitors)}`);
    await areAlive();
    return `${TOKENS} jobs finished in ${seconds} s, the API answered within ${Math.round(slowest)} ms. A visitor got ${made} of ${REQUESTS}`;
  });

  await t.test("F7", "the reporter dies in the middle of a report", async () => {
    const { token } = await tokenWithPool();
    // So slow that the job is still running when somebody ends the process.
    const slow: Fault = { delayMs: 4_000 };
    const channels: readonly Channel[] = ["a", "spare", "b"];
    const id = await withFaults(context, Object.fromEntries(channels.map((name) => [name, slow])), async () => {
      const jobId = await beginReading(token);
      await lend("kill-reporter");
      const { state } = await jobOf(jobId);
      ensure(state !== "done" && state !== "failed", `The report was already ${state}`);
      return jobId;
    });
    const died = Date.now();
    const report = await reportOf(id);
    const seconds = Math.round((Date.now() - died) / 1_000);
    isWhole(report);
    const { rows } = await db.execute<{ retries: number }>(
      sql`select retry_count as retries from pgboss.job where id = ${id}::uuid`,
    );
    ensure((rows[0]?.retries ?? 0) >= 1, "The job was finished by the process that should have been dead");
    const kept = await db.select().from(reports).where(eq(reports.token, token));
    equal(kept.length, 1, "rows for the token");
    const [row] = kept;
    const again = computeReport(gunzipSync(row?.snapshotGzip as Uint8Array));
    equal([row?.hash, again.hash], [report.hash, report.hash], "the hash of the row, and of what it holds");
    await until(
      "A sign of life of the reporter",
      () =>
        areAlive().then(
          () => true,
          () => false,
        ),
      120,
    );
    return `the same job finished ${seconds} s later, with one whole row`;
  });

  await t.test("F8", "a restored backup, and an index from nothing", async () => {
    const kept = await backup(context);
    const restored = await restoreTest(context);
    equal([kept.passed, restored.passed], [true, true], "the backup and its copy");
    const rebuilt = await indexRebuild(context, []);
    ensure(rebuilt.passed, "The index that was built from nothing is another one");
    const { rows } = z.object({ rows: z.record(z.string(), z.number()) }).parse(restored.summary);
    ensure((rows.reports ?? 0) > 0 && (rows.locks ?? 0) > 0, "The backup has no reports or no locks");
    return `the same in the copy: ${Object.entries(rows)
      .map(([table, n]) => `${n} ${table}`)
      .join(", ")}`;
  });

  // Every part of the launch is a case of its own.
  await launchSuite(t, context, { interrupted: true, prefix: "F9-" });
}

/** How often each value occurs. */
function tally(values: readonly (string | number)[]): Record<string, number> {
  const times: Record<string, number> = {};
  for (const value of values) times[value] = (times[value] ?? 0) + 1;
  return times;
}
