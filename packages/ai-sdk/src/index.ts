import {
  type ComplianceMode,
  isBlockRejectCode,
  Unsouped,
  UnsoupedAuthError,
  UnsoupedBlockedError,
  type UnsoupedConfig,
  UnsoupedConflictError,
  UnsoupedError,
  UnsoupedPaymentRequiredError,
  UnsoupedRateLimitError,
  UnsoupedServerError,
  type UnsoupedTelemetry,
  UnsoupedValidationError,
} from "@unsouped/sdk";
import { z } from "zod";

export type UnsoupedClientInput = Unsouped | UnsoupedConfig | undefined;

export interface UnsoupedToolOptions {
  /** Maximum characters of Markdown content returned to the LLM (default: 24,000 for scrape/parse, 6,000 per result for search). */
  readonly maxOutputChars?: number;
  /** Default Zero Data Retention flag applied to all tool calls unless overridden. */
  readonly defaultZdr?: boolean;
  /** Default Strict-EU Zone A flag applied to all tool calls unless overridden. */
  readonly defaultStrictEuOnly?: boolean;
  /** Default EU AI Act TDM compliance mode. */
  readonly defaultComplianceMode?: ComplianceMode;
  /** Default ISO-3166 country code for EU/regional proxy routing. */
  readonly defaultCountry?: string;
}

/**
 * Vercel AI SDK compatible tool definition (exposes both `inputSchema` for AI SDK v5+
 * and `parameters` for AI SDK v4, with zero hard runtime dependency on `ai`).
 */
export interface UnsoupedAITool<TInput extends z.ZodTypeAny, TOutput> {
  readonly description: string;
  readonly inputSchema: TInput;
  readonly parameters: TInput;
  readonly execute: (
    args: z.infer<TInput>,
    context?: { readonly abortSignal?: AbortSignal },
  ) => Promise<TOutput>;
}

export type UnsoupedToolErrorType =
  | "blocked"
  | "auth"
  | "payment_required"
  | "conflict"
  | "rate_limited"
  | "server_error"
  | "validation"
  | "error";

export interface UnsoupedToolErrorResult {
  readonly ok: false;
  readonly blocked: boolean;
  readonly errorType: UnsoupedToolErrorType;
  readonly creditsCharged: number;
  readonly code: string;
  readonly status: number;
  readonly message: string;
  readonly suggestion: string;
  readonly retryAfter?: number;
  readonly telemetry: UnsoupedTelemetry;
}

/** @deprecated Use `UnsoupedToolErrorResult`. */
export type UnsoupedToolBlockedResult = UnsoupedToolErrorResult;

const DEFAULT_MAX_OUTPUT_CHARS = 24_000;
const DEFAULT_SEARCH_MAX_OUTPUT_CHARS = 6_000;

function resolveClient(clientOrConfig: UnsoupedClientInput): Unsouped {
  if (clientOrConfig instanceof Unsouped) {
    return clientOrConfig;
  }
  return new Unsouped(clientOrConfig);
}

/**
 * Truncates text strictly within `maxChars` (including the truncation notice suffix).
 */
export function truncateText(
  text: string | undefined,
  maxChars: number,
): {
  readonly text: string | undefined;
  readonly truncated: boolean;
} {
  if (text === undefined || text.length <= maxChars) {
    return { text, truncated: false };
  }
  const safeMax = Math.max(0, Math.trunc(maxChars));
  const suffix = `\n\n[Truncated at ${safeMax} chars]`;
  if (safeMax <= suffix.length) {
    return {
      text: text.slice(0, safeMax),
      truncated: true,
    };
  }
  const contentLimit = safeMax - suffix.length;
  return {
    text: `${text.slice(0, contentLimit)}${suffix}`,
    truncated: true,
  };
}

function suggestionForErrorCode(code: string, errorType: UnsoupedToolErrorType): string {
  switch (code) {
    case "TARGET_BLOCKED":
      return "Target anti-bot blocked this request (0 credits charged). Try another authoritative source or retry later.";
    case "LOGIN_WALL":
      return "Page requires authentication (0 credits charged). Look for a public documentation or summary page instead.";
    case "GEO_BLOCKED":
      return "Target restricted this country (0 credits charged). Retry with a different ISO-3166 country code (e.g. DE, FR, IT).";
    case "TARGET_NOT_FOUND":
      return "Target URL returned 404/410 (0 credits charged). Use mapTool or searchTool to locate the updated URL.";
    case "BUDGET_EXCEEDED":
      return "Target requires higher escalation tier than maxCredits allowed (0 credits charged). Increase maxCredits (e.g. to 4) if this URL is essential.";
    case "TDM_OPT_OUT_BLOCKED":
      return "Site declared an explicit AI/TDM opt-out under strict-eu compliance mode (0 credits charged). Respect the opt-out and choose another source.";
    case "PRIVACY_BOUNDARY_VIOLATION":
      return "External search is blocked under ZDR or strictEuOnly mode (0 credits charged). Explicitly pass allowExternalSearch: true only if external public SERP lookup is permitted.";
    case "SCANNED_PDF_NO_OCR":
      return "PDF appears to be a scanned image without an embedded text layer (0 credits charged).";
    default:
      break;
  }

  switch (errorType) {
    case "auth":
      return "Authentication failed. Check UNSOUPED_API_KEY or run `unsouped login`.";
    case "payment_required":
      return "Wallet balance is insufficient or API key Spend Limit was reached (0 credits charged). Recharge credits or adjust the key Spend Limit.";
    case "conflict":
      return "Conflicting request (e.g. duplicate Idempotency-Key in flight or ZDR no-replay). Retry with a new Idempotency-Key if intended.";
    case "rate_limited":
      return "Rate limit or daily 0-credit failure cap reached. Respect Retry-After before retrying.";
    case "server_error":
      return "Temporary Unsouped platform or upstream worker issue (0 credits charged). Retry shortly.";
    case "validation":
      return "Invalid request parameters (0 credits charged). Correct the input and try again.";
    default:
      return "No credits were charged for this rejected request.";
  }
}

function classifyError(err: UnsoupedError): {
  readonly blocked: boolean;
  readonly errorType: UnsoupedToolErrorType;
} {
  if (err instanceof UnsoupedBlockedError) {
    return { blocked: true, errorType: "blocked" };
  }
  if (err instanceof UnsoupedValidationError && isBlockRejectCode(String(err.code))) {
    return { blocked: true, errorType: "blocked" };
  }
  if (err instanceof UnsoupedAuthError) {
    return { blocked: false, errorType: "auth" };
  }
  if (err instanceof UnsoupedPaymentRequiredError) {
    return { blocked: false, errorType: "payment_required" };
  }
  if (err instanceof UnsoupedConflictError) {
    return { blocked: false, errorType: "conflict" };
  }
  if (err instanceof UnsoupedRateLimitError) {
    return { blocked: false, errorType: "rate_limited" };
  }
  if (err instanceof UnsoupedServerError) {
    return { blocked: false, errorType: "server_error" };
  }
  if (err instanceof UnsoupedValidationError) {
    return { blocked: false, errorType: "validation" };
  }
  return { blocked: false, errorType: "error" };
}

function formatHandledError(err: unknown): UnsoupedToolErrorResult {
  if (err instanceof UnsoupedError) {
    const { blocked, errorType } = classifyError(err);
    const code = String(err.code);
    return {
      ok: false,
      blocked,
      errorType,
      creditsCharged: err.creditsCharged,
      code,
      status: err.status,
      message: `${err.message} (${err.creditsCharged} credits charged)`,
      suggestion: suggestionForErrorCode(code, errorType),
      ...(err instanceof UnsoupedRateLimitError && err.retryAfter !== undefined
        ? { retryAfter: err.retryAfter }
        : {}),
      telemetry: err.telemetry,
    };
  }
  throw err;
}

export const scrapeToolInputSchema = z.object({
  url: z.string().url().describe("HTTP or HTTPS URL to scrape."),
  retainLinks: z
    .enum(["all", "citations", "text", "none"])
    .default("citations")
    .describe("Link retention style in Markdown output (citations is ideal for RAG)."),
  maxCredits: z
    .number()
    .int()
    .positive()
    .max(20)
    .optional()
    .describe("Maximum credits willing to spend (1 for T0-T2, 4 for Tier 3 unblocking)."),
  country: z
    .string()
    .length(2)
    .optional()
    .describe("Optional 2-letter ISO-3166 country code for proxy routing (e.g. DE, FR, NL)."),
  zdr: z.boolean().optional().describe("Enable Zero Data Retention (RAM-only, no cache)."),
  strictEuOnly: z.boolean().optional().describe("Enforce Zone A EU residency."),
  complianceMode: z
    .enum(["standard", "strict-eu"])
    .optional()
    .describe("Use strict-eu to honor EU AI Act Art. 53(1)(c) TDM/AI opt-outs at 0 cr."),
});

export type ScrapeToolResult =
  | {
      readonly ok: true;
      readonly url: string;
      readonly title?: string;
      readonly markdown: string;
      readonly truncated: boolean;
      readonly creditsCharged: number;
      readonly tier?: string;
      readonly requestId?: string;
      readonly telemetry: UnsoupedTelemetry;
    }
  | UnsoupedToolErrorResult;

export function scrapeTool(
  clientOrConfig?: UnsoupedClientInput,
  options: UnsoupedToolOptions = {},
): UnsoupedAITool<typeof scrapeToolInputSchema, ScrapeToolResult> {
  const client = resolveClient(clientOrConfig);
  const maxChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;

  return {
    description:
      "Fetch a web page via Unsouped (hosted in Europe; pay only for usable pages) and return clean LLM-ready Markdown.",
    inputSchema: scrapeToolInputSchema,
    parameters: scrapeToolInputSchema,
    async execute(args, ctx) {
      try {
        const res = await client.scrape(
          {
            url: args.url,
            formats: ["markdown"],
            maxCredits: args.maxCredits,
            country: args.country ?? options.defaultCountry,
            zdr: args.zdr ?? options.defaultZdr,
            strictEuOnly: args.strictEuOnly ?? options.defaultStrictEuOnly,
            complianceMode: args.complianceMode ?? options.defaultComplianceMode,
            markdown: { retainLinks: args.retainLinks },
          },
          { signal: ctx?.abortSignal },
        );
        const { text, truncated } = truncateText(res.data.markdown ?? "", maxChars);
        return {
          ok: true,
          url: res.data.finalUrl ?? args.url,
          title: res.data.title,
          markdown: text ?? "",
          truncated,
          creditsCharged: res.billing?.creditsCharged ?? res.telemetry.creditsCharged ?? 0,
          tier: res.execution?.tier ?? res.telemetry.tier,
          requestId: res.id ?? res.telemetry.requestId,
          telemetry: res.telemetry,
        };
      } catch (err) {
        return formatHandledError(err);
      }
    },
  };
}

export const searchToolInputSchema = z.object({
  query: z.string().min(1).max(500).describe("Web search query."),
  limit: z.number().int().min(1).max(20).default(5).describe("Number of search results (1-20)."),
  country: z.string().length(2).optional().describe("2-letter ISO-3166 country code."),
  language: z.string().min(2).max(10).optional().describe("Language code (e.g. en, de, fr, it)."),
  serpTier: z
    .enum(["standard", "eu_dpa"])
    .optional()
    .describe("Search tier: standard (2 cr/10) or eu_dpa (6 cr/10, paid plans, GDPR Art. 28 DPA)."),
  scrapeResults: z
    .boolean()
    .default(false)
    .describe("Also scrape each result into Markdown (adds scrape credits per unlocked page)."),
  allowExternalSearch: z
    .boolean()
    .optional()
    .describe("Explicitly opt in to Zone B external SERP query when ZDR or strictEuOnly is active."),
});

export type SearchToolResult =
  | {
      readonly ok: true;
      readonly query: string;
      readonly totalResults: number;
      readonly results: readonly {
        readonly position: number;
        readonly title: string;
        readonly url: string;
        readonly snippet?: string;
        readonly markdown?: string;
      }[];
      readonly creditsCharged: number;
      readonly boundary?: string;
      readonly telemetry: UnsoupedTelemetry;
    }
  | UnsoupedToolErrorResult;

export function searchTool(
  clientOrConfig?: UnsoupedClientInput,
  options: UnsoupedToolOptions = {},
): UnsoupedAITool<typeof searchToolInputSchema, SearchToolResult> {
  const client = resolveClient(clientOrConfig);
  const maxChars = options.maxOutputChars ?? DEFAULT_SEARCH_MAX_OUTPUT_CHARS;

  return {
    description:
      "Search the public web via Unsouped (2 credits per 10 results) and optionally scrape top results into Markdown.",
    inputSchema: searchToolInputSchema,
    parameters: searchToolInputSchema,
    async execute(args, ctx) {
      try {
        const res = await client.search(
          {
            query: args.query,
            limit: args.limit,
            country: args.country ?? options.defaultCountry,
            language: args.language,
            serpTier: args.serpTier,
            scrapeResults: args.scrapeResults,
            formats: args.scrapeResults ? ["markdown"] : undefined,
            allowExternalSearch: args.allowExternalSearch,
            zdr: options.defaultZdr,
            strictEuOnly: options.defaultStrictEuOnly,
          },
          { signal: ctx?.abortSignal },
        );
        return {
          ok: true,
          query: res.data.query,
          totalResults: res.data.totalResults,
          results: res.data.results.map((item) => ({
            position: item.position,
            title: item.title,
            url: item.url,
            snippet: item.snippet,
            ...(item.scraped?.markdown
              ? { markdown: truncateText(item.scraped.markdown, maxChars).text }
              : {}),
          })),
          creditsCharged: res.billing?.creditsCharged ?? res.telemetry.creditsCharged ?? 0,
          boundary: res.metadata?.boundary ?? res.telemetry.boundary,
          telemetry: res.telemetry,
        };
      } catch (err) {
        return formatHandledError(err);
      }
    },
  };
}

export const mapToolInputSchema = z.object({
  url: z.string().url().describe("Root website URL to map."),
  discovery: z
    .enum(["sitemap", "hybrid"])
    .default("sitemap")
    .describe("Discovery mode: sitemap (Zone A, 1 cr) or hybrid (Zone B opt-in, 3 cr: 1 base + 2 addon)."),
  limit: z.number().int().min(1).max(1_000).default(50).describe("Maximum URLs to return."),
  allowExternalSearch: z
    .boolean()
    .optional()
    .describe("Permit Zone B external search when discovery is hybrid under ZDR/strictEuOnly."),
});

export type MapToolResult =
  | {
      readonly ok: true;
      readonly urls: readonly string[];
      readonly totalUrls: number;
      readonly discovery: "sitemap" | "hybrid";
      readonly creditsCharged: number;
      readonly telemetry: UnsoupedTelemetry;
    }
  | UnsoupedToolErrorResult;

export function mapTool(
  clientOrConfig?: UnsoupedClientInput,
  options: UnsoupedToolOptions = {},
): UnsoupedAITool<typeof mapToolInputSchema, MapToolResult> {
  const client = resolveClient(clientOrConfig);

  return {
    description:
      "Discover URLs on a website using Unsouped (1 credit for Zone A sitemap discovery). Useful before scraping specific documentation or product pages.",
    inputSchema: mapToolInputSchema,
    parameters: mapToolInputSchema,
    async execute(args, ctx) {
      try {
        const res = await client.map(
          {
            url: args.url,
            discovery: args.discovery,
            limit: args.limit,
            allowExternalSearch: args.allowExternalSearch,
            zdr: options.defaultZdr,
            strictEuOnly: options.defaultStrictEuOnly,
          },
          { signal: ctx?.abortSignal },
        );
        return {
          ok: true,
          urls: res.data.urls,
          totalUrls: res.data.totalUrls,
          discovery: res.data.discovery,
          creditsCharged: res.billing?.creditsCharged ?? res.telemetry.creditsCharged ?? 0,
          telemetry: res.telemetry,
        };
      } catch (err) {
        return formatHandledError(err);
      }
    },
  };
}

export const parseToolInputSchema = z.object({
  url: z.string().url().describe("Direct HTTP(S) URL of a PDF, DOCX, PPTX, or XLSX file (<= 25 MiB)."),
  mode: z
    .enum(["fast", "enhanced", "auto"])
    .optional()
    .describe("Parsing mode: fast (default, 0 cr on scanned PDFs), enhanced (EU ZDR vision/layout), or auto."),
  maxCredits: z.number().int().positive().optional().describe("Optional maximum credit budget."),
});

export type ParseToolResult =
  | {
      readonly ok: true;
      readonly kind: "pdf" | "pptx" | "docx" | "xlsx" | "other" | (string & {});
      readonly markdown: string;
      readonly truncated: boolean;
      readonly pageCount?: number;
      readonly sizeBytes: number;
      readonly creditsCharged: number;
      readonly telemetry: UnsoupedTelemetry;
    }
  | UnsoupedToolErrorResult;

export function parseTool(
  clientOrConfig?: UnsoupedClientInput,
  options: UnsoupedToolOptions = {},
): UnsoupedAITool<typeof parseToolInputSchema, ParseToolResult> {
  const client = resolveClient(clientOrConfig);
  const maxChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;

  return {
    description:
      "Parse a PDF, DOCX, PPTX, or XLSX document URL (<= 25 MiB) into clean Markdown in EU Zone A. Scanned PDFs without embedded text return 0 credits in fast mode.",
    inputSchema: parseToolInputSchema,
    parameters: parseToolInputSchema,
    async execute(args, ctx) {
      try {
        const res = await client.parse(
          {
            url: args.url,
            mode: args.mode,
            maxCredits: args.maxCredits,
            zdr: options.defaultZdr,
            strictEuOnly: options.defaultStrictEuOnly,
          },
          { signal: ctx?.abortSignal },
        );
        const { text, truncated } = truncateText(res.data.markdown, maxChars);
        return {
          ok: true,
          kind: res.data.kind,
          markdown: text ?? "",
          truncated,
          pageCount: res.data.pageCount,
          sizeBytes: res.data.sizeBytes,
          creditsCharged: res.billing?.creditsCharged ?? res.telemetry.creditsCharged ?? 0,
          telemetry: res.telemetry,
        };
      } catch (err) {
        return formatHandledError(err);
      }
    },
  };
}

export const estimateToolInputSchema = z.object({
  url: z.string().url().describe("Target URL to check pre-flight cost and anti-bot tier."),
  formats: z
    .array(z.enum(["markdown", "html", "rawHtml", "links", "screenshot", "json"]))
    .default(["markdown"])
    .describe("Desired output formats."),
});

export type EstimateToolResult =
  | {
      readonly ok: true;
      readonly domain: string;
      readonly pathBucket: string;
      readonly tierHint: string;
      readonly wafFamily: string;
      readonly confidenceBand: "low" | "medium" | "high";
      readonly chronicallyBlocked: boolean;
      readonly creditRange: {
        readonly min: number;
        readonly max: number;
        readonly addons: number;
        readonly totalMin: number;
        readonly totalMax: number;
      };
      readonly creditsCharged: 0;
      readonly telemetry: UnsoupedTelemetry;
    }
  | UnsoupedToolErrorResult;

export function estimateTool(
  clientOrConfig?: UnsoupedClientInput,
): UnsoupedAITool<typeof estimateToolInputSchema, EstimateToolResult> {
  const client = resolveClient(clientOrConfig);

  return {
    description:
      "Pre-flight check (0 credits) returning expected escalation tier, observed WAF family, confidence band, and credit range before scraping a URL.",
    inputSchema: estimateToolInputSchema,
    parameters: estimateToolInputSchema,
    async execute(args, ctx) {
      try {
        const res = await client.estimate(
          { url: args.url, formats: args.formats },
          { signal: ctx?.abortSignal },
        );
        return {
          ok: true,
          domain: res.domain,
          pathBucket: res.pathBucket,
          tierHint: res.tierHint,
          wafFamily: res.wafFamily,
          confidenceBand: res.confidenceBand,
          chronicallyBlocked: res.chronicallyBlocked,
          creditRange: res.creditRange,
          creditsCharged: 0,
          telemetry: res.telemetry,
        };
      } catch (err) {
        return formatHandledError(err);
      }
    },
  };
}

/**
 * Creates a ready-to-use Vercel AI SDK tools bundle (`{ scrape, search, map, parse, estimate }`).
 */
export function createUnsoupedTools(
  clientOrConfig?: UnsoupedClientInput,
  options: UnsoupedToolOptions = {},
) {
  const client = resolveClient(clientOrConfig);
  return {
    scrape: scrapeTool(client, options),
    search: searchTool(client, options),
    map: mapTool(client, options),
    parse: parseTool(client, options),
    estimate: estimateTool(client),
  };
}
