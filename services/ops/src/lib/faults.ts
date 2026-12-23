import { sleep } from "@kireal/service-shared/shutdown";
import { z } from "zod";
import type { OpsContext } from "../context.ts";

/** What a channel of the private chain does wrong (services/chain/fault-proxy.mjs). */
export interface Fault {
  readonly down?: boolean;
  /** Works for this many more requests, and then goes down. */
  readonly downAfter?: number;
  readonly delayMs?: number;
  readonly errors?: Readonly<Record<string, { readonly code: number; readonly message: string }>>;
  readonly rewrite?: readonly { readonly method: string; readonly find: string; readonly replace: string }[];
  readonly maxLogRange?: number;
}
/** The first source with its spare, and the second source. */
export type Channel = "a" | "spare" | "b";
type Chain = Pick<OpsContext, "env" | "log">;

/** Changes a channel, or gives back what all of them are doing. */
async function control({ env }: Chain, path = "", fault?: Fault | null): Promise<unknown> {
  if (env.APP_ENV !== "rehearsal") throw new Error("Only the private chain misbehaves on request");
  const { origin } = new URL(env.RPC_URLS_A[0] as string);
  const answer = await fetch(`${origin}/control/${path}`, {
    signal: AbortSignal.timeout(10_000),
    ...(fault === undefined ? {} : fault ? { method: "PUT", body: JSON.stringify(fault) } : { method: "DELETE" }),
  });
  if (!answer.ok) throw new Error(`The fault proxy answered ${answer.status} for "${path}"`);
  return answer.json();
}

/** How many requests a channel has had since it began to misbehave. */
export async function requestsTo(context: Chain, channel: Channel): Promise<number> {
  const channels = z.record(z.string(), z.object({ requests: z.number() })).parse(await control(context));
  return channels[channel]?.requests ?? 0;
}

/**
 * Runs something while channels of the private chain misbehave, and repairs them afterwards. If both go wrong, the
 * first error is the one that counts.
 */
export async function withFaults<T>(
  context: Chain,
  faults: Readonly<Partial<Record<Channel, Fault>>>,
  run: () => Promise<T>,
): Promise<T> {
  const channels = Object.keys(faults);
  let result: T;
  try {
    for (const [channel, fault] of Object.entries(faults)) await control(context, channel, fault);
    result = await run();
  } catch (error) {
    await repair(context, channels).catch((err) => context.log.error({ err }, "the private chain stays broken"));
    throw error;
  }
  await repair(context, channels);
  return result;
}

/** Repairs all channels at once. Whatever fails is tried once more, because the next cases need every one of them. */
async function repair(context: Chain, channels: readonly string[]): Promise<void> {
  const repairEach = async (wanted: readonly string[]) => {
    const answers = await Promise.allSettled(wanted.map((channel) => control(context, channel, null)));
    return answers.flatMap((answer, i) =>
      answer.status === "rejected" ? [{ channel: wanted[i] as string, reason: answer.reason }] : [],
    );
  };
  const failed = await repairEach(channels);
  const broken = await repairEach(failed.map(({ channel }) => channel));
  const [first] = broken;
  if (!first) return;
  const names = broken.map(({ channel }) => channel).join(", ");
  throw new Error(`Still broken: ${names}. ${first.reason}`, { cause: first.reason });
}

/**
 * Runs something, and looks at something else again and again in the meantime. The looking ends with the work, however
 * that ends. An error in it ends only the looking, and is thrown when the work is done.
 */
export async function whileLooking<T>(look: () => Promise<void>, pauseMs: number, run: () => Promise<T>): Promise<T> {
  const over = new AbortController();
  const looking = async () => {
    while (!over.signal.aborted) {
      await look();
      await sleep(pauseMs, over.signal);
    }
  };
  const [done, looked] = await Promise.allSettled([run().finally(() => over.abort()), looking()]);
  if (done.status === "rejected") throw done.reason;
  if (looked.status === "rejected") throw looked.reason;
  return done.value;
}
