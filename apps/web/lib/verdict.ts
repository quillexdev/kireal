import file from "../../../engine/verdict.json";
import type { Status } from "./api";

/** What the build of the second engine proved or tested. The site claims nothing that isn't in this file. */
export const verdict = file as Status["engine"];
/** The words for a property's status. */
export const PROOF = { proved: "Proved", tested: "Tested" } as const;
