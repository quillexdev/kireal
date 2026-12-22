import { z } from "zod";

// How a client reads the description of this API. The tests and the suite of docs/12 take answers apart with it.

const jsonSchema = z.record(z.string(), z.unknown());
const content = z.partialRecord(z.enum(["application/json", "text/plain"]), z.strictObject({ schema: jsonSchema }));
const operation = z.strictObject({
  summary: z.string().min(1),
  description: z.string().min(1).optional(),
  parameters: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        in: z.enum(["path", "query"]),
        required: z.boolean().default(false),
        description: z.string().min(1).optional(),
        schema: jsonSchema,
      }),
    )
    .default([]),
  requestBody: z.strictObject({ required: z.boolean(), content }).optional(),
  responses: z.record(z.string().regex(/^[2-5]\d\d$/), z.strictObject({ description: z.string().min(1), content })),
});

/** The parts of OpenAPI 3.1 that a document about this API needs. Anything else in it would be a mistake. */
export const documentSchema = z.strictObject({
  openapi: z.literal("3.1.0"),
  info: z.strictObject({ title: z.string().min(1), version: z.string().min(1), description: z.string().min(1) }),
  servers: z.tuple([z.strictObject({ url: z.url() })]),
  paths: z.record(z.string().startsWith("/v1/"), z.partialRecord(z.enum(["get", "post"]), operation)),
  components: z.strictObject({
    schemas: z.record(z.string().regex(/^[\w.-]+$/), jsonSchema),
    parameters: z.strictObject({}),
  }),
  webhooks: z.strictObject({}),
});
export type ApiDocument = z.output<typeof documentSchema>;
export type Method = "get" | "post";

/** Every operation with its name, such as `GET /v1/reports/{hash}`. */
export const operationsOf = ({ paths }: ApiDocument) =>
  Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({
      name: `${method.toUpperCase()} ${path}`,
      path,
      operation,
    })),
  );

/** What a client that was made from this document takes for an answer. */
export function reader({ components }: ApiDocument, schema: object): z.ZodType {
  const standalone = JSON.stringify({ ...schema, $defs: components.schemas });
  return z.fromJSONSchema(JSON.parse(standalone.replaceAll("#/components/schemas/", "#/$defs/")));
}

/**
 * Reads an answer like such a client. Null if the document doesn't mention this status for this route. What is wrong
 * with the answer comes as a list of problems.
 */
export async function readAnswer(
  doc: ApiDocument,
  method: Method,
  path: string,
  response: Response,
): Promise<{ readonly body: unknown; readonly problems: readonly string[] } | null> {
  const described = doc.paths[path]?.[method]?.responses[response.status];
  if (!described) return null;
  const type = response.headers.get("Content-Type")?.split(";")[0];
  const [[wanted, media] = []] = Object.entries(described.content);
  if (type !== wanted) return { body: null, problems: [`It is ${type} and should be ${wanted}`] };
  const body: unknown = type === "application/json" ? await response.json() : await response.text();
  const read = reader(doc, media?.schema ?? {}).safeParse(body);
  const problems = read.error?.issues.map(({ path, message }) => `${path.join(".")}: ${message}`) ?? [];
  return { body, problems };
}
