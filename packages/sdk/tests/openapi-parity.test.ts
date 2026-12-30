import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REJECT_CODES, SANDBOX_URLS, Unsouped, UnsoupedBlockedError } from "../src/index.js";
import { type MockV1ServerHandle, startMockV1Server } from "./mock-v1-server.js";

type JsonSchema = Record<string, unknown>;

function validateAgainstOpenApiSchema(
  value: unknown,
  schema: JsonSchema,
  path = "$",
): string[] {
  const errors: string[] = [];

  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf as JsonSchema[];
    const matchesAny = branches.some(
      (branch) => validateAgainstOpenApiSchema(value, branch, path).length === 0,
    );
    if (!matchesAny) {
      errors.push(`${path}: value ${JSON.stringify(value)} did not match anyOf`);
    }
    return errors;
  }

  if ("const" in schema && value !== schema.const) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
    return errors;
  }

  if (Array.isArray(schema.enum) && !(schema.enum as unknown[]).includes(value)) {
    errors.push(`${path}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
    return errors;
  }

  const expectedTypes = Array.isArray(schema.type)
    ? (schema.type as string[])
    : typeof schema.type === "string"
      ? [schema.type]
      : [];

  if (expectedTypes.length > 0) {
    const ok = expectedTypes.some((t) => {
      if (t === "null") return value === null;
      if (t === "array") return Array.isArray(value);
      if (t === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
      if (t === "integer") return typeof value === "number" && Number.isInteger(value);
      if (t === "number") return typeof value === "number" && Number.isFinite(value);
      if (t === "boolean") return typeof value === "boolean";
      if (t === "string") return typeof value === "string";
      return true;
    });
    if (!ok) {
      errors.push(`${path}: expected type ${expectedTypes.join("|")}, got ${typeof value} (${JSON.stringify(value)})`);
      return errors;
    }
  }

  if (value === null || value === undefined) {
    return errors;
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      errors.push(`${path}: ${value} <= exclusiveMinimum ${schema.exclusiveMinimum}`);
    }
  }

  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    for (let i = 0; i < value.length; i++) {
      errors.push(
        ...validateAgainstOpenApiSchema(value[i], schema.items as JsonSchema, `${path}[${i}]`),
      );
    }
  }

  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required as string[]) {
        if (!(reqKey in obj)) {
          errors.push(`${path}: missing required property "${reqKey}"`);
        }
      }
    }
    if (schema.properties && typeof schema.properties === "object") {
      const props = schema.properties as Record<string, JsonSchema>;
      for (const [k, propSchema] of Object.entries(props)) {
        if (k in obj) {
          errors.push(...validateAgainstOpenApiSchema(obj[k], propSchema, `${path}.${k}`));
        }
      }
    }
  }

  return errors;
}

const candidatePaths = [
  process.env.UNSOUPED_OPENAPI_PATH,
  resolve(process.cwd(), "../../apps/api/openapi.json"),
  resolve(process.cwd(), "openapi.json"),
  resolve(process.cwd(), "../../openapi.json"),
  resolve(process.cwd(), "apps/api/openapi.json"),
].filter((p): p is string => Boolean(p));

const openApiPath = candidatePaths.find((p) => existsSync(p));

describe("OpenAPI 3.1 contract parity (against frozen openapi.json)", () => {
  let server: MockV1ServerHandle;
  let spec: {
    components?: {
      schemas?: Record<string, { enum?: string[] }>;
    };
    paths: Record<
      string,
      Record<
        string,
        {
          requestBody?: { content?: Record<string, { schema?: JsonSchema }> };
          responses: Record<string, { content?: { "application/json"?: { schema?: JsonSchema } } }>;
        }
      >
    >;
  };

  beforeAll(async () => {
    expect(openApiPath, "openapi.json snapshot must exist in standalone checkout").toBeTruthy();
    spec = JSON.parse(readFileSync(openApiPath!, "utf8"));
    server = await startMockV1Server();
  });

  afterAll(async () => {
    await server.close();
  });

  function responseSchema(path: string, method: string, status: string): JsonSchema {
    const schema = spec.paths[path]?.[method]?.responses?.[status]?.content?.["application/json"]?.schema;
    if (!schema) {
      throw new Error(`Missing OpenAPI response schema for ${method.toUpperCase()} ${path} ${status}`);
    }
    return schema;
  }

  it("validates every SDK endpoint response and error envelope against frozen OpenAPI 3.1 schemas", async () => {
    const client = new Unsouped({ apiKey: "usp_live_parity", baseUrl: server.baseUrl });

    const stripTelemetry = <T extends { telemetry?: unknown }>(obj: T) => {
      const { telemetry: _t, ...rest } = obj;
      return rest;
    };

    const scrape = await client.scrape({ url: "https://example.com", formats: ["markdown", "json"], json: { schema: { type: "object" } }, maxCredits: 5 });
    expect(validateAgainstOpenApiSchema(stripTelemetry(scrape), responseSchema("/v1/scrape", "post", "200"))).toEqual([]);

    const map = await client.map({ url: "https://example.com" });
    expect(validateAgainstOpenApiSchema(stripTelemetry(map), responseSchema("/v1/map", "post", "200"))).toEqual([]);

    const search = await client.search({ query: "eu ai act", scrapeResults: true });
    expect(validateAgainstOpenApiSchema(stripTelemetry(search), responseSchema("/v1/search", "post", "200"))).toEqual([]);

    const parse = await client.parse({ url: "https://example.com/report.pdf" });
    expect(validateAgainstOpenApiSchema(stripTelemetry(parse), responseSchema("/v1/parse", "post", "200"))).toEqual([]);

    const prices = await client.prices();
    expect(validateAgainstOpenApiSchema(stripTelemetry(prices), responseSchema("/v1/prices", "get", "200"))).toEqual([]);

    const estimate = await client.estimate({ url: "https://example.com/t3" });
    expect(validateAgainstOpenApiSchema(stripTelemetry(estimate), responseSchema("/v1/estimate", "post", "200"))).toEqual([]);

    const dispute = await client.dispute({ requestId: "req_mock_0001", reason: "Soft-block challenge returned" });
    expect(validateAgainstOpenApiSchema(stripTelemetry(dispute), responseSchema("/v1/disputes", "post", "200"))).toEqual([]);

    const crawlCreated = await client.crawl({ url: "https://example.com/pause-me" });
    expect(validateAgainstOpenApiSchema(stripTelemetry(crawlCreated), responseSchema("/v1/crawl", "post", "202"))).toEqual([]);

    const crawlPaused = await client.getCrawl(crawlCreated.jobId);
    expect(validateAgainstOpenApiSchema(stripTelemetry(crawlPaused), responseSchema("/v1/crawl/{id}", "get", "200"))).toEqual([]);

    const crawlResumed = await client.resumeCrawl(crawlCreated.jobId);
    expect(validateAgainstOpenApiSchema(stripTelemetry(crawlResumed), responseSchema("/v1/crawl/{id}/resume", "post", "202"))).toEqual([]);

    const crawlCancelled = await client.cancelCrawl(crawlCreated.jobId);
    expect(validateAgainstOpenApiSchema(stripTelemetry(crawlCancelled), responseSchema("/v1/crawl/{id}", "delete", "200"))).toEqual([]);

    const crawlResults = await client.getCrawlResults(crawlCreated.jobId);
    expect(
      validateAgainstOpenApiSchema(
        stripTelemetry(crawlResults),
        responseSchema("/v1/crawl/{id}/results", "get", "200"),
      ),
    ).toEqual([]);

    const batchCreated = await client.batch({ urls: ["https://example.com/1", "https://example.com/2"] });
    expect(validateAgainstOpenApiSchema(stripTelemetry(batchCreated), responseSchema("/v1/batch", "post", "202"))).toEqual([]);

    const batchStatus = await client.getBatch(batchCreated.jobId);
    expect(validateAgainstOpenApiSchema(stripTelemetry(batchStatus), responseSchema("/v1/batch/{id}", "get", "200"))).toEqual([]);

    const batchResults = await client.getBatchResults(batchCreated.jobId);
    expect(
      validateAgainstOpenApiSchema(
        stripTelemetry(batchResults),
        responseSchema("/v1/batch/{id}/results", "get", "200"),
      ),
    ).toEqual([]);

    const batchCancelled = await client.cancelBatch(batchCreated.jobId);
    expect(validateAgainstOpenApiSchema(stripTelemetry(batchCancelled), responseSchema("/v1/batch/{id}", "delete", "200"))).toEqual([]);

    // Enum parity: SDK REJECT_CODES must match frozen OpenAPI RejectCode enum 1:1
    expect([...REJECT_CODES]).toEqual(spec.components?.schemas?.RejectCode?.enum);

    // Error envelope parity (424)
    try {
      await client.scrape({ url: SANDBOX_URLS.BLOCKED });
      expect.unreachable("Should have thrown UnsoupedBlockedError");
    } catch (err) {
      expect(err).toBeInstanceOf(UnsoupedBlockedError);
      expect(
        validateAgainstOpenApiSchema(
          (err as UnsoupedBlockedError).rawBody,
          responseSchema("/v1/scrape", "post", "424"),
        ),
      ).toEqual([]);
    }
  });
});
