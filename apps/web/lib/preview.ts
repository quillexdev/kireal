import "server-only";
import { isPreviewToken } from "@kireal/service-shared/signature";

export { PREVIEW_COOKIE } from "@kireal/service-shared/signature";

/** Kireal's own tests use the locks on mainnet before everybody else may. They carry a signed cookie. */
export function isPreview(cookie: string | undefined): boolean {
  const secret = process.env.PREVIEW_SECRET;
  return Boolean(secret) && isPreviewToken(secret as string, cookie);
}
