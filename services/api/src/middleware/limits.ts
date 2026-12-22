import { KirealError } from "@kireal/engine";
import { isSigned, SIGNATURE_HEADER } from "@kireal/service-shared/signature";
import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "../context.ts";

/** Counts what each client does in a minute that starts with its first request. There is one API process. */
export class RateLimiter {
  /** In the order in which the minutes started. */
  private readonly minutes = new Map<string, { readonly since: number; count: number }>();

  constructor(
    private readonly max: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Refuses the request if this client has used up its minute. */
  take(client: string): void {
    const now = this.now();
    for (const [key, { since }] of this.minutes) {
      if (now - since < 60_000) break;
      this.minutes.delete(key);
    }
    const minute = this.minutes.get(client) ?? { since: now, count: 0 };
    if (minute.count >= this.max) {
      throw new KirealError("RATE_LIMITED", { seconds: Math.ceil((minute.since + 60_000 - now) / 1000) });
    }
    minute.count++;
    this.minutes.set(client, minute);
  }
}

/** Limits what one client may ask for in a minute. Kireal's own services sign their requests and have no limit. */
export function limit(limiter: RateLimiter, secret: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const signed = isSigned(secret, c.req.method, c.req.path, c.req.header(SIGNATURE_HEADER));
    c.set("signed", signed);
    if (!signed) limiter.take(clientOf(c));
    await next();
  };
}

/** Who is asking. Railway's proxy always writes the visitor's address into this header, whatever the visitor sent. */
export function clientOf(c: Context<AppEnv>): string {
  const address = c.req.header("X-Real-IP") ?? c.env?.incoming?.socket.remoteAddress ?? "";
  return networkOf(address.trim().slice(0, 64));
}

/** An IPv4 address, or the half of an IPv6 address that names the network: everyone has the other half to choose. */
export function networkOf(address: string): string {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, "");
  if (!plain.includes(":")) return plain;
  const [left = "", right] = plain.toLowerCase().split("::");
  const groups = (part: string) => part.split(":").filter(Boolean);
  const start = groups(left);
  const end = groups(right ?? "");
  const zeros = right === undefined ? [] : new Array<string>(Math.max(0, 8 - start.length - end.length)).fill("0");
  return [...start, ...zeros, ...end]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
}
