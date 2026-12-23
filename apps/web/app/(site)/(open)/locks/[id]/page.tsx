import { locksAbi } from "@kireal/engine/abi";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { createPublicClient, http } from "viem";
import { LockPage } from "@/components/locks/lock-page";
import { type LockDetail, paths } from "@/lib/api";
import { dayText } from "@/lib/format";
import { lockTitle } from "@/lib/locks";
import { isPreview, PREVIEW_COOKIE } from "@/lib/preview";
import { earlyConfig, earlyOrMissing, forTitle } from "@/lib/server";
import { site } from "@/lib/site";

const isId = (text: string) => /^[1-9]\d{0,17}$/.test(text);

/** Until the locks are open, every one of their pages says only that. */
async function areClosed(): Promise<boolean> {
  const [config, jar] = await Promise.all([earlyConfig(), cookies()]);
  if (!config || config.locksOpen) return false;
  return !(config.contractsReady && isPreview(jar.get(PREVIEW_COOKIE)?.value));
}

/** The index needs a few seconds for a new lock. Whoever has just made it shouldn't read that it doesn't exist. */
async function isInContract(id: string): Promise<boolean> {
  const client = createPublicClient({ transport: http(site.rpcUrl, { timeout: 2_500, retryCount: 0 }) });
  const read = client.readContract({ address: site.contracts.locks, abi: locksAbi, functionName: "lockCount" });
  return read.then(
    (count) => BigInt(id) <= count,
    () => false,
  );
}

export async function generateMetadata({ params }: PageProps<"/locks/[id]">): Promise<Metadata> {
  const { id } = await params;
  if (!isId(id)) return {};
  const alternates = { canonical: `/locks/${id}` };
  const lock = await forTitle<LockDetail>(paths.lock(id));
  if (!lock || lock === "missing") return { title: `Lock ${id}`, alternates };
  return {
    title: lockTitle(lock),
    description: `${lockTitle(lock)}, released on a schedule that nobody can change. It ends on ${dayText(lock.end)}.`,
    alternates,
  };
}

export default async function LockRoute({ params }: PageProps<"/locks/[id]">) {
  const { id } = await params;
  const lock = isId(id) ? await earlyOrMissing<LockDetail>(paths.lock(id)) : "missing";
  if (lock !== "missing") return <LockPage id={id} initial={lock} isNew={false} />;
  if (!(await areClosed()) && !(isId(id) && (await isInContract(id)))) notFound();
  return <LockPage id={id} initial={null} isNew />;
}
