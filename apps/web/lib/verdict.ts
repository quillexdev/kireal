import file from "../../../engine/verdict.json";
import type { Status } from "./api";

/**
 * What the build of the second engine proved or tested. The site claims nothing that isn't in this file. Only pages that
 * the server draws import it, so that nobody has to load all of it.
 */
export const verdict = file as Status["engine"];
