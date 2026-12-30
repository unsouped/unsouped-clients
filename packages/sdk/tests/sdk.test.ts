import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  Unsouped,
  UnsoupedAuthError,
  UnsoupedBlockedError,
  UnsoupedConflictError,
  UnsoupedPaymentRequiredError,
  UnsoupedRateLimitError,
  UnsoupedServerError,
  UnsoupedValidationError,
  MAX_PARSE_BYTES,
  SANDBOX_URLS,
} from "../src/index.js";
import { type MockV1ServerHandle, startMockV1Server } from "./mock-v1-server.js";

describe("@unsouped/sdk against live local mock v1 HTTP server", () => {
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

  it("parses X-Unsouped-* telemetry headers and frozen OpenAPI scrape 200 OK envelope", async () => {
    const client = new Unsouped({
      apiKey: "usp_live_demo123",
      baseUrl: server.baseUrl,
    });

    const res = await client.scrape({
      url: "https://example.com",
      formats: ["markdown", "links"],
      maxCredits: 3,
      country: "DE",
    });

    expect(res.id).toMatch(/^req_mock_/);
    expect(res.status).toBe("unlocked");
    expect(res.data.url).toBe("https://example.com");
    expect(res.data.finalUrl).toBe("https://example.com");
    expect(res.data.targetStatus).toBe(200);
    expect(res.data.title).toBe("Example Page");
    expect(res.data.markdown).toContain("Example Page");
    expect(res.data.links).toEqual(["https://example.com/docs", "https://example.com/pricing"]);
    expect(res.metadata.partial).toBe(false);
    expect(res.metadata.sandbox).toBe(false);
    expect(res.billing.creditsCharged).toBe(1);
    expect(res.execution.tier).toBe("T1");
    expect(res.telemetry.requestId).toMatch(/^req_mock_/);
    expect(res.telemetry.region).toBe("eu-de-fsn1");
    expect(res.telemetry.proxyCountry).toBe("DE");
    expect(res.telemetry.retention).toBe("tenant-cache-24h");
    expect(res.telemetry.boundary).toBe("eu-strict");
    expect(res.telemetry.tier).toBe("T1");
    expect(res.telemetry.cache).toBe("MISS");
    expect(res.telemetry.creditsCharged).toBe(1);
    expect(res.telemetry.creditsRemaining).toBe(999);
    expect(server.requests[0]?.idempotencyKey).toMatch(/^usp_idem_/);
  });

  it("supports usp_test_ deterministic sandbox fixtures at 0 credits", async () => {
    const client = new Unsouped({
      apiKey: "usp_test_sandbox",
      baseUrl: server.baseUrl,
    });
    expect(client.isSandbox).toBe(true);

    const ok = await client.scrape({ url: SANDBOX_URLS.OK });
    expect(ok.status).toBe("unlocked");
    expect(ok.metadata.sandbox).toBe(true);
    expect(ok.telemetry.creditsCharged).toBe(0);
    expect(ok.data.title).toBe("Unsouped Sandbox Fixture");

    await expect(client.scrape({ url: SANDBOX_URLS.BLOCKED })).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(UnsoupedBlockedError);
      const blocked = err as UnsoupedBlockedError;
      expect(blocked.status).toBe(424);
      expect(blocked.code).toBe("TARGET_BLOCKED");
      expect(blocked.rejectCode).toBe("TARGET_BLOCKED");
      expect(blocked.failedBy).toBe("target");
      expect(blocked.targetStatus).toBe(403);
      expect(blocked.creditsCharged).toBe(0);
      return true;
    });

    // Verify 424 TARGET_BLOCKED is NOT auto-retried even when server marks failure.retryable: true
    expect(server.requests.filter((r) => r.path === "/v1/scrape")).toHaveLength(2);

    await expect(client.scrape({ url: SANDBOX_URLS.LOGIN_WALL })).rejects.toMatchObject({
      name: "UnsoupedBlockedError",
      status: 424,
      code: "LOGIN_WALL",
      creditsCharged: 0,
    });

    await expect(client.scrape({ url: SANDBOX_URLS.NOT_FOUND })).rejects.toMatchObject({
      name: "UnsoupedBlockedError",
      status: 424,
      code: "TARGET_NOT_FOUND",
      creditsCharged: 0,
    });

    await expect(client.parse({ url: SANDBOX_URLS.SCANNED_PDF })).rejects.toSatisfy(
      (err: unknown) => {
        expect(err).toBeInstanceOf(UnsoupedValidationError);
        const valErr = err as UnsoupedValidationError;
        expect(valErr.status).toBe(422);
        expect(valErr.code).toBe("SCANNED_PDF_NO_OCR");
        expect(valErr.creditsCharged).toBe(0);
        return true;
      },
    );
  });

  it("maps 402, 409, 422, 424, 429, 401, and 503 to typed error classes", async () => {
    const emptyWallet = new Unsouped({
      apiKey: "usp_live_empty_wallet",
      baseUrl: server.baseUrl,
    });
    await expect(emptyWallet.scrape({ url: "https://example.com" })).rejects.toBeInstanceOf(
      UnsoupedPaymentRequiredError,
    );

    const badAuth = new Unsouped({
      apiKey: "invalid_key",
      baseUrl: server.baseUrl,
    });
    await expect(badAuth.scrape({ url: "https://example.com" })).rejects.toBeInstanceOf(
      UnsoupedAuthError,
    );

    const client = new Unsouped({
      apiKey: "usp_live_demo",
      baseUrl: server.baseUrl,
      maxRetries: 0,
    });

    // 422 BUDGET_EXCEEDED
    await expect(
      client.scrape({ url: "https://example.com/t3", maxCredits: 1 }),
    ).rejects.toMatchObject({
      name: "UnsoupedValidationError",
      status: 422,
      code: "BUDGET_EXCEEDED",
      creditsCharged: 0,
    });

    // 422 TDM_OPT_OUT_BLOCKED
    await expect(
      client.scrape({ url: "https://example.com/tdm-opt-out", complianceMode: "strict-eu" }),
    ).rejects.toMatchObject({
      name: "UnsoupedValidationError",
      status: 422,
      code: "TDM_OPT_OUT_BLOCKED",
    });

    // 422 PRIVACY_BOUNDARY_VIOLATION on search with zdr: true
    await expect(client.search({ query: "eu ai act", zdr: true })).rejects.toMatchObject({
      name: "UnsoupedValidationError",
      status: 422,
      code: "PRIVACY_BOUNDARY_VIOLATION",
    });

    // Client-side 25 MiB cap on parse()
    await expect(
      client.parse({
        file: new Uint8Array(MAX_PARSE_BYTES + 1),
        filename: "oversized.pdf",
      }),
    ).rejects.toMatchObject({
      name: "UnsoupedValidationError",
      status: 422,
      code: "PAYLOAD_TOO_LARGE",
    });

    // 409 IDEMPOTENCY_IN_FLIGHT
    server.setInFlightIdempotencyKey("idem-live-1");
    await expect(
      client.scrape({ url: "https://example.com" }, { idempotencyKey: "idem-live-1" }),
    ).rejects.toBeInstanceOf(UnsoupedConflictError);

    // 422 IDEMPOTENCY_PAYLOAD_MISMATCH
    await client.scrape({ url: "https://example.com/a" }, { idempotencyKey: "idem-mismatch" });
    await expect(
      client.scrape({ url: "https://example.com/b" }, { idempotencyKey: "idem-mismatch" }),
    ).rejects.toMatchObject({
      name: "UnsoupedValidationError",
      code: "IDEMPOTENCY_PAYLOAD_MISMATCH",
    });

    // 409 IDEMPOTENCY_ZDR_NO_REPLAY
    await client.scrape(
      { url: "https://example.com/zdr", zdr: true },
      { idempotencyKey: "idem-zdr" },
    );
    await expect(
      client.scrape({ url: "https://example.com/zdr", zdr: true }, { idempotencyKey: "idem-zdr" }),
    ).rejects.toMatchObject({
      name: "UnsoupedConflictError",
      code: "IDEMPOTENCY_ZDR_NO_REPLAY",
    });

    // 429 with Retry-After + failure.retryAfterSeconds
    server.enqueueFailure("/v1/scrape", {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: "Concurrency limit reached",
      retryAfter: 7,
    });
    await expect(client.scrape({ url: "https://example.com" })).rejects.toSatisfy(
      (err: unknown) => {
        expect(err).toBeInstanceOf(UnsoupedRateLimitError);
        expect((err as UnsoupedRateLimitError).retryAfter).toBe(7);
        return true;
      },
    );

    // 503 retryable server error (exhausted when maxRetries: 0)
    server.enqueueFailure("/v1/scrape", {
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "Worker saturated",
    });
    await expect(client.scrape({ url: "https://example.com" })).rejects.toBeInstanceOf(
      UnsoupedServerError,
    );
  });

  it("preserves the exact same Idempotency-Key across 503 and 429 retries", async () => {
    server.enqueueFailure("/v1/scrape", {
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "Transient worker saturation",
    });
    server.enqueueFailure("/v1/scrape", {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: "Short burst",
      retryAfter: 0,
    });

    const client = new Unsouped({
      apiKey: "usp_live_demo",
      baseUrl: server.baseUrl,
      maxRetries: 3,
      retryBaseDelayMs: 10,
      retryMaxDelayMs: 50,
    });

    const res = await client.scrape({ url: "https://example.com/retry-test" });
    expect(res.status).toBe("unlocked");
    expect(server.requests).toHaveLength(3);

    const keys = server.requests.map((r) => r.idempotencyKey);
    expect(keys[0]).toMatch(/^usp_idem_/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });

  it("supports crawlAndWait, paused_insufficient_credits, resumeCrawl, cancelCrawl, and batchAndWait", async () => {
    const client = new Unsouped({
      apiKey: "usp_live_demo",
      baseUrl: server.baseUrl,
    });

    // Crawl pauses on insufficient credits -> resume (202 queued) -> waitForCrawl finishes
    const paused = await client.crawlAndWait(
      { url: "https://example.com/pause-me", limit: 10 },
      { pollIntervalMs: 5 },
    );
    expect(paused.status).toBe("paused_insufficient_credits");
    expect(paused.pagesCompleted).toBe(1);
    expect(paused.pagesDiscovered).toBe(2);

    const resumed = await client.resumeCrawl(paused.jobId);
    expect(resumed.status).toBe("queued");
    expect(resumed.billing.creditsCharged).toBe(0);

    const finished = await client.waitForCrawl(paused.jobId, {
      pollIntervalMs: 5,
      limit: 50,
      offset: 0,
    });
    expect(finished.status).toBe("completed");
    expect(finished.pages).toHaveLength(2);
    expect(finished.pages[0]?.status).toBe("unlocked");
    expect(finished.creditsSpent).toBe(2);

    const cancelled = await client.cancelCrawl(paused.jobId);
    expect(cancelled.cancelled).toBe(true);

    // Batch end-to-end
    const batch = await client.batchAndWait(
      { urls: ["https://example.com/1", "https://example.com/2"] },
      { pollIntervalMs: 5 },
    );
    expect(batch.status).toBe("completed");
    expect(batch.totalItems).toBe(2);
    expect(batch.completedItems).toBe(2);
    expect(batch.items).toHaveLength(2);
    expect(batch.items[0]?.status).toBe("unlocked");
  });

  it("covers prices (unauthenticated list), estimate, map, search, parse (URL + multipart), and disputes", async () => {
    const publicClient = new Unsouped({ baseUrl: server.baseUrl });
    const prices = await publicClient.prices();
    expect(prices.currency).toBe("EUR");
    expect(prices.payOnlyForUnlocked).toBe(true);
    expect(Array.isArray(prices.plans)).toBe(true);
    expect(prices.plans.find((p) => p.tier === "pro")?.includesZdr).toBe(true);

    const client = new Unsouped({ apiKey: "usp_live_demo", baseUrl: server.baseUrl });

    const est = await client.estimate({ url: "https://example.com/t3" });
    expect(est.domain).toBe("example.com");
    expect(est.tierHint).toBe("T3a");
    expect(est.wafFamily).toBe("cloudflare");
    expect(est.confidenceBand).toBe("high");
    expect(est.creditRange.totalMin).toBe(3);

    const mapped = await client.map({ url: "https://example.com" });
    expect(mapped.data.urls).toHaveLength(3);
    expect(mapped.data.totalUrls).toBe(3);
    expect(mapped.telemetry.boundary).toBe("eu-strict");

    const searched = await client.search({
      query: "EU GDPR scraping",
      strictEuOnly: true,
      allowExternalSearch: true,
    });
    expect(searched.data.query).toBe("EU GDPR scraping");
    expect(searched.data.results[0]?.url).toBe("https://example.eu/guide");
    expect(searched.data.totalResults).toBe(1);
    expect(searched.telemetry.boundary).toBe("external-serp-query");

    const parsedUrl = await client.parse({ url: "https://example.com/report.pdf" });
    expect(parsedUrl.status).toBe("parsed");
    expect(parsedUrl.data.kind).toBe("pdf");
    expect(parsedUrl.data.markdown).toContain("Parsed Document");

    const pdfBytes = new TextEncoder().encode("%PDF-1.7 mock pdf content");
    const parsedFile = await client.parse({
      file: pdfBytes,
      filename: "report.pdf",
      contentType: "application/pdf",
    });
    expect(parsedFile.status).toBe("parsed");
    expect(parsedFile.data.markdown).toContain("Parsed Multipart Document");

    const dispute = await client.dispute({
      requestId: "req_mock_0001",
      reason: "Page returned soft-block captcha overlay",
    });
    expect(dispute.id).toMatch(/^dsp_/);
    expect(dispute.status).toBe("auto_refunded");
    expect(dispute.creditsRefunded).toBe(1);
    expect(dispute.refundedToOriginalBucket).toBe(true);

    await expect(
      client.dispute({
        requestId: "req_mock_0001",
        reason: "Duplicate dispute should conflict",
      }),
    ).rejects.toMatchObject({
      name: "UnsoupedConflictError",
      code: "DISPUTE_ALREADY_EXISTS",
    });
  });

  it("honors retryable: false on 429/5xx, retries 409 IDEMPOTENCY_IN_FLIGHT, paginates job results, and sends parse mode + serpTier", async () => {
    const client = new Unsouped({
      apiKey: "usp_live_demo",
      baseUrl: server.baseUrl,
      maxRetries: 2,
      retryBaseDelayMs: 5,
      retryMaxDelayMs: 20,
    });

    // 1. Explicit retryable: false on 429 must NOT retry
    server.enqueueFailure("/v1/scrape", {
      status: 429,
      code: "OAUTH_CLIENT_SPEND_LIMIT_EXCEEDED",
      message: "Client spend limit exceeded",
      retryable: false,
      retryAfter: 60,
    });
    await expect(client.scrape({ url: "https://example.com" })).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(UnsoupedRateLimitError);
      expect((err as UnsoupedRateLimitError).retryable).toBe(false);
      return true;
    });
    expect(server.requests.filter((r) => r.path === "/v1/scrape")).toHaveLength(1);

    // 2. 409 IDEMPOTENCY_IN_FLIGHT with retryable: true retries with the same Idempotency-Key
    server.reset();
    server.enqueueFailure("/v1/scrape", {
      status: 409,
      code: "IDEMPOTENCY_IN_FLIGHT",
      message: "In flight",
      retryable: true,
      retryAfter: 0,
    });
    const inFlightRes = await client.scrape({ url: "https://example.com" });
    expect(inFlightRes.status).toBe("unlocked");
    const scrapeReqs = server.requests.filter((r) => r.path === "/v1/scrape");
    expect(scrapeReqs).toHaveLength(2);
    expect(scrapeReqs[1]?.idempotencyKey).toBe(scrapeReqs[0]?.idempotencyKey);

    // 3. Scrape JSON returns openrouter-eu provider cleanly
    const jsonScrape = await client.scrape({
      url: "https://example.com",
      formats: ["json"],
      json: { schema: { type: "object" } },
      maxCredits: 5,
    });
    expect(jsonScrape.metadata.llm?.provider).toBe("openrouter-eu");

    // 4. Paginated getAllCrawlResults / getAllBatchResults at 0 cr
    const crawl = await client.crawlAndWait({ url: "https://example.com/docs" }, { pollIntervalMs: 5 });
    const allCrawlItems = await client.getAllCrawlResults(crawl.jobId, { limit: 1 });
    expect(allCrawlItems).toHaveLength(2);
    expect(allCrawlItems[0]?.markdown).toContain("Artifact Markdown");

    const batch = await client.batchAndWait(
      { urls: ["https://example.com/1", "https://example.com/2"] },
      { pollIntervalMs: 5 },
    );
    const allBatchItems = await client.getAllBatchResults(batch.jobId, { limit: 1 });
    expect(allBatchItems).toHaveLength(2);

    // 5. Multipart parse forwards mode, country, complianceMode, and respectRobots; search forwards serpTier
    const parsedFile = await client.parse({
      file: new TextEncoder().encode("%PDF-1.7 test"),
      filename: "scan.pdf",
      contentType: "application/pdf",
      mode: "auto",
      country: "DE",
      complianceMode: "strict-eu",
      respectRobots: true,
    });
    expect(parsedFile.status).toBe("parsed");
    const lastParseReq = server.requests.filter((r) => r.path === "/v1/parse").at(-1);
    expect(lastParseReq?.bodyText).toContain('name="mode"');
    expect(lastParseReq?.bodyText).toContain("auto");
    expect(lastParseReq?.bodyText).toContain('name="country"');
    expect(lastParseReq?.bodyText).toContain("DE");
    expect(lastParseReq?.bodyText).toContain('name="complianceMode"');
    expect(lastParseReq?.bodyText).toContain("strict-eu");
    expect(lastParseReq?.bodyText).toContain('name="respectRobots"');
    expect(lastParseReq?.bodyText).toContain("true");

    // 6. getAllCrawlResults retries stalled hasMore pages and throws instead of silently returning truncated data
    let stallCalls = 0;
    const skippedSeen: Array<{ id: string; reason: string }> = [];
    const stalledClient = new Unsouped({
      apiKey: "usp_live_stall",
      baseUrl: server.baseUrl,
      retryBaseDelayMs: 1,
      retryMaxDelayMs: 5,
      fetch: async () => {
        stallCalls += 1;
        return new Response(
          JSON.stringify({
            jobId: "job_stall",
            kind: "crawl",
            results: [],
            returnedCount: 0,
            totalAvailable: 10,
            offset: 0,
            limit: 10,
            hasMore: true,
            nextOffset: 0,
            truncatedReason: "deadline_exceeded",
            skippedItems: [{ id: "pg_big", reason: "too_large" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    await expect(
      stalledClient.getAllCrawlResults("job_stall", {
        onSkipped: (items) => skippedSeen.push(...items),
      }),
    ).rejects.toMatchObject({
      code: "RESULTS_PAGINATION_STALLED",
      retryable: true,
    });
    expect(stallCalls).toBe(3);
    expect(skippedSeen.length).toBeGreaterThan(0);

    const euSearch = await client.search({
      query: "eu ai act",
      serpTier: "eu_dpa",
      resolveRedirectLinks: true,
    });
    expect(euSearch.metadata.serpTier).toBe("eu_dpa");
  });
});
