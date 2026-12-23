import { jobSchema, type Report, reportSchema } from "@kireal/api/schemas";
import type { QuoteAsset } from "@kireal/chain";
import type { Address, ApiCode, Hex } from "@kireal/engine";
import { sleep } from "@kireal/service-shared/shutdown";
import { SIGNATURE_HEADER, sign } from "@kireal/service-shared/signature";
import { z } from "zod";
import type { OpsContext } from "../context.ts";

const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string(), requestId: z.string() }) });

/** The API refused something, or couldn't make a report. */
export class Refused extends Error {
  constructor(
    readonly code: ApiCode | string,
    message: string,
    readonly status: number,
  ) {
    super(`${code}: ${message}`);
  }
}

/** The public API, as any visitor uses it. Signed requests aren't limited, because suites ask for a lot at once. */
export class Api {
  private readonly url: string;
  private readonly secret: string;
  private readonly signal: AbortSignal;

  /** `url` is for the API of another environment, which knows the same secret. */
  constructor({ env, life }: OpsContext, url = env.PUBLIC_API_URL) {
    this.url = url;
    this.secret = env.INTERNAL_HMAC_SECRET;
    this.signal = life.signal;
  }

  /** The answer of a path under /v1 as it came. */
  fetch(path: string, init: RequestInit & { readonly signed?: boolean } = {}): Promise<Response> {
    const { signed = true, headers, ...rest } = init;
    const signature = sign(this.secret, init.method ?? "GET", new URL(this.url + path).pathname);
    return fetch(this.url + path, {
      ...rest,
      headers: { ...headers, ...(signed ? { [SIGNATURE_HEADER]: signature } : {}) } as Record<string, string>,
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(20_000)]),
    });
  }

  /** The answer of a path, checked against its schema. */
  async get<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T>> {
    return schema.parse(await this.read(await this.fetch(path)));
  }

  /** Asks for a report and waits for it. Fails with `Refused` if there can't be one. */
  async report(token: Address, quote: QuoteAsset): Promise<Report> {
    const answer = await this.fetch(`/v1/tokens/${token}/reports`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quote }),
    });
    const { hash, jobId } = z
      .object({ hash: z.string().optional(), jobId: z.string().optional() })
      .parse(await this.read(answer));
    return this.get(`/v1/reports/${hash ?? (await this.wait(jobId as string))}`, reportSchema);
  }

  /** Waits for a job, and returns the hash of its report. */
  async wait(jobId: string): Promise<Hex> {
    const deadline = Date.now() + 90_000;
    for (;;) {
      const { state, hash, error } = await this.get(`/v1/jobs/${jobId}`, jobSchema);
      if (hash) return hash;
      if (error) throw new Refused(error.code, error.message, 200);
      if (Date.now() > deadline) throw new Error(`Job ${jobId} was still ${state} after 90 seconds`);
      await sleep(300, this.signal);
    }
  }

  /** One of the two files of a report. */
  async file(hash: Hex, name: "snapshot" | "result"): Promise<Uint8Array> {
    const answer = await this.fetch(`/v1/reports/${hash}/${name}`);
    if (!answer.ok) await this.read(answer);
    return new Uint8Array(await answer.arrayBuffer());
  }

  private async read(answer: Response): Promise<unknown> {
    const body = await answer.json().catch(() => null);
    if (answer.ok) return body;
    const failure = errorBody.safeParse(body);
    if (!failure.success) throw new Error(`The API answered ${answer.status} without an error text`);
    throw new Refused(failure.data.error.code, failure.data.error.message, answer.status);
  }
}
