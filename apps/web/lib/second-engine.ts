import type { Status } from "./api";

/** The words for a property's status. */
export const PROOF = { proved: "Proved", tested: "Tested" } as const;
/** docs/05 section 3 allows exactly these sentences, depending on what the build reached. */
export const SECOND_ENGINE = {
  rust: "Second engine: Rust",
  "rattle-safe": "Second engine: Rattle. Its build proves memory safety.",
  "rattle-proved":
    "Second engine: Rattle. Its build proves the rounding of every price formula, and that a launch curve always keeps enough to pay sellers.",
} as const satisfies Record<Status["engine"]["level"], string>;
