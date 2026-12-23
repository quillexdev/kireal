import type { Report } from "@kireal/api/schemas";
import { quoteTokens, type UniswapContracts } from "@kireal/chain";
import { alarms } from "@kireal/db";
import { type Address, computeReport } from "@kireal/engine";
import { inArray } from "drizzle-orm";
import type { OpsContext } from "../context.ts";
import { Api, Refused } from "../lib/api.ts";
import { type Kind, type LiveToken, liveTokens } from "../lib/live-tokens.ts";
import { type QuotablePool, quoteOf } from "../lib/quotes.ts";
import { CHECKABLE, confirmedParts, judge, LEAST_CONFIRMED, type Verdict } from "./live-checks.ts";
import { ensure, equal, type Suite } from "./suite.ts";

/** Reports of each kind: tokens in a v3 pool, in a plain v4 pool, and in one whose hook has a say. */
const EACH = 20;
/** Many tokens can't be sold at all, above all those with a hook. So there are more of them to choose from. */
const TRIED = 60;
/** Reports that are made at the same time. Public nodes limit how much they answer. */
const AT_ONCE = 2;
/** Of these sizes, the quoter is asked once more from here: the smallest one, one in the middle, and everything. */
const ASKED_AGAIN = [0, 4, 7];
/** For so many tokens without a report, nobody has to know whether that's right. */
const MOST_UNCHECKED = 3;
const MOST_SECONDS = 8;

/**
 * docs/12 section 4: reports about tokens that people really trade, compared with Uniswap's own quoters. It sends no
 * transaction. The tokens are never named, not even in the log. `recompute` does it again in a browser.
 */
export async function liveSuite(
  t: Suite,
  context: OpsContext,
  recompute: (hashes: readonly Report["hash"][]) => Promise<string>,
): Promise<void> {
  const { client, chain, database, life, log } = context;
  const api = new Api(context);
  const started = new Date();
  const reports: Made[] = [];

  await t.test("V1", "60 real tokens get a report, or the right reason why there is none", async () => {
    const chosen = await liveTokens(context, TRIED);
    const refused: { readonly reason: string; readonly verdict: Verdict }[] = [];
    let askedTwice = 0;
    for (const kind of ["v3", "v4", "hooked"] as const) {
      const queue = [...chosen[kind]];
      const made = () => reports.filter((entry) => entry.kind === kind).length;
      const work = async () => {
        while (made() < EACH) {
          life.signal.throwIfAborted();
          const next = queue.shift();
          if (!next) return;
          const answer = await ask(next, () => askedTwice++);
          if (!("report" in answer)) refused.push({ ...answer, reason: `${kind} ${answer.reason}` });
          else if (made() < EACH) reports.push({ kind, isNew: next.isNew, ...answer });
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, work));
      log.info({ kind, reports: made(), reasons: tally(refused) }, "made reports about real tokens");
    }
    const about = (is: Verdict["is"]) =>
      refused.flatMap(({ reason, verdict }) =>
        verdict.is === is ? ["why" in verdict ? `${reason}: ${verdict.why}` : reason] : [],
      );
    equal(about("wrong"), [], "wrong reasons");
    const unchecked = about("unchecked");
    ensure(unchecked.length <= MOST_UNCHECKED, `Too many reasons couldn't be checked: ${unchecked.join(", ")}`);
    const enough = context.env.APP_ENV === "rehearsal" ? 3 : 3 * EACH;
    ensure(reports.length >= enough, `There are only ${reports.length} reports`);
    const isNew = reports.filter((entry) => entry.isNew).length;
    const reasons = `Without one: ${tally(refused) || "none"}`;
    const checked = `The chain confirms ${about("right").length} of these reasons, and ${unchecked.length} couldn't be checked`;
    const again = `${askedTwice} tokens had to be asked about twice`;
    return `${reports.length} reports, ${isNew} of them about tokens that had none here. ${reasons}. ${checked}. ${again}`;
  });

  /**
   * A report, or why there is none and whether that's right. The chain moves on between the answer and the look at it.
   * So if they don't fit, Kireal is asked once more, and then it counts.
   */
  async function ask(
    next: LiveToken,
    onDoubt: () => void,
  ): Promise<Pick<Made, "report" | "seconds"> | { reason: string; verdict: Verdict }> {
    for (let left = 2; ; left--) {
      const begin = performance.now();
      try {
        const report = await api.report(next.token, next.quote);
        return { report, seconds: (performance.now() - begin) / 1_000 };
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        const verdict = await judge(context, next, error);
        const isDone = verdict.is === "right" || !CHECKABLE.includes(error.code);
        if (isDone || left === 1) return { reason: error.code, verdict };
        onDoubt();
      }
    }
  }

  await t.test("V2", "the engines agree, and Uniswap's quoters confirm nearly everything that they sold", async () => {
    const statuses = new Map<string, number>();
    for (const { report } of reports) statuses.set(report.chainCheck, (statuses.get(report.chainCheck) ?? 0) + 1);
    equal(statuses.get("differs") ?? 0, 0, "reports that differ");
    equal(reports.filter(({ report }) => report.sources !== 2).length, 0, "reports from one source only");
    const names = ["ENGINES_DISAGREE", "CHECK_DIFFERS"];
    const raised = await database.db.select().from(alarms).where(inArray(alarms.name, names));
    equal(
      raised.filter(({ lastAt }) => lastAt >= started).map(({ name }) => name),
      [],
      "alarms",
    );
    const { parts, matched, unproved } = confirmedParts(reports.map(({ report }) => report));
    equal(unproved, 0, "reports of which no quoter confirms anything");
    ensure(parts > 0, "The engine sold nothing in any report");
    const share = `${matched} of ${parts} parts of all sales (${Math.floor((1_000 * matched) / parts) / 10}%)`;
    ensure(100 * matched >= LEAST_CONFIRMED * parts, `The quoters only confirm ${share}`);
    return `The quoters confirm ${share}. Reports: ${[...statuses].map(([status, n]) => `${n} ${status}`).join(", ")}`;
  });

  await t.test("V3", "the quoter says the same when it's asked from here", async () => {
    let [asked, gone] = [0, 0];
    const different: string[] = [];
    for (const { report } of reports) {
      const block = BigInt(report.blockNumber);
      for (const size of ASKED_AGAIN.map((i) => report.sizes[i] as Report["sizes"][number])) {
        const legs = [
          // The report says so itself if a question was too expensive for the quoter.
          ...size.engine.legs
            .filter(({ check }) => check === "match")
            .map(({ pool, sold, out }) => ({ id: report.pools[pool]?.id, sold, out })),
          ...size.quotes.map(({ pool, out }) => ({ id: report.hookedPools[pool]?.id, sold: size.amount, out })),
        ];
        for (const { id, sold, out } of legs) {
          asked++;
          const pool = quotable(chain.uniswap, report, id);
          try {
            const answer = await quoteOf(client, chain.uniswap, pool, BigInt(sold), block);
            if (String(answer) !== out) different.push(`${size.bps} bps at block ${block}: ${answer} and not ${out}`);
          } catch {
            // Nodes only keep the state of a block for some minutes.
            gone++;
          }
        }
      }
    }
    equal(different, [], "other answers");
    ensure(asked > 0 && gone * 4 <= asked, `${gone} of ${asked} questions had no answer`);
    return `${asked - gone} answers are the same, and ${gone} came too late to be asked`;
  });

  await t.test("V4", `half of the reports take at most ${MOST_SECONDS} seconds`, async () => {
    const seconds = reports.map((entry) => entry.seconds).sort((a, b) => a - b);
    const median = seconds[Math.floor(seconds.length / 2)] ?? Number.POSITIVE_INFINITY;
    ensure(median <= MOST_SECONDS, `Half of them take more than ${median.toFixed(1)} seconds`);
    return `median ${median.toFixed(1)} s, slowest ${seconds.at(-1)?.toFixed(1)} s`;
  });

  await t.test("V5", "everybody can compute every one of them again", async () => {
    for (const { report } of reports) {
      const { hash } = computeReport(await api.file(report.hash, "snapshot"));
      equal(hash, report.hash, "the recomputed hash");
    }
    return recompute(reports.map(({ report }) => report.hash));
  });
}

/** One of the reports that this suite asked for. */
interface Made {
  readonly kind: Kind;
  readonly isNew: boolean;
  readonly report: Report;
  readonly seconds: number;
}

/** How often there was each reason, such as "12 hooked NO_POOLS, 1 v3 NOTHING_SELLABLE". */
function tally(refused: readonly { readonly reason: string }[]): string {
  const counts = new Map<string, number>();
  for (const { reason } of refused) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts].map(([reason, n]) => `${n} ${reason}`).join(", ");
}

function quotable(uniswap: UniswapContracts, report: Report, id: string | undefined): QuotablePool {
  const { pools, quote, token, v4Pools } = report;
  const key = v4Pools.find((pool) => pool.id === id);
  if (key) return { kind: "v4", key, zeroForOne: key.currency0 === token.address };
  const pool = pools.find((pool) => pool.id === id);
  if (!pool) throw new Error("The report uses a pool that it doesn't describe");
  // A v3 pool can't hold ETH itself, only WETH, which comes last here.
  const tokenOut = quoteTokens(uniswap, quote.asset).at(-1) as Address;
  return { kind: "v3", tokenIn: token.address, tokenOut, fee: pool.feePips };
}
