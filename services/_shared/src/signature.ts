import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "X-Kireal-Signature";
const VALID_SECONDS = 60;

const mac = (secret: string, method: string, path: string, at: string) =>
  createHmac("sha256", secret).update(`${method.toUpperCase()} ${path} ${at}`).digest("hex");

/** Proves that a request comes from one of Kireal's own services. It covers the method, the path and the time. */
export function sign(secret: string, method: string, path: string, now = Date.now()): string {
  const at = String(Math.floor(now / 1000));
  return `${at}.${mac(secret, method, path, at)}`;
}

export function isSigned(
  secret: string,
  method: string,
  path: string,
  signature: string | undefined,
  now = Date.now(),
): boolean {
  const [, at, given] = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(signature ?? "") ?? [];
  if (at === undefined || given === undefined) return false;
  if (Math.abs(now / 1000 - Number(at)) > VALID_SECONDS) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(mac(secret, method, path, at)));
}

export const PREVIEW_COOKIE = "preview";
/** Opens the locks of a website that are still closed for everybody else. Valid until `until`, in Unix seconds. */
export const previewToken = (secret: string, until: number) =>
  `${until}.${mac(secret, "PREVIEW", "/locks", String(until))}`;

export function isPreviewToken(secret: string, token: string | undefined, now = Date.now()): boolean {
  const [, until, given] = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token ?? "") ?? [];
  if (until === undefined || given === undefined || now / 1000 > Number(until)) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(mac(secret, "PREVIEW", "/locks", until)));
}
