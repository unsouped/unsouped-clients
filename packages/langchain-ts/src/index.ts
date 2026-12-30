import {
  type ComplianceMode,
  isBlockRejectCode,
  Unsouped,
  UnsoupedBlockedError,
  type UnsoupedConfig,
  UnsoupedError,
  UnsoupedValidationError,
} from "@unsouped/sdk";
import { z } from "zod";

export interface LangChainDocument {
  readonly pageContent: string;
  readonly metadata: Record<string, unknown>;
}

export interface LangChainToolCallInput {
  readonly type: "tool_call";
  readonly id?: string;
  readonly name?: string;
  readonly args: Record<string, unknown>;
}

export interface TextSplitterLike {
  splitDocuments(documents: LangChainDocument[]): Promise<LangChainDocument[]>;
}

export interface UnsoupedDocumentLoaderOptions {
  readonly url: string;
  readonly mode?: "scrape" | "crawl" | "map";
  readonly client?: Unsouped;
  readonly clientConfig?: UnsoupedConfig;
  readonly limit?: number;
  readonly maxDepth?: number;
  readonly maxCredits?: number;
  readonly country?: string;
  readonly zdr?: boolean;
  readonly strictEuOnly?: boolean;
  readonly complianceMode?: ComplianceMode;
  readonly respectRobots?: boolean;
  readonly includePaths?: readonly string[];
  readonly excludePaths?: readonly string[];
  readonly includeSubdomains?: boolean;
  readonly pollIntervalMs?: number;
  /** When true, return an empty array instead of throwing on 0-credit blocks (424 or 422 policy/budget rejects). */
  readonly continueOnBlock?: boolean;
}

function isZeroCreditBlockError(err: unknown): boolean {
  if (err instanceof UnsoupedBlockedError) {
    return true;
  }
  return err instanceof UnsoupedValidationError && isBlockRejectCode(String(err.code));
}

function isToolCallInput(input: unknown): input is LangChainToolCallInput {
  return (
    typeof input === "object" &&
    input !== null &&
    (input as Record<string, unknown>).type === "tool_call" &&
    typeof (input as Record<string, unknown>).args === "object" &&
    (input as Record<string, unknown>).args !== null
  );
}

function unwrapToolInput<T>(input: T | LangChainToolCallInput): unknown {
  return isToolCallInput(input) ? input.args : input;
}

/**
 * LangChain-compatible DocumentLoader backed by `@unsouped/sdk`.
 */
export class UnsoupedDocumentLoader {
  private readonly client: Unsouped;
  private readonly opts: UnsoupedDocumentLoaderOptions;

  constructor(options: UnsoupedDocumentLoaderOptions) {
    this.opts = options;
    this.client = options.client ?? new Unsouped(options.clientConfig);
  }

  async load(): Promise<LangChainDocument[]> {
    const mode = this.opts.mode ?? "scrape";

    if (mode === "map") {
      try {
        const res = await this.client.map({
          url: this.opts.url,
          limit: this.opts.limit,
          zdr: this.opts.zdr,
          strictEuOnly: this.opts.strictEuOnly,
        });
        return res.data.urls.map((url) => ({
          pageContent: url,
          metadata: {
            source: url,
            discovery: res.data.discovery,
            requestId: res.id ?? res.telemetry.requestId,
            boundary: res.metadata.boundary,
          },
        }));
      } catch (err) {
        if (this.opts.continueOnBlock && isZeroCreditBlockError(err)) {
          return [];
        }
        throw err;
      }
    }

    if (mode === "crawl") {
      if (this.opts.zdr) {
        throw new UnsoupedValidationError({
          message:
            'UnsoupedDocumentLoader(mode="crawl") cannot download stored page artifacts when zdr=true (ZDR delivers crawl results to webhooks only). Use mode="scrape" for RAM-only ZDR or configure a webhook on client.crawl().',
          status: 403,
          code: "ZDR_ARTIFACTS_UNAVAILABLE",
          retryable: false,
          telemetry: { creditsCharged: 0 },
        });
      }

      const job = await this.client.crawlAndWait(
        {
          url: this.opts.url,
          limit: this.opts.limit,
          maxDepth: this.opts.maxDepth,
          formats: ["markdown"],
          maxCreditsPerPage: this.opts.maxCredits,
          country: this.opts.country,
          zdr: false,
          strictEuOnly: this.opts.strictEuOnly,
          complianceMode: this.opts.complianceMode,
          respectRobots: this.opts.respectRobots,
          includePaths: this.opts.includePaths,
          excludePaths: this.opts.excludePaths,
          includeSubdomains: this.opts.includeSubdomains,
        },
        { pollIntervalMs: this.opts.pollIntervalMs },
      );

      if (job.status !== "completed") {
        throw new UnsoupedError({
          message: `Crawl job ${job.jobId} finished with status "${job.status}" (${job.pagesCompleted}/${job.pagesDiscovered} pages completed).`,
          status: job.status === "paused_insufficient_credits" ? 402 : 500,
          code:
            job.status === "paused_insufficient_credits"
              ? "INSUFFICIENT_CREDITS"
              : "CRAWL_INCOMPLETE",
          retryable: false,
          telemetry: job.telemetry,
        });
      }

      if (job.zdrMetadataOnly) {
        throw new UnsoupedValidationError({
          message: `Crawl job ${job.jobId} ran with Zero Data Retention enabled and stored no downloadable artifacts.`,
          status: 403,
          code: "ZDR_ARTIFACTS_UNAVAILABLE",
          retryable: false,
          telemetry: job.telemetry,
        });
      }

      // Fetch previously billed unlocked artifacts at 0 credits with automatic pagination past 100 pages.
      const items = await this.client.getAllCrawlResults(job.jobId);
      return items.map((item) => ({
        pageContent: item.markdown ?? item.html ?? "",
        metadata: {
          source: item.finalUrl ?? item.url,
          jobId: item.jobId,
          pageId: item.pageId,
          depth: item.depth,
          tier: item.tier,
          creditsCharged: item.creditsCharged,
          retention: job.retention,
          fetchedAt: item.fetchedAt,
        },
      }));
    }

    try {
      const res = await this.client.scrape({
        url: this.opts.url,
        formats: ["markdown"],
        maxCredits: this.opts.maxCredits,
        country: this.opts.country,
        zdr: this.opts.zdr,
        strictEuOnly: this.opts.strictEuOnly,
        complianceMode: this.opts.complianceMode,
        respectRobots: this.opts.respectRobots,
      });
      return [
        {
          pageContent: res.data.markdown ?? "",
          metadata: {
            source: res.data.finalUrl ?? this.opts.url,
            title: res.data.title,
            tier: res.execution.tier,
            region: res.execution.region,
            boundary: res.execution.boundary,
            retention: res.execution.retention,
            creditsCharged: res.billing.creditsCharged,
            requestId: res.id ?? res.telemetry.requestId,
          },
        },
      ];
    } catch (err) {
      if (this.opts.continueOnBlock && isZeroCreditBlockError(err)) {
        return [];
      }
      throw err;
    }
  }

  async loadAndSplit(splitter?: TextSplitterLike): Promise<LangChainDocument[]> {
    const docs = await this.load();
    if (!splitter) {
      return docs;
    }
    return splitter.splitDocuments(docs);
  }
}

const scrapeSchema = z.object({
  url: z.string().url(),
  maxCredits: z.number().int().positive().optional(),
  country: z.string().length(2).optional(),
  zdr: z.boolean().optional(),
  strictEuOnly: z.boolean().optional(),
  complianceMode: z.enum(["standard", "strict-eu"]).optional(),
});

async function executeScrapeTool(
  client: Unsouped,
  parsed: z.infer<typeof scrapeSchema>,
): Promise<string> {
  try {
    const res = await client.scrape({
      url: parsed.url,
      formats: ["markdown"],
      maxCredits: parsed.maxCredits,
      country: parsed.country,
      zdr: parsed.zdr,
      strictEuOnly: parsed.strictEuOnly,
      complianceMode: parsed.complianceMode,
    });
    return res.data.markdown ?? "";
  } catch (err) {
    if (err instanceof UnsoupedBlockedError || err instanceof UnsoupedValidationError) {
      return `Unsouped rejected ${parsed.url} (${err.code}, 0 credits charged): ${err.message}`;
    }
    throw err;
  }
}

export class UnsoupedScrapeTool {
  readonly lc_runnable = true;
  readonly lc_namespace = ["langchain_core", "tools"];
  readonly name = "unsouped_scrape";
  readonly description =
    "Scrape a web page to clean Markdown with EU-first Unsouped (0 credits charged on blocks).";
  readonly schema = scrapeSchema;
  private readonly client: Unsouped;

  constructor(clientOrConfig?: Unsouped | UnsoupedConfig) {
    this.client = clientOrConfig instanceof Unsouped ? clientOrConfig : new Unsouped(clientOrConfig);
  }

  async _call(parsed: z.infer<typeof scrapeSchema>): Promise<string> {
    return executeScrapeTool(this.client, parsed);
  }

  async invoke(input: z.input<typeof scrapeSchema> | LangChainToolCallInput): Promise<string> {
    const parsed = this.schema.parse(unwrapToolInput(input));
    return this._call(parsed);
  }

  call(input: z.input<typeof scrapeSchema> | LangChainToolCallInput): Promise<string> {
    return this.invoke(input);
  }
}

const searchSchema = z.object({
  query: z.string().min(1),
  limit: z.number().int().min(1).max(20).default(5),
  serpTier: z.enum(["standard", "eu_dpa"]).optional(),
  allowExternalSearch: z.boolean().optional(),
  zdr: z.boolean().optional(),
  strictEuOnly: z.boolean().optional(),
});

async function executeSearchTool(
  client: Unsouped,
  parsed: z.infer<typeof searchSchema>,
): Promise<string> {
  try {
    const res = await client.search(parsed);
    return JSON.stringify(res.data.results);
  } catch (err) {
    if (err instanceof UnsoupedBlockedError || err instanceof UnsoupedValidationError) {
      return `Unsouped rejected search "${parsed.query}" (${err.code}, 0 credits charged): ${err.message}`;
    }
    throw err;
  }
}

export class UnsoupedSearchTool {
  readonly lc_runnable = true;
  readonly lc_namespace = ["langchain_core", "tools"];
  readonly name = "unsouped_search";
  readonly description = "Search the public web via Unsouped and return titles, URLs, and snippets.";
  readonly schema = searchSchema;
  private readonly client: Unsouped;

  constructor(clientOrConfig?: Unsouped | UnsoupedConfig) {
    this.client = clientOrConfig instanceof Unsouped ? clientOrConfig : new Unsouped(clientOrConfig);
  }

  async _call(parsed: z.infer<typeof searchSchema>): Promise<string> {
    return executeSearchTool(this.client, parsed);
  }

  async invoke(input: z.input<typeof searchSchema> | LangChainToolCallInput): Promise<string> {
    const parsed = this.schema.parse(unwrapToolInput(input));
    return this._call(parsed);
  }

  call(input: z.input<typeof searchSchema> | LangChainToolCallInput): Promise<string> {
    return this.invoke(input);
  }
}

const mapSchema = z.object({
  url: z.string().url(),
  discovery: z.enum(["sitemap", "hybrid"]).optional(),
  limit: z.number().int().min(1).max(1000).default(50),
  allowExternalSearch: z.boolean().optional(),
  zdr: z.boolean().optional(),
  strictEuOnly: z.boolean().optional(),
});

async function executeMapTool(
  client: Unsouped,
  parsed: z.infer<typeof mapSchema>,
): Promise<string> {
  try {
    const res = await client.map(parsed);
    return JSON.stringify(res.data.urls);
  } catch (err) {
    if (err instanceof UnsoupedBlockedError || err instanceof UnsoupedValidationError) {
      return `Unsouped rejected map ${parsed.url} (${err.code}, 0 credits charged): ${err.message}`;
    }
    throw err;
  }
}

export class UnsoupedMapTool {
  readonly lc_runnable = true;
  readonly lc_namespace = ["langchain_core", "tools"];
  readonly name = "unsouped_map";
  readonly description = "Discover URLs on a target website using Unsouped sitemap discovery.";
  readonly schema = mapSchema;
  private readonly client: Unsouped;

  constructor(clientOrConfig?: Unsouped | UnsoupedConfig) {
    this.client = clientOrConfig instanceof Unsouped ? clientOrConfig : new Unsouped(clientOrConfig);
  }

  async _call(parsed: z.infer<typeof mapSchema>): Promise<string> {
    return executeMapTool(this.client, parsed);
  }

  async invoke(input: z.input<typeof mapSchema> | LangChainToolCallInput): Promise<string> {
    const parsed = this.schema.parse(unwrapToolInput(input));
    return this._call(parsed);
  }

  call(input: z.input<typeof mapSchema> | LangChainToolCallInput): Promise<string> {
    return this.invoke(input);
  }
}

type LangChainCoreToolFactory = <TSchema extends z.ZodTypeAny>(
  func: (input: z.infer<TSchema>) => Promise<string>,
  fields: {
    readonly name: string;
    readonly description: string;
    readonly schema: TSchema;
  },
) => unknown;

/**
 * Builds native `@langchain/core/tools` `DynamicStructuredTool` instances (via `tool()`) when
 * `@langchain/core` is installed, falling back to standalone `Unsouped*Tool` runnables otherwise.
 * Recommended for LangGraph `ToolNode` and `model.bindTools(...)`.
 */
export async function createUnsoupedLangChainTools(
  clientOrConfig?: Unsouped | UnsoupedConfig,
): Promise<readonly unknown[]> {
  const client = clientOrConfig instanceof Unsouped ? clientOrConfig : new Unsouped(clientOrConfig);
  try {
    const moduleName = "@langchain/core/tools";
    const mod = (await import(/* @vite-ignore */ moduleName)) as {
      tool?: LangChainCoreToolFactory;
    };
    if (typeof mod.tool === "function") {
      return [
        mod.tool((input) => executeScrapeTool(client, input), {
          name: "unsouped_scrape",
          description:
            "Scrape a web page to clean Markdown with EU-first Unsouped (0 credits charged on blocks).",
          schema: scrapeSchema,
        }),
        mod.tool((input) => executeSearchTool(client, input), {
          name: "unsouped_search",
          description:
            "Search the public web via Unsouped and return titles, URLs, and snippets.",
          schema: searchSchema,
        }),
        mod.tool((input) => executeMapTool(client, input), {
          name: "unsouped_map",
          description:
            "Discover URLs on a target website using Unsouped sitemap discovery.",
          schema: mapSchema,
        }),
      ];
    }
  } catch {
    // Optional peer dependency `@langchain/core` not installed; return standalone compatible runnables.
  }
  return [
    new UnsoupedScrapeTool(client),
    new UnsoupedSearchTool(client),
    new UnsoupedMapTool(client),
  ];
}
