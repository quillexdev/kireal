import {
  type Again,
  type CheckedLeg,
  checkAgainstQuoter,
  createRpc,
  type Difference,
  RequestBudget,
  readAgain,
} from "@kireal/chain";
import {
  computeReport,
  decodeAscii,
  KirealError,
  parseResult,
  parseSnapshot,
  type ReportData,
  type Snapshot,
} from "@kireal/engine";
import { formatExact, formatUnits } from "@kireal/engine/format";
import { Api, EXIT, misused, NO_REPORT, type Output, readHash, readOptions, readUrl, Stop } from "./common.ts";
import { codeText, explained, networkOf } from "./node.ts";

/** How many lines or sales are listed one by one. */
const MAX_LISTED = 20;

/** Computes a published report again, reads its inputs again from any node, and asks Uniswap about its sales. */
export async function check(argv: readonly string[], io: Output): Promise<number> {
  const { options, rest } = readOptions(argv, ["rpc", "api"]);
  const hash = readHash(rest[0] ?? "");
  if (hash === null || rest.length !== 1) throw misused("check needs the hash of one report");
  if (options.rpc === undefined) throw misused("check needs a node: --rpc <url>");
  const client = createRpc([readUrl(options.rpc)]);
  const api = new Api(options.api);
  const [report, file] = await Promise.all([api.report(hash), api.snapshot(hash)]);
  if (report === null || file === null) throw new Stop(NO_REPORT, EXIT.different);

  const { result, hash: computed } = computeReport(file);
  if (computed !== hash) {
    io.out(`Result  No match. The snapshot gives another report: ${computed}\n`);
    return EXIT.different;
  }
  io.out("Result  Match. This computer got the same report, byte for byte.\n");

  const snapshot = parseSnapshot(file);
  const { config, locks } = await networkOf(Number(snapshot.chainId), api);
  const { blockHash, v4Pools } = report;
  io.err(`Reading block ${snapshot.block} again\n`);
  const again = await readAgain(
    client,
    { snapshot: file, blockHash, v4Pools },
    { uniswap: config.uniswap, locks, listLocks: (token) => api.locks(token) },
  ).catch((error) => {
    const wrongList = error instanceof KirealError && error.code === "BAD_POOLS";
    const text = "Kireal's list of v4 pools doesn't fit this report, so its inputs can't be read again.";
    throw wrongList ? new Stop(text, EXIT.different, error) : explained(error);
  });
  io.out(`Inputs  ${inputsText(again, snapshot.block, file)}\n`);

  io.err("Asking Uniswap's quoter\n");
  const data = parseResult(result);
  const budget = new RequestBudget(Number.POSITIVE_INFINITY);
  const quoter = await checkAgainstQuoter(client, snapshot, data, { contracts: config.uniswap, v4Pools, budget });
  io.out(`Quotes  ${quotesText(quoter.legs, snapshot, data)}\n`);
  if (again.status !== "same" || quoter.status === "differs") return EXIT.different;
  return quoter.legs.some(({ reason }) => reason === NO_ANSWER) ? EXIT.unavailable : EXIT.ok;
}
/** The reason that the check gives for a question that the node didn't answer. */
const NO_ANSWER = "no answer from the node";

const list = <T>(items: readonly T[], text: (item: T) => string) => {
  const more = items.length - MAX_LISTED;
  return [...items.slice(0, MAX_LISTED).map(text), ...(more > 0 ? [`\n  and ${more} more`] : [])].join("");
};

function inputsText(again: Again, block: bigint, file: Uint8Array): string {
  if (again.status === "same") {
    const lines = decodeAscii(file).trimEnd().split("\n").length;
    return `Match. The node gives the same ${lines} lines for block ${block}.`;
  }
  if (again.status === "impossible") {
    return `No match. From what this node says, there couldn't be a report. ${codeText(again.code)}`;
  }
  const line = ({ published, read }: Difference) =>
    `${published === null ? "" : `\n  - ${published}`}${read === null ? "" : `\n  + ${read}`}`;
  return `No match. These lines aren't the same (- published, + from the node):${list(again.differences, line)}`;
}

/** The parts of a sale are what each pool takes of it. */
function quotesText(legs: readonly CheckedLeg[], { pools, quote }: Snapshot, { sizes }: ReportData): string {
  if (legs.length === 0) return "Nothing to compare. Every amount of this report is a quote already.";
  const wrong = legs.filter(({ result }) => result === "differs");
  if (wrong.length > 0) {
    const amount = (value: bigint) => formatExact(value, quote.decimals);
    const line = ({ bps, pool, quoted, reason }: CheckedLeg) => {
      const own = sizes.find((size) => size.bps === bps)?.legs.find((leg) => leg.pool === pool)?.out ?? 0n;
      const answer = quoted === null ? `the quoter refuses: ${reason}` : `${amount(quoted)} from the quoter`;
      return `\n  ${formatUnits(BigInt(bps), 2)}% in pool ${pools[pool]?.id}: ${amount(own)} in the report, ${answer}`;
    };
    return `No match. ${wrong.length} of ${legs.length} parts of the sales aren't the same:${list(wrong, line)}`;
  }
  const open = legs.filter(({ result }) => result === "unavailable");
  if (open.length === 0)
    return `Match. Uniswap's quoter gives the same amounts for all ${legs.length} parts of the sales.`;
  const why = [...new Set(open.map(({ reason }) => reason))].join(", ");
  if (open.length === legs.length) return `Not compared. The quoter didn't answer: ${why}.`;
  return `Match where the quoter answered, for ${legs.length - open.length} of ${legs.length} parts of the sales. The others: ${why}.`;
}
