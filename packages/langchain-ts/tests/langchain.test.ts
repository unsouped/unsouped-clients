import { Unsouped } from "@unsouped/sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type MockV1ServerHandle, startMockV1Server } from "../../sdk/tests/mock-v1-server.js";
import {
  UnsoupedDocumentLoader,
  UnsoupedMapTool,
  UnsoupedScrapeTool,
  UnsoupedSearchTool,
} from "../src/index.js";

describe("@unsouped/langchain TypeScript adapter", () => {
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

  it("loads documents in scrape, crawl, and map modes aligned with OpenAPI v1", async () => {
    const client = new Unsouped({ apiKey: "usp_live_lc", baseUrl: server.baseUrl });

    const scrapeLoader = new UnsoupedDocumentLoader({
      url: "https://example.com",
      mode: "scrape",
      client,
    });
    const docs = await scrapeLoader.load();
    expect(docs).toHaveLength(1);
    expect(docs[0]?.pageContent).toContain("Example Page");
    expect(docs[0]?.metadata.tier).toBe("T1");

    const crawlLoader = new UnsoupedDocumentLoader({
      url: "https://example.com/docs",
      mode: "crawl",
      client,
      pollIntervalMs: 5,
    });
    const scrapeCountBeforeCrawl = server.requests.filter((r) => r.path === "/v1/scrape").length;
    const crawlDocs = await crawlLoader.load();
    expect(crawlDocs).toHaveLength(2);
    expect(crawlDocs[0]?.pageContent).toContain("Artifact Markdown");
    // Must NEVER re-scrape pages after crawl (0 double-billing!)
    expect(server.requests.filter((r) => r.path === "/v1/scrape")).toHaveLength(
      scrapeCountBeforeCrawl,
    );
    expect(server.requests.some((r) => r.path.endsWith("/results"))).toBe(true);

    // ZDR crawl loader fails upfront at 0 cr instead of returning bare URLs
    const zdrCrawlLoader = new UnsoupedDocumentLoader({
      url: "https://example.com/docs",
      mode: "crawl",
      zdr: true,
      client,
    });
    await expect(zdrCrawlLoader.load()).rejects.toMatchObject({
      code: "ZDR_ARTIFACTS_UNAVAILABLE",
    });

    // Incomplete crawl (paused_insufficient_credits) throws instead of returning partial success
    const pausedCrawlLoader = new UnsoupedDocumentLoader({
      url: "https://example.com/pause-me",
      mode: "crawl",
      client,
      pollIntervalMs: 5,
    });
    await expect(pausedCrawlLoader.load()).rejects.toMatchObject({
      code: "INSUFFICIENT_CREDITS",
    });

    const mapLoader = new UnsoupedDocumentLoader({
      url: "https://example.com",
      mode: "map",
      client,
    });
    const mapDocs = await mapLoader.load();
    expect(mapDocs).toHaveLength(3);
  });

  it("handles 424/422 blocks across all tools and unwraps LangChain ToolCall envelopes cleanly", async () => {
    const client = new Unsouped({ apiKey: "usp_test_lc", baseUrl: server.baseUrl });

    // 424 TARGET_BLOCKED
    const blockedLoader = new UnsoupedDocumentLoader({
      url: "https://test.unsouped.local/blocked",
      client,
      continueOnBlock: true,
    });
    expect(await blockedLoader.load()).toEqual([]);

    // 422 TDM_OPT_OUT_BLOCKED
    const tdmLoader = new UnsoupedDocumentLoader({
      url: "https://example.com/tdm-opt-out",
      complianceMode: "strict-eu",
      client,
      continueOnBlock: true,
    });
    expect(await tdmLoader.load()).toEqual([]);

    // 422 BUDGET_EXCEEDED
    const budgetLoader = new UnsoupedDocumentLoader({
      url: "https://example.com/t3",
      maxCredits: 1,
      client,
      continueOnBlock: true,
    });
    expect(await budgetLoader.load()).toEqual([]);

    const scrapeTool = new UnsoupedScrapeTool(client);
    const out = await scrapeTool.invoke({
      type: "tool_call",
      id: "call_1",
      name: "unsouped_scrape",
      args: { url: "https://test.unsouped.local/blocked" },
    });
    expect(out).toContain("TARGET_BLOCKED");
    expect(out).toContain("0 credits charged");

    const searchTool = new UnsoupedSearchTool(client);
    const results = JSON.parse(
      await searchTool.invoke({
        type: "tool_call",
        id: "call_2",
        name: "unsouped_search",
        args: { query: "unsouped" },
      }),
    ) as unknown[];
    expect(results).toHaveLength(1);

    // 422 PRIVACY_BOUNDARY_VIOLATION in search/map tools returns 0-credit message instead of throwing
    const blockedSearch = await searchTool.invoke({ query: "unsouped", zdr: true });
    expect(blockedSearch).toContain("PRIVACY_BOUNDARY_VIOLATION");
    expect(blockedSearch).toContain("0 credits charged");

    const mapTool = new UnsoupedMapTool(client);
    const urls = JSON.parse(
      await mapTool.invoke({
        type: "tool_call",
        id: "call_3",
        name: "unsouped_map",
        args: { url: "https://example.com" },
      }),
    ) as string[];
    expect(urls).toHaveLength(3);

    const blockedMap = await mapTool.invoke({
      url: "https://example.com",
      discovery: "hybrid",
      zdr: true,
    });
    expect(blockedMap).toContain("PRIVACY_BOUNDARY_VIOLATION");
    expect(blockedMap).toContain("0 credits charged");
  });
});
