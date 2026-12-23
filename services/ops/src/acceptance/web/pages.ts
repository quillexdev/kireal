import { lockSchema, pageOf, type Report } from "@kireal/api/schemas";
import type { Stage } from "./stage.ts";

/** A page of the site, with the name that its pictures have. */
export interface Place {
  readonly name: string;
  readonly path: string;
  readonly status?: number;
}

const DOCS = [
  "exit-value",
  "how-a-sale-is-computed",
  "what-isnt-counted",
  "hooked-pools",
  "locks",
  "launch-curves",
  "recompute",
  "command-line",
  "api",
  "contracts",
  "faq",
] as const;

/** Every page of docs/08 section 2. Pages about one thing are about something that exists. */
export async function placesOf({ api, env }: Stage, { hash, token }: Report): Promise<readonly Place[]> {
  const { items } = await api.get("/v1/locks?limit=1", pageOf(lockSchema));
  const [lock] = items;
  return [
    { name: "home", path: "/" },
    { name: "token", path: `/t/${token.address}` },
    { name: "report", path: `/r/${hash}` },
    { name: "locks", path: "/locks" },
    { name: "locks-new", path: "/locks/new" },
    ...(lock ? [{ name: "lock", path: `/locks/${lock.id}` }] : []),
    { name: "lab-curve", path: "/lab/curve" },
    { name: "lab-vesting", path: "/lab/vesting" },
    { name: "lab-math", path: "/lab/math" },
    { name: "verify", path: "/verify" },
    { name: "docs", path: "/docs" },
    ...DOCS.map((slug) => ({ name: `docs-${slug}`, path: `/docs/${slug}` })),
    { name: "security", path: "/security" },
    { name: "status", path: "/status" },
    { name: "terms", path: "/terms" },
    { name: "privacy", path: "/privacy" },
    ...(env === "production" ? [] : [{ name: "launch", path: "/launch" }]),
    { name: "not-found", path: "/nothing-is-here", status: 404 },
  ];
}
