import { lockSchema, pageOf, type Report } from "@kireal/api/schemas";
import { CSV_TITLES, NEW_LOCKS } from "./creating.ts";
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

/** A page and what somebody has written into it, which stands in its URL. */
const filled = (name: string, path: string, values: Readonly<Record<string, string>>): Place => ({
  name: `${name}-filled`,
  path: `${path}#${new URLSearchParams(values)}`,
});
const packed = (lines: readonly string[]) =>
  Buffer.from(`${[CSV_TITLES, ...lines].join("\n")}\n`).toString("base64url");
const [ALICE, BOB] = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222"];

/** The pages that have most of their parts only once somebody has filled them in. */
export const filledPlaces = ({ token }: Report): readonly Place[] => [
  filled("locks-new", NEW_LOCKS, {
    token: token.address,
    rows: packed([
      `${ALICE},1500000,2031-01-31,2032-01-31,2035-01-31,yes`,
      `${BOB},250000.5,2031-03-01,,2033-03-01 12:00,no`,
      `${BOB},1000,2031-03-01,,2030-03-01,no`,
    ]),
  }),
  filled("lab-curve", "/lab/curve", {
    eth: "30",
    tokens: "1073000000",
    sale: "793100000",
    fee: "1.25",
    trades: "buy 5\nsell 100000000\nbuy 1000",
  }),
  filled("lab-vesting", "/lab/vesting", {
    rows: packed([
      "Team,40000000,2031-01-31,2032-01-31,2035-01-31,",
      `${ALICE},25000000.5,2031-03-01,,2033-03-01 12:00,`,
      "Community,10000000,2031-06-15,2032-01-31,2032-01-31,",
    ]),
  }),
  filled("lab-math", "/lab/math", {
    "mulDiv.a": "12345678901234567890",
    "mulDiv.b": "987654321",
    "mulDiv.d": "7",
    "vested.total": "1000000000000000000000",
    "vested.start": "1767225600",
    "vested.cliff": "1767225600",
    "vested.duration": "31536000",
    "vested.timestamp": "1777225600",
    // Below the lowest price that there is.
    "tickAtSqrtPrice.sqrtPrice": "1",
  }),
];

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
