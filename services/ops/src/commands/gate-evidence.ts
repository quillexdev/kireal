import { type Evidence, evidenceSchema, storeEvidence } from "../autopilot/gate.ts";
import type { Command } from "../context.ts";
import { RUNS_NEEDED } from "./evidence.ts";

const REPOSITORY = "https://raw.githubusercontent.com/quillexdev/kireal";
/** A file in Kireal's own repository, at a commit, so that nobody can change it later. No part may start with a dot. */
const PLACE = new RegExp(
  `^${REPOSITORY.replaceAll(".", "\\.")}/[0-9a-f]{40}/(reports/(?:[\\w-][\\w.-]*/)*[\\w-][\\w.-]*\\.json)$`,
);

/**
 * gate-evidence <url>: stores what was proved before the launch, for the checks of docs/12 section 7. The file is in
 * the public repository, so everybody can read what the launch page refers to.
 */
export const gateEvidence: Command = async (context, [url = ""]) => {
  const [, path] = PLACE.exec(url) ?? [];
  if (!path) {
    // The log removes the path of every URL, because it can hold a key. So this one is written in two parts.
    const place = `${REPOSITORY.replace("https://", "")}/<commit>/reports/<file>.json`;
    throw new Error(`Usage: gate-evidence <url>. That's https:// and ${place}, with all 40 digits of the commit`);
  }
  const [text, newest] = await Promise.all([read(url), read(`${REPOSITORY}/refs/heads/main/${path}`)]);
  if (text === null) throw new Error("GitHub has no such commit, or this commit has no such file. Push it first");
  // GitHub gives out the commits of every fork under this address too, and anybody can make one. Only what the main
  // branch has comes from Kireal.
  if (text !== newest) {
    throw new Error("The branch main doesn't have exactly this file. After a push, GitHub needs up to 5 minutes");
  }
  const evidence = parse(text);
  if (evidence.commit !== context.env.APP_COMMIT) {
    throw new Error(`This is about ${evidence.commit}, and this environment runs ${context.env.APP_COMMIT}`);
  }
  checkRuns(evidence);
  await storeEvidence(context, evidence);
  return { passed: Object.values(evidence.items).every((item) => item.passed), summary: evidence };
};

/** Null if there is nothing at this address. It has commits there, but nothing else that is named by 40 digits. */
async function read(url: string): Promise<string | null> {
  const options = { redirect: "error", signal: AbortSignal.timeout(20_000) } as const;
  const stop = (cause: unknown): never => {
    throw new Error("GitHub doesn't answer, or wants to send this command somewhere else. Try again later", { cause });
  };
  const response = await fetch(url, options).catch(stop);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status}. Try again later`);
  // The connection can still break while the file arrives.
  return response.text().catch(stop);
}

function parse(text: string): Evidence {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    throw new Error("This isn't a file with evidence. It isn't even JSON");
  }
  const { data, error } = evidenceSchema.safeParse(content);
  if (data) return data;
  const problems = error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`);
  throw new Error(`This isn't a file with evidence. ${problems.slice(0, 5).join(". ")}`);
}

/** Whatever `evidence` can prove has to come with the runs that prove it, and all of them with the same version. */
function checkRuns({ commit, items }: Evidence): void {
  for (const id of Object.keys(RUNS_NEEDED) as (keyof typeof RUNS_NEEDED)[]) {
    const { passed, runs = [] } = items[id];
    if (passed && runs.length !== RUNS_NEEDED[id]) {
      throw new Error(`"${id}" doesn't name the runs that prove it. Copy it from what the command evidence prints`);
    }
  }
  const other = Object.values(items)
    .flatMap(({ runs = [] }) => runs)
    .find((run) => run.commit !== commit);
  if (other) throw new Error(`Run ${other.id} was about another version, ${other.commit}`);
}
