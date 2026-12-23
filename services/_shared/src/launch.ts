import { z } from "zod";

// What /launch shows (docs/11 section 9). The autopilot writes it as one piece, and the API only passes it on.

/** With its checksum, because the owner's funds go there. */
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const wei = z.string().regex(/^\d+$/);
/** Unix seconds. */
const time = z.int().nullable();

export const launchStep = z.object({
  id: z.string(),
  state: z.enum(["pending", "running", "done", "waiting", "needs_agent"]),
  tx: z
    .string()
    .regex(/^0x[0-9a-f]{64}$/)
    .nullable(),
  note: z.string().nullable(),
  at: time,
});
export const launchSchema = z.object({
  commit: z.string(),
  testnet: z.object({
    state: z.enum(["waiting_for_funds", "running", "watching", "done", "needs_agent"]),
    address,
    /** Null until the network has said what everything costs. */
    requiredWei: wei.nullable(),
    balanceWei: wei,
    steps: z.array(launchStep),
  }),
  gate: z.object({
    passed: z.boolean(),
    checkedAt: time,
    items: z.array(z.object({ id: z.string(), label: z.string(), passed: z.boolean(), detail: z.string() })),
  }),
  mainnet: z.object({
    state: z.enum(["locked", "waiting_for_funds", "running", "done", "needs_agent"]),
    /** Null until the gate has passed, so that nobody sends funds too early. The amount can come a little later. */
    address: address.nullable(),
    requiredWei: wei.nullable(),
    steps: z.array(launchStep),
  }),
});
export type Launch = z.infer<typeof launchSchema>;
/** The key in the table `settings`. */
export const LAUNCH_KEY = "launch";
