import type {
  AsyncJobStatus,
  CacheStatus,
  ComplianceMode,
  DisputeStatus,
  EscalationTier,
  JobItemStatus,
  JsonEngine,
  OutputFormat,
  ParseMode,
  RejectCode,
  RetainLinksMode,
  RetentionMode,
  SerpTier,
  SovereigntyBoundary,
  WafFamily,
  WaitStrategy,
} from "./constants.js";

export type { AsyncJobStatus, DisputeStatus, JobItemStatus, ParseMode, SerpTier, WafFamily };

export interface UnsoupedTelemetry {
  readonly requestId?: string;
  readonly region?: string;
  readonly proxyCountry?: string;
  readonly retention?: RetentionMode;
  readonly boundary?: SovereigntyBoundary;
  readonly tier?: EscalationTier;
  readonly cache?: CacheStatus;
  readonly latencyMs?: number;
  readonly creditsCharged?: number;
  readonly creditsRemaining?: number;
  readonly rejectCode?: RejectCode | (string & {});
  readonly rateLimitLimit?: number;
  readonly rateLimitRemaining?: number;
  readonly rateLimitReset?: number;
  readonly retryAfterSeconds?: number;
}

export interface UpgradeCta {
  readonly message: string;
  readonly signupUrl: string;
  readonly freeCredits: number;
}

export interface SerpQueryWarning {
  readonly code: string;
  readonly categories: readonly string[];
  readonly message: string;
}

export interface MarkdownOptions {
  readonly retainLinks?: RetainLinksMode;
  readonly stripHidden?: boolean;
  readonly maxTokens?: number;
}

export interface ScreenshotOptions {
  readonly mode?: "viewport" | "fullPage";
  readonly format?: "png" | "jpeg";
  readonly quality?: number;
}

export interface JsonExtractionOptions {
  readonly schema: Record<string, unknown>;
  readonly prompt?: string;
  readonly engine?: JsonEngine;
  readonly maxInputTokens?: number;
}

export interface ReadinessOptions {
  readonly waitStrategy?: WaitStrategy;
}

export interface UnblockOptions {
  readonly retryAuthWall?: boolean;
  readonly forceFreshTier?: boolean;
  readonly allowIspSpillover?: boolean;
}

export type ReadOnlyAction =
  | { readonly type: "wait"; readonly milliseconds: number }
  | { readonly type: "click"; readonly selector: string }
  | {
      readonly type: "scroll";
      readonly direction?: "up" | "down";
      readonly amount?: number;
      readonly selector?: string;
    };

export interface TdmSignals {
  readonly robotsAllowed: boolean | null;
  readonly robotsAiOptOut: boolean;
  readonly crawlDelaySeconds: number | null;
  readonly tdmReservation: boolean;
  readonly tdmPolicyUrl: string | null;
  readonly contentUsageAi: "allow" | "disallow" | "unspecified";
  readonly contentUsageTdm: "allow" | "disallow" | "unspecified";
  readonly contentSignalAiTrain: "yes" | "no" | "unspecified";
  readonly contentSignalSearch: "yes" | "no" | "unspecified";
  readonly contentSignalAiInput?: "yes" | "no" | "unspecified";
  readonly http402PayPerCrawl: boolean;
}

export interface LlmExecutionMeta {
  readonly provider:
    | "openrouter-eu"
    | "vertex-ai-eu"
    | "aws-bedrock-eu"
    | "mistral-eu"
    | "sandbox"
    | (string & {});
  readonly model: string;
  readonly region: string;
  readonly endpointHost: string;
  readonly zdrEnforced: boolean;
  readonly disableCache: boolean;
  readonly maxInputTokens: number;
  readonly inputTokens: number;
  readonly outputTokens?: number;
  readonly preSlicedBytes: number;
  readonly truncated: boolean;
  readonly latencyMs: number;
}

export interface ScrapeData {
  readonly url: string;
  readonly finalUrl: string;
  readonly targetStatus: number;
  readonly title?: string;
  readonly markdown?: string;
  readonly html?: string;
  readonly rawHtml?: string;
  readonly links?: readonly string[];
  readonly screenshot?: string;
  readonly screenshotFormat?: "png" | "jpeg";
  readonly json?: Record<string, unknown>;
}

export interface ScrapeMetadata {
  readonly partial: boolean;
  readonly timedOutFormats: readonly string[];
  readonly sandbox: boolean;
  readonly tdmSignals?: TdmSignals;
  readonly llm?: LlmExecutionMeta;
}

export interface ScrapeBilling {
  readonly creditsCharged: number;
  readonly creditsRemaining?: number;
  readonly breakdown: {
    readonly scrape: number;
    readonly screenshot: number;
    readonly json: number;
  };
}

export interface ScrapeExecution {
  readonly tier: EscalationTier;
  readonly region: string;
  readonly proxyCountry: string;
  readonly retention: RetentionMode;
  readonly boundary: SovereigntyBoundary;
  readonly cache: CacheStatus;
  readonly complianceMode: ComplianceMode;
  readonly zdr: boolean;
  readonly strictEuOnly: boolean;
  readonly latencyMs: number;
  readonly tiersAttempted: readonly EscalationTier[];
}

export interface ScrapeRequest {
  readonly url: string;
  readonly formats?: readonly OutputFormat[];
  readonly maxCredits?: number;
  readonly cache?: boolean;
  readonly maxAgeSeconds?: number;
  readonly country?: string;
  readonly zdr?: boolean;
  readonly strictEuOnly?: boolean;
  readonly complianceMode?: ComplianceMode;
  readonly respectRobots?: boolean;
  readonly readiness?: ReadinessOptions;
  readonly markdown?: MarkdownOptions;
  readonly screenshot?: ScreenshotOptions;
  readonly json?: JsonExtractionOptions;
  readonly unblock?: UnblockOptions;
  readonly actions?: readonly ReadOnlyAction[];
}

export interface ScrapeResponse {
  readonly id: string;
  readonly status: "unlocked";
  readonly data: ScrapeData;
  readonly metadata: ScrapeMetadata;
  readonly billing: ScrapeBilling;
  readonly execution: ScrapeExecution;
  readonly telemetry: UnsoupedTelemetry;
}

export interface SimpleBilling {
  readonly creditsCharged: number;
  readonly creditsRemaining: number;
}

export interface ZeroCreditBilling {
  readonly creditsCharged: 0;
  readonly creditsRemaining: number;
}

export interface BatchRequest {
  readonly urls: readonly string[];
  readonly formats?: readonly OutputFormat[];
  readonly maxCreditsPerUrl?: number;
  readonly country?: string;
  readonly zdr?: boolean;
  readonly strictEuOnly?: boolean;
  readonly complianceMode?: ComplianceMode;
  readonly respectRobots?: boolean;
  readonly markdown?: MarkdownOptions;
  readonly screenshot?: ScreenshotOptions;
  readonly json?: JsonExtractionOptions;
  readonly unblock?: UnblockOptions;
  readonly webhookUrl?: string;
}

export interface BatchCreatedResponse {
  readonly id: string;
  readonly jobId: string;
  readonly status: AsyncJobStatus;
  readonly totalItems: number;
  readonly zdr: boolean;
  readonly retention: RetentionMode;
  readonly createdAt: string;
  readonly billing: ZeroCreditBilling;
  readonly telemetry: UnsoupedTelemetry;
}

export interface BatchJobItem {
  readonly id: string;
  readonly itemIndex: number;
  readonly url: string;
  readonly status: JobItemStatus;
  readonly tier: string | null;
  readonly statusCode: number | null;
  readonly rejectCode: string | null;
  readonly creditsCharged: number;
  readonly artifactKey?: string | null;
  readonly artifactExpiresAt?: string | null;
}

export interface BatchStatusResponse {
  readonly id: string;
  readonly jobId: string;
  readonly status: AsyncJobStatus;
  readonly zdr: boolean;
  readonly retention: RetentionMode;
  readonly totalItems: number;
  readonly completedItems: number;
  readonly failedItems: number;
  readonly creditsSpent: number;
  readonly pausedAt: string | null;
  readonly resumeDeadlineAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly zdrMetadataOnly: boolean;
  readonly note?: string;
  readonly items: readonly BatchJobItem[];
  readonly telemetry: UnsoupedTelemetry;
}

export interface AsyncJobCancelResponse {
  readonly id: string;
  readonly jobId: string;
  readonly status: AsyncJobStatus;
  readonly cancelled: boolean;
  readonly telemetry: UnsoupedTelemetry;
}

export interface AsyncJobSkippedArtifact {
  readonly id: string;
  readonly reason: "too_large" | "corrupt" | "missing" | (string & {});
}

export interface AsyncJobResultItem {
  readonly kind: "crawl" | "batch";
  readonly jobId: string;
  readonly pageId: string;
  readonly url: string;
  readonly finalUrl?: string;
  readonly depth?: number;
  readonly itemIndex?: number;
  readonly tier: string;
  readonly statusCode: number;
  readonly creditsCharged: number;
  readonly proxyCountry?: string;
  readonly markdown?: string;
  readonly html?: string;
  readonly rawHtml?: string;
  readonly links?: readonly string[];
  readonly screenshot?: string;
  readonly json?: Record<string, unknown>;
  readonly partial?: boolean;
  readonly timedOutFormats?: readonly string[];
  readonly tdmSignals?: TdmSignals;
  readonly fetchedAt: string;
  readonly [key: string]: unknown;
}

export interface AsyncJobResultsResponse {
  readonly id: string;
  readonly jobId: string;
  readonly kind: "crawl" | "batch";
  readonly totalAvailable: number;
  readonly returnedCount: number;
  readonly skippedCount: number;
  readonly skippedItems: readonly AsyncJobSkippedArtifact[];
  readonly hasMore: boolean;
  readonly nextOffset: number | null;
  readonly truncated: boolean;
  readonly truncatedReason: "byte_limit" | "deadline" | "page_limit" | (string & {}) | null;
  readonly results: readonly AsyncJobResultItem[];
  readonly telemetry: UnsoupedTelemetry;
}

export interface MapRequest {
  readonly url: string;
  readonly discovery?: "sitemap" | "hybrid";
  readonly limit?: number;
  readonly allowExternalSearch?: boolean;
  readonly zdr?: boolean;
  readonly strictEuOnly?: boolean;
}

export interface MapResponse {
  readonly id: string;
  readonly status: "completed";
  readonly data: {
    readonly url: string;
    readonly discovery: "sitemap" | "hybrid";
    readonly urls: readonly string[];
    readonly totalUrls: number;
  };
  readonly metadata: {
    readonly sandbox: boolean;
    readonly boundary: SovereigntyBoundary;
    readonly serpUsed: boolean;
    readonly warnings: readonly SerpQueryWarning[];
  };
  readonly billing: SimpleBilling;
  readonly telemetry: UnsoupedTelemetry;
}

export interface CrawlRequest {
  readonly url: string;
  readonly limit?: number;
  readonly maxDepth?: number;
  readonly maxHops?: number;
  readonly formats?: readonly OutputFormat[];
  readonly respectRobots?: boolean;
  readonly includePaths?: readonly string[];
  readonly excludePaths?: readonly string[];
  readonly includeSubdomains?: boolean;
  readonly maxCreditsPerPage?: number;
  readonly country?: string;
  readonly zdr?: boolean;
  readonly strictEuOnly?: boolean;
  readonly complianceMode?: ComplianceMode;
  readonly markdown?: MarkdownOptions;
  readonly screenshot?: ScreenshotOptions;
  readonly json?: JsonExtractionOptions;
  readonly unblock?: UnblockOptions;
  readonly webhookUrl?: string;
}

export interface CrawlCreatedResponse {
  readonly id: string;
  readonly jobId: string;
  readonly status: AsyncJobStatus;
  readonly seedUrl: string;
  readonly zdr: boolean;
  readonly retention: RetentionMode;
  readonly createdAt: string;
  readonly billing: ZeroCreditBilling;
  readonly telemetry: UnsoupedTelemetry;
}

export interface CrawlPageItem {
  readonly id: string;
  readonly url: string;
  readonly depth: number;
  readonly status: JobItemStatus;
  readonly tier: string | null;
  readonly statusCode: number | null;
  readonly rejectCode: string | null;
  readonly creditsCharged: number;
  readonly artifactKey?: string | null;
  readonly artifactExpiresAt?: string | null;
}

export interface CrawlStatusResponse {
  readonly id: string;
  readonly jobId: string;
  readonly status: AsyncJobStatus;
  readonly seedUrl: string;
  readonly zdr: boolean;
  readonly retention: RetentionMode;
  readonly pagesDiscovered: number;
  readonly pagesCompleted: number;
  readonly pagesFailed: number;
  readonly creditsSpent: number;
  readonly pausedAt: string | null;
  readonly resumeDeadlineAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly zdrMetadataOnly: boolean;
  readonly note?: string;
  readonly pages: readonly CrawlPageItem[];
  readonly telemetry: UnsoupedTelemetry;
}

export interface SearchRequest {
  readonly query: string;
  readonly limit?: number;
  readonly country?: string;
  readonly language?: string;
  readonly serpTier?: SerpTier;
  readonly allowExternalSearch?: boolean;
  readonly scrapeResults?: boolean;
  readonly resolveRedirectLinks?: boolean;
  readonly formats?: readonly OutputFormat[];
  readonly zdr?: boolean;
  readonly strictEuOnly?: boolean;
}

export interface SearchScrapedResult {
  readonly unlocked: boolean;
  readonly tier?: EscalationTier | (string & {});
  readonly markdown?: string;
  readonly html?: string;
  readonly rawHtml?: string;
  readonly links?: readonly string[];
  readonly rejectCode?: RejectCode | (string & {});
  readonly creditsCharged: number;
}

export interface SearchResultItem {
  readonly position: number;
  readonly title: string;
  readonly url: string;
  readonly domain?: string;
  readonly snippet: string;
  readonly scraped?: SearchScrapedResult;
}

export interface SearchResponse {
  readonly id: string;
  readonly status: "completed";
  readonly data: {
    readonly query: string;
    readonly results: readonly SearchResultItem[];
    readonly totalResults: number;
  };
  readonly metadata: {
    readonly sandbox: boolean;
    readonly boundary: SovereigntyBoundary | (string & {});
    readonly serpTier?: SerpTier | (string & {});
    readonly provider: "serper" | "dataforseo_eu" | "sandbox" | (string & {});
    readonly failoverTriggered: boolean;
    readonly warnings: readonly SerpQueryWarning[];
  };
  readonly billing: {
    readonly creditsCharged: number;
    readonly creditsRemaining: number;
    readonly breakdown: {
      readonly search: number;
      readonly scrapeResults: number;
    };
  };
  readonly telemetry: UnsoupedTelemetry;
}

export interface ParseUrlRequest {
  readonly url: string;
  readonly mode?: ParseMode;
  readonly maxCredits?: number;
  readonly country?: string;
  readonly complianceMode?: ComplianceMode;
  readonly respectRobots?: boolean;
  readonly zdr?: boolean;
  readonly strictEuOnly?: boolean;
}

export interface ParseFileRequest {
  readonly file: Blob | Uint8Array | ArrayBuffer;
  readonly filename: string;
  readonly contentType?: string;
  readonly mode?: ParseMode;
  readonly maxCredits?: number;
  readonly country?: string;
  readonly complianceMode?: ComplianceMode;
  readonly respectRobots?: boolean;
  readonly zdr?: boolean;
  readonly strictEuOnly?: boolean;
}

export type ParseRequest = ParseUrlRequest | ParseFileRequest;

export interface ParseResponse {
  readonly id: string;
  readonly status: "parsed";
  readonly data: {
    readonly kind: "pdf" | "pptx" | "docx" | "xlsx" | "other" | (string & {});
    readonly pageCount?: number;
    readonly sizeBytes: number;
    readonly markdown: string;
    readonly text?: string;
    readonly metadata?: Record<string, unknown>;
  };
  readonly metadata: {
    readonly sandbox: boolean;
    readonly zdr: boolean;
    readonly retention: RetentionMode;
    readonly responseSha256: string;
  };
  readonly billing: SimpleBilling;
  readonly telemetry: UnsoupedTelemetry;
}

export interface PlanPricingSpec {
  readonly tier: string;
  readonly displayName: string;
  readonly billingType: "free" | "prepaid_12m" | "subscription" | "custom";
  readonly priceEurCents: number | null;
  readonly annualDiscountPercent?: number;
  readonly includedCredits: number | null;
  readonly apiConcurrency: number | null;
  readonly dailyZeroCreditFailureCap: number | null;
  readonly maxCrawlPages?: number | null;
  readonly rolloverRatio?: number;
  readonly rolloverMaxMultiplier?: number;
  readonly includesZdr: boolean;
  readonly includesStrictEuCompliance: boolean;
  readonly founding30EligibleMonthly?: boolean;
  readonly [key: string]: unknown;
}

export interface PricesResponse {
  readonly currency: "EUR";
  readonly region: string;
  readonly payOnlyForUnlocked: true;
  readonly operations: Record<string, unknown>;
  readonly plans: readonly PlanPricingSpec[];
  readonly keyless: Record<string, unknown>;
  readonly freeTierLifetimeCaps: Record<string, unknown>;
  readonly foundingPromo: Record<string, unknown>;
  readonly telemetry: UnsoupedTelemetry;
}

export interface EstimateRequest {
  readonly url: string;
  readonly formats?: readonly OutputFormat[];
  readonly json?: {
    readonly maxInputTokens?: number;
  };
}

export interface EstimateResponse {
  readonly id: string;
  readonly domain: string;
  readonly pathBucket: string;
  readonly tierHint: "T1" | "T2" | "T3a" | "T3b" | "unknown";
  readonly wafFamily: WafFamily | "none" | "unknown";
  readonly confidenceBand: "low" | "medium" | "high";
  readonly chronicallyBlocked: boolean;
  readonly creditRange: {
    readonly min: number;
    readonly max: number;
    readonly addons: number;
    readonly totalMin: number;
    readonly totalMax: number;
  };
  readonly telemetry: UnsoupedTelemetry;
}

export interface DisputeRequest {
  readonly requestId: string;
  readonly reason: string;
}

export interface DisputeResponse {
  readonly id: string;
  readonly requestId: string;
  readonly status: DisputeStatus;
  readonly creditsRefunded: number;
  readonly bucketId: string | null;
  readonly refundedToOriginalBucket: boolean;
  readonly resolutionNote: string;
  readonly verdict?: string;
  readonly billing: ZeroCreditBilling;
  readonly telemetry: UnsoupedTelemetry;
}

export interface RequestOptions {
  /** Override automatic Idempotency-Key generation, or pass `false` to omit the header. */
  readonly idempotencyKey?: string | false;
  /** Per-request timeout in milliseconds. */
  readonly timeoutMs?: number;
  /** AbortSignal for cancellation. */
  readonly signal?: AbortSignal;
  /** Override retry attempts for this call. */
  readonly maxRetries?: number;
  /** Extra request headers. */
  readonly headers?: Record<string, string>;
}

export interface AsyncListOptions extends RequestOptions {
  /** Maximum number of pages/items to return (1-500, default 100). */
  readonly limit?: number;
  /** Pagination offset (default 0). */
  readonly offset?: number;
}

export interface AsyncAllResultsOptions extends AsyncListOptions {
  /** Optional callback invoked whenever a results page reports skipped artifacts (`too_large`, `corrupt`, `missing`). */
  readonly onSkipped?: (skipped: readonly AsyncJobSkippedArtifact[]) => void;
}

export interface WaitOptions<TStatus = CrawlStatusResponse | BatchStatusResponse>
  extends AsyncListOptions {
  /** Polling interval in milliseconds (default: 1500). */
  readonly pollIntervalMs?: number;
  /** Maximum total wait duration in milliseconds (default: 300000). */
  readonly waitTimeoutMs?: number;
  /** Optional callback invoked on every status poll. */
  readonly onPoll?: (status: TStatus) => void | Promise<void>;
}

export interface UnsoupedConfig {
  /** Unsouped API key (`usp_live_*` or `usp_test_*`) or OAuth 2.1 Bearer token. Defaults to `process.env.UNSOUPED_API_KEY`. */
  readonly apiKey?: string;
  /** API base URL. Defaults to `process.env.UNSOUPED_BASE_URL` or `https://api.unsouped.com`. */
  readonly baseUrl?: string;
  /** Default request timeout in milliseconds (default: 245000, covering the 240s sync scrape deadline). */
  readonly timeoutMs?: number;
  /** Retry attempts on retryable 429/5xx/network errors (default: 2). */
  readonly maxRetries?: number;
  /** Initial backoff delay in milliseconds (default: 400). */
  readonly retryBaseDelayMs?: number;
  /** Maximum backoff delay in milliseconds (default: 10000). */
  readonly retryMaxDelayMs?: number;
  /** Custom fetch implementation (useful for testing or custom proxies). */
  readonly fetch?: typeof globalThis.fetch;
  /** Additional default headers sent on every request. */
  readonly defaultHeaders?: Record<string, string>;
}
