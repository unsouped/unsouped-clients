import { Unsouped } from "@unsouped/sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type MockV1ServerHandle, startMockV1Server } from "../../sdk/tests/mock-v1-server.js";
import { createUnsoupedTools, truncateText } from "../src/index.js";

describe("@unsouped/ai-sdk Vercel AI SDK tools", () => {
  let server: MockV1ServerHandle;

  beforeAll(async () => {
    server = await startMockV1Server();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(() => {
    server.reset();
  });

  it("executes scrape, search, map, parse, and estimate tools aligned with OpenAPI v1", async () => {
    const client = new Unsouped({ apiKey: "usp_live_aisdk", baseUrl: server.baseUrl });
    const tools = createUnsoupedTools(client, { maxOutputChars: 7_200 });

    // Both inputSchema (AI SDK v5+) and parameters (AI SDK v4) are exposed
    expect(tools.scrape.inputSchema).toBe(tools.scrape.parameters);

    const est = await tools.estimate.execute({
      url: "https://example.com/t3",
      formats: ["markdown"],
    });
    expect(est.ok).toBe(true);
    if (est.ok) {
      expect(est.domain).toBe("example.com");
      expect(est.tierHint).toBe("T3a");
      expect(est.confidenceBand).toBe("high");
      expect(est.creditRange.totalMin).toBe(3);
      expect(est.creditsCharged).toBe(0);
    }

    const scraped = await tools.scrape.execute({
      url: "https://example.com",
      retainLinks: "citations",
    });
    expect(scraped.ok).toBe(true);
    if (scraped.ok) {
      expect(scraped.markdown).toContain("[1]: https://example.com");
      expect(scraped.title).toBe("Example Page");
      expect(scraped.creditsCharged).toBe(1);
    }

    const mapped = await tools.map.execute({
      url: "https://example.com",
      discovery: "sitemap",
      limit: 20,
    });
    expect(mapped.ok).toBe(true);
    if (mapped.ok) {
      expect(mapped.urls).toHaveLength(3);
      expect(mapped.totalUrls).toBe(3);
    }

    // searchTool respects caller maxOutputChars (7,200 > 6,000 default) and strictly bounds output
    const searched = await tools.search.execute({
      query: "EU AI Act",
      limit: 5,
      scrapeResults: true,
    });
    expect(searched.ok).toBe(true);
    if (searched.ok) {
      expect(searched.totalResults).toBe(1);
      expect(searched.results[0]?.url).toBe("https://example.eu/guide");
      const md = searched.results[0]?.markdown ?? "";
      expect(md.length).toBeGreaterThan(6_000);
      expect(md.length).toBeLessThanOrEqual(7_200);
    }

    const parsed = await tools.parse.execute({ url: "https://example.com/report.pdf" });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.kind).toBe("pdf");
      expect(parsed.markdown).toContain("Parsed Document");
    }
  });

  it("strictly enforces maxOutputChars including truncation suffix", () => {
    const long = "a".repeat(200);
    const res100 = truncateText(long, 100);
    expect(res100.truncated).toBe(true);
    expect(res100.text!.length).toBeLessThanOrEqual(100);

    const resTiny = truncateText(long, 10);
    expect(resTiny.truncated).toBe(true);
    expect(resTiny.text!.length).toBe(10);
  });

  it("distinguishes 424/422 blocks from auth, payment, rate-limit, and server errors", async () => {
    const sandboxClient = new Unsouped({ apiKey: "usp_test_aisdk", baseUrl: server.baseUrl });
    const tools = createUnsoupedTools(sandboxClient, { defaultStrictEuOnly: true });

    // 424 TARGET_BLOCKED -> blocked: true, errorType: "blocked"
    const blocked = await tools.scrape.execute({
      url: "https://test.unsouped.local/blocked",
      retainLinks: "citations",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.blocked).toBe(true);
      expect(blocked.errorType).toBe("blocked");
      expect(blocked.creditsCharged).toBe(0);
      expect(blocked.code).toBe("TARGET_BLOCKED");
      expect(blocked.message).toContain("0 credits charged");
    }

    // 422 SCANNED_PDF_NO_OCR -> blocked: true, errorType: "blocked"
    const scanned = await tools.parse.execute({
      url: "https://test.unsouped.local/scanned-pdf",
    });
    expect(scanned.ok).toBe(false);
    if (!scanned.ok) {
      expect(scanned.blocked).toBe(true);
      expect(scanned.errorType).toBe("blocked");
      expect(scanned.code).toBe("SCANNED_PDF_NO_OCR");
    }

    // 422 PRIVACY_BOUNDARY_VIOLATION -> blocked: true, errorType: "blocked"
    const zoneViolation = await tools.search.execute({
      query: "eu privacy",
      limit: 5,
      scrapeResults: false,
    });
    expect(zoneViolation.ok).toBe(false);
    if (!zoneViolation.ok) {
      expect(zoneViolation.blocked).toBe(true);
      expect(zoneViolation.errorType).toBe("blocked");
      expect(zoneViolation.code).toBe("PRIVACY_BOUNDARY_VIOLATION");
    }

    // 401 UNAUTHORIZED -> NEVER blocked: true!
    const badAuthTools = createUnsoupedTools({ apiKey: "invalid_key", baseUrl: server.baseUrl });
    const authRes = await badAuthTools.scrape.execute({
      url: "https://example.com",
      retainLinks: "citations",
    });
    expect(authRes.ok).toBe(false);
    if (!authRes.ok) {
      expect(authRes.blocked).toBe(false);
      expect(authRes.errorType).toBe("auth");
      expect(authRes.status).toBe(401);
    }

    // 402 INSUFFICIENT_CREDITS -> NEVER blocked: true!
    const emptyTools = createUnsoupedTools({
      apiKey: "usp_live_empty_wallet",
      baseUrl: server.baseUrl,
    });
    const payRes = await emptyTools.scrape.execute({
      url: "https://example.com",
      retainLinks: "citations",
    });
    expect(payRes.ok).toBe(false);
    if (!payRes.ok) {
      expect(payRes.blocked).toBe(false);
      expect(payRes.errorType).toBe("payment_required");
      expect(payRes.status).toBe(402);
    }

    // 429 RATE_LIMIT_EXCEEDED -> blocked: false, errorType: "rate_limited", retryAfter preserved
    const noRetryClient = new Unsouped({
      apiKey: "usp_live_demo",
      baseUrl: server.baseUrl,
      maxRetries: 0,
    });
    const noRetryTools = createUnsoupedTools(noRetryClient);
    server.enqueueFailure("/v1/scrape", {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: "Too many requests",
      retryAfter: 11,
    });
    const rlRes = await noRetryTools.scrape.execute({
      url: "https://example.com",
      retainLinks: "citations",
    });
    expect(rlRes.ok).toBe(false);
    if (!rlRes.ok) {
      expect(rlRes.blocked).toBe(false);
      expect(rlRes.errorType).toBe("rate_limited");
      expect(rlRes.retryAfter).toBe(11);
    }

    // 503 SERVICE_UNAVAILABLE -> blocked: false, errorType: "server_error"
    server.enqueueFailure("/v1/scrape", {
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "Worker down",
    });
    const srvRes = await noRetryTools.scrape.execute({
      url: "https://example.com",
      retainLinks: "citations",
    });
    expect(srvRes.ok).toBe(false);
    if (!srvRes.ok) {
      expect(srvRes.blocked).toBe(false);
      expect(srvRes.errorType).toBe("server_error");
    }
  });
});
