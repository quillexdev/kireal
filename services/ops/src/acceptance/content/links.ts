import { sleep } from "@kireal/service-shared/shutdown";
import type { PageContent } from "./pages.ts";

const AT_ONCE = 6;
/** One answer of each host per second is polite. */
const PAUSE_MS = 1_000;
/** Hosts that refuse programs, or computers in data centers. A refusal from them doesn't mean that a page is gone. */
const REFUSE_ROBOTS: readonly string[] = ["github.com"];
const REFUSALS = [401, 403, 429];
const AGENT = { "User-Agent": "Mozilla/5.0 (compatible; link check)", Accept: "text/html,*/*" };

/** Opens every link that stays on the site once, and looks for the part of the page that it points to. */
export async function deadInternalLinks(
  web: string,
  pages: readonly PageContent[],
  signal: AbortSignal,
): Promise<string[]> {
  const from = new Map<string, string>();
  for (const { path, links, files } of pages) {
    for (const url of [...links, ...files]) {
      if (new URL(url).origin === web && !from.has(url)) from.set(url, path);
    }
  }
  /** What each page has that a link can point to, or the status of one that isn't there. */
  const targets = new Map<string, Promise<ReadonlySet<string> | number>>(
    pages.map(({ path, ids }) => [path, Promise.resolve(ids)]),
  );
  const open = async (path: string) => {
    const answer = await fetch(web + path, { signal });
    const text = await answer.text();
    return answer.ok ? new Set([...text.matchAll(/\sid="([^"]+)"/g)].map(([, id = ""]) => id)) : answer.status;
  };
  const dead = new Set<string>();
  const queue = [...from];
  const work = async () => {
    for (let next = queue.pop(); next; next = queue.pop()) {
      const [url, page] = next;
      const { pathname, search, hash } = new URL(url);
      const path = pathname + search;
      const target = targets.get(path) ?? open(path);
      targets.set(path, target);
      const found = await target;
      const part = decodeURIComponent(hash.slice(1));
      if (typeof found === "number") dead.add(`${page} links to ${path}, which answers ${found}`);
      else if (part && !found.has(part)) dead.add(`${page} links to ${path}#${part}, and there is no such part`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return [...dead];
}

export interface Checked {
  readonly hosts: readonly string[];
  readonly alive: number;
  readonly dead: readonly string[];
  /** Links whose host didn't want to talk to a program. */
  readonly refused: readonly string[];
}
/** Asks for every page elsewhere that the site links to, one after another on each host. */
export async function checkExternalLinks(urls: Iterable<string>, signal: AbortSignal): Promise<Checked> {
  const byHost = Map.groupBy(new Set([...urls].map((url) => url.replace(/#.*/, ""))), (url) => new URL(url).host);
  const dead: string[] = [];
  const refused: string[] = [];
  let alive = 0;
  await Promise.all(
    [...byHost].map(async ([host, links]) => {
      for (const link of links) {
        const status = await statusOf(link, signal);
        if (typeof status === "number" && status < 400) alive++;
        else if (REFUSE_ROBOTS.includes(host) && REFUSALS.includes(Number(status))) refused.push(link);
        else dead.push(`${link} gives ${status}`);
        await sleep(PAUSE_MS, signal);
      }
    }),
  );
  return { hosts: [...byHost.keys()], alive, dead, refused };
}

/** The status after all redirects, or why there is none. Many servers only answer GET, and some need a second try. */
async function statusOf(link: string, signal: AbortSignal): Promise<number | string> {
  let status: number | string = "no answer";
  for (const method of ["HEAD", "GET", "GET"]) {
    try {
      const answer = await fetch(link, {
        method,
        headers: AGENT,
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
      await answer.body?.cancel();
      if (answer.status < 400) return answer.status;
      status = answer.status;
    } catch (error) {
      signal.throwIfAborted();
      const { cause, message } = error as Error;
      status = cause instanceof Error ? cause.message : message;
    }
    await sleep(3 * PAUSE_MS, signal);
  }
  return status;
}
