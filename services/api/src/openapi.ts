import { type OpenAPIHono, z } from "@hono/zod-openapi";
import type { Address, Hex } from "@kireal/engine";
import { VERSION } from "@kireal/service-shared/version";
import type { AppEnv } from "./context.ts";
import { errorSchema } from "./schemas.ts";

const content = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
export const answer = <T extends z.ZodType>(description: string, schema: T) => ({
  200: { description, content: content(schema) },
});
/** Every route can also give these. */
export const failures = {
  400: { description: "The request isn't valid", content: content(errorSchema) },
  404: { description: "It doesn't exist", content: content(errorSchema) },
  422: { description: "There is something at this address that can't be measured", content: content(errorSchema) },
  429: { description: "Too many requests. `Retry-After` says for how many seconds", content: content(errorSchema) },
  500: { description: "Something went wrong", content: content(errorSchema) },
  503: { description: "It isn't possible right now", content: content(errorSchema) },
} as const;

export const inJson = content;

/** Addresses and hashes may come in capital letters. They're compared and returned in lowercase. */
const lowercase = <T extends Hex>(digits: number, example: string) =>
  z
    .string()
    .regex(new RegExp(`^0x[0-9a-fA-F]{${digits}}$`))
    .openapi({ example })
    .transform((value) => value.toLowerCase() as T);
export const addressInput = lowercase<Address>(40, "0x5fc5360d0400a0fd4f2af552add042d716f1d168");
export const hashInput = lowercase<Hex>(64, `0x${"ab".repeat(32)}`);

export const paging = {
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(25)
    .openapi({ type: "integer", minimum: 1, maximum: 100, default: 25 }),
  cursor: z.string().max(200).optional().openapi({ description: "`nextCursor` of the page before" }),
};

export function describeApi(app: OpenAPIHono<AppEnv>, publicUrl: string): void {
  let document: ReturnType<typeof app.getOpenAPI31Document> | undefined;
  app.get("/v1/openapi.json", (c) => {
    document ??= app.getOpenAPI31Document(about(publicUrl));
    c.header("Cache-Control", "public, max-age=300");
    return c.json(document);
  });
}
const about = (publicUrl: string) => ({
  openapi: "3.1.0",
  info: {
    title: "Kireal API",
    version: VERSION,
    description:
      "What a token on Robinhood Chain can really be sold for. Amounts are whole numbers in the smallest unit, as " +
      "strings. Times are Unix seconds. Addresses are lowercase. The hash of a report is the keccak256 of its " +
      "result file, so anyone can compute it again from its snapshot file.",
  },
  servers: [{ url: publicUrl }],
});
