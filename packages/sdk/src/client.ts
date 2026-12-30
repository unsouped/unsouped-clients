import { DEFAULT_BASE_URL, UNSOUPED_HEADERS, MAX_PARSE_BYTES, SDK_VERSION } from "./constants.js";
import {
  createErrorFromResponse,
  isRetryableError,
  UnsoupedError,
  UnsoupedTimeoutError,
  UnsoupedValidationError,
} from "./errors.js";
import { parseTelemetryHeaders } from "./telemetry.js";
import type {
  AsyncAllResultsOptions,
  AsyncJobCancelResponse,
  AsyncJobResultItem,
  AsyncJobResultsResponse,
  AsyncJobStatus,
  AsyncListOptions,
  BatchCreatedResponse,
  BatchRequest,
  BatchStatusResponse,
  CrawlCreatedResponse,
  CrawlRequest,
  CrawlStatusResponse,
  DisputeRequest,
  DisputeResponse,
  EstimateRequest,
  EstimateResponse,
  UnsoupedConfig,
  UnsoupedTelemetry,
  MapRequest,
  MapResponse,
  ParseFileRequest,
  ParseRequest,
  ParseResponse,
  PricesResponse,
  RequestOptions,
  ScrapeRequest,
  ScrapeResponse,
  SearchRequest,
  SearchResponse,
  WaitOptions,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 245_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 400;
const DEFAULT_RETRY_MAX_DELAY_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 1_500;
const DEFAULT_WAIT_TIMEOUT_MS = 300_000;

const TERMINAL_OR_PAUSED_JOB_STATUSES: ReadonlySet<AsyncJobStatus> = new Set([
  "completed",
  "partial",
  "failed",
  "cancelled",
  "paused_insufficient_credits",
]);

function readEnv(name: string): string | undefined {
  if (typeof process === "undefined" || !process.env) {
    return undefined;
  }
  const val = process.env[name];
  return val && val.trim() !== "" ? val.trim() : undefined;
}

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `usp_idem_${globalThis.crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2);
  return `usp_idem_${Date.now().toString(36)}_${rand}`;
}

function isParseFileRequest(input: ParseRequest): input is ParseFileRequest {
  return "file" in input;
}

function buildListQuery(options?: AsyncListOptions, extra?: Record<string, string>): string {
  const params = new URLSearchParams();
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      params.set(k, v);
    }
  }
  if (options?.limit !== undefined) {
    params.set("limit", String(options.limit));
  }
  if (options?.offset !== undefined) {
    params.set("offset", String(options.offset));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return;
  }
  if (signal?.aborted) {
    throw signal.reason ?? new Error("Operation aborted");
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Operation aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function computeBackoffMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  retryAfterSeconds?: number,
): number {
  if (retryAfterSeconds !== undefined && retryAfterSeconds >= 0) {
    return Math.min(retryAfterSeconds * 1000, maxDelayMs);
  }
  const exponential = baseDelayMs * 2 ** attempt;
  const jitter = Math.random() * Math.min(200, baseDelayMs);
  return Math.min(exponential + jitter, maxDelayMs);
}

interface InternalRequestParams {
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly body?: unknown;
  readonly formDataFactory?: () => FormData;
  readonly requireAuth?: boolean;
  readonly mutating?: boolean;
  readonly options?: RequestOptions;
}

/**
 * Official zero-dependency TypeScript/JavaScript client for Unsouped API v1.
 */
export class Unsouped {
  readonly apiKey: string | undefined;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryBaseDelayMs: number;
  readonly retryMaxDelayMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly defaultHeaders: Record<string, string>;

  constructor(config: UnsoupedConfig = {}) {
    this.apiKey = config.apiKey ?? readEnv("UNSOUPED_API_KEY");
    this.baseUrl = (config.baseUrl ?? readEnv("UNSOUPED_BASE_URL") ?? DEFAULT_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryBaseDelayMs = config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    this.retryMaxDelayMs = config.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS;
    this.fetchImpl =
      config.fetch ??
      (typeof globalThis.fetch === "function"
        ? globalThis.fetch.bind(globalThis)
        : globalThis.fetch);
    this.defaultHeaders = { ...(config.defaultHeaders ?? {}) };

    if (typeof this.fetchImpl !== "function") {
      throw new Error(
        "Global fetch is unavailable; pass a custom fetch implementation in UnsoupedConfig.",
      );
    }
  }

  /** True when configured with a deterministic `usp_test_` sandbox API key. */
  get isSandbox(): boolean {
    return typeof this.apiKey === "string" && this.apiKey.startsWith("usp_test_");
  }

  /** `POST /v1/scrape` — Synchronous single-URL unblocking and extraction (timeout 240s). */
  async scrape(input: ScrapeRequest, options?: RequestOptions): Promise<ScrapeResponse> {
    return this.request<ScrapeResponse>({
      method: "POST",
      path: "/v1/scrape",
      body: input,
      mutating: true,
      options,
    });
  }

  /** `POST /v1/batch` — Start an asynchronous batch scrape job (returns HTTP 202). */
  async batch(input: BatchRequest, options?: RequestOptions): Promise<BatchCreatedResponse> {
    return this.request<BatchCreatedResponse>({
      method: "POST",
      path: "/v1/batch",
      body: input,
      mutating: true,
      options,
    });
  }

  /** `GET /v1/batch/:id` — Poll batch job status and items (metadata-only under ZDR). */
  async getBatch(jobId: string, options?: AsyncListOptions): Promise<BatchStatusResponse> {
    return this.request<BatchStatusResponse>({
      method: "GET",
      path: `/v1/batch/${encodeURIComponent(jobId)}${buildListQuery(options)}`,
      mutating: false,
      options,
    });
  }

  /** `GET /v1/batch/:id/results?format=json` — Download stored unlocked batch item payloads (0 cr, 7-day standard retention). */
  async getBatchResults(
    jobId: string,
    options?: AsyncListOptions,
  ): Promise<AsyncJobResultsResponse> {
    return this.request<AsyncJobResultsResponse>({
      method: "GET",
      path: `/v1/batch/${encodeURIComponent(jobId)}/results${buildListQuery(options, { format: "json" })}`,
      mutating: false,
      options,
    });
  }

  /** Paginates `GET /v1/batch/:id/results?format=json` until all available unlocked item payloads are collected (0 cr). */
  async getAllBatchResults(
    jobId: string,
    options?: AsyncAllResultsOptions,
  ): Promise<AsyncJobResultItem[]> {
    return this.collectAllJobResults(
      (nextOffset) => this.getBatchResults(jobId, { ...options, offset: nextOffset }),
      options,
    );
  }

  /** `DELETE /v1/batch/:id` — Cancel an active or paused batch job. */
  async cancelBatch(jobId: string, options?: RequestOptions): Promise<AsyncJobCancelResponse> {
    return this.request<AsyncJobCancelResponse>({
      method: "DELETE",
      path: `/v1/batch/${encodeURIComponent(jobId)}`,
      mutating: true,
      options,
    });
  }

  /** `POST /v1/batch/:id/resume` — Resume a paused batch job within the 24h window (returns 202). */
  async resumeBatch(jobId: string, options?: RequestOptions): Promise<BatchCreatedResponse> {
    return this.request<BatchCreatedResponse>({
      method: "POST",
      path: `/v1/batch/${encodeURIComponent(jobId)}/resume`,
      body: {},
      mutating: true,
      options,
    });
  }

  /** Starts a batch job and polls until terminal or `paused_insufficient_credits`. */
  async batchAndWait(
    input: BatchRequest,
    options?: WaitOptions<BatchStatusResponse>,
  ): Promise<BatchStatusResponse> {
    const created = await this.batch(input, options);
    return this.waitForBatch(created.jobId, options);
  }

  /** Polls an existing batch job until terminal or `paused_insufficient_credits`. */
  async waitForBatch(
    jobId: string,
    options?: WaitOptions<BatchStatusResponse>,
  ): Promise<BatchStatusResponse> {
    const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const waitTimeoutMs = options?.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const deadline = Date.now() + waitTimeoutMs;

    for (;;) {
      const status = await this.getBatch(jobId, options);
      if (options?.onPoll) {
        await options.onPoll(status);
      }
      if (TERMINAL_OR_PAUSED_JOB_STATUSES.has(status.status)) {
        return status;
      }
      if (Date.now() >= deadline) {
        throw new UnsoupedTimeoutError(
          `Timed out after ${waitTimeoutMs}ms waiting for batch job ${jobId} (last status: ${status.status})`,
        );
      }
      await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())), options?.signal);
    }
  }

  /** `POST /v1/map` — Discover URLs on a target site (`sitemap` Zone A default or `hybrid`). */
  async map(input: MapRequest, options?: RequestOptions): Promise<MapResponse> {
    return this.request<MapResponse>({
      method: "POST",
      path: "/v1/map",
      body: input,
      mutating: true,
      options,
    });
  }

  /** `POST /v1/crawl` — Start an asynchronous recursive site crawl (returns HTTP 202). */
  async crawl(input: CrawlRequest, options?: RequestOptions): Promise<CrawlCreatedResponse> {
    return this.request<CrawlCreatedResponse>({
      method: "POST",
      path: "/v1/crawl",
      body: input,
      mutating: true,
      options,
    });
  }

  /** `GET /v1/crawl/:id` — Poll crawl job status and pages (metadata-only under ZDR). */
  async getCrawl(jobId: string, options?: AsyncListOptions): Promise<CrawlStatusResponse> {
    return this.request<CrawlStatusResponse>({
      method: "GET",
      path: `/v1/crawl/${encodeURIComponent(jobId)}${buildListQuery(options)}`,
      mutating: false,
      options,
    });
  }

  /** `GET /v1/crawl/:id/results?format=json` — Download stored unlocked crawl page payloads (0 cr, 7-day standard retention). */
  async getCrawlResults(
    jobId: string,
    options?: AsyncListOptions,
  ): Promise<AsyncJobResultsResponse> {
    return this.request<AsyncJobResultsResponse>({
      method: "GET",
      path: `/v1/crawl/${encodeURIComponent(jobId)}/results${buildListQuery(options, { format: "json" })}`,
      mutating: false,
      options,
    });
  }

  /** Paginates `GET /v1/crawl/:id/results?format=json` until all available unlocked page payloads are collected (0 cr). */
  async getAllCrawlResults(
    jobId: string,
    options?: AsyncAllResultsOptions,
  ): Promise<AsyncJobResultItem[]> {
    return this.collectAllJobResults(
      (nextOffset) => this.getCrawlResults(jobId, { ...options, offset: nextOffset }),
      options,
    );
  }

  /** `DELETE /v1/crawl/:id` — Cancel an active or paused crawl job. */
  async cancelCrawl(jobId: string, options?: RequestOptions): Promise<AsyncJobCancelResponse> {
    return this.request<AsyncJobCancelResponse>({
      method: "DELETE",
      path: `/v1/crawl/${encodeURIComponent(jobId)}`,
      mutating: true,
      options,
    });
  }

  /** `POST /v1/crawl/:id/resume` — Resume a paused crawl job within the 24h window (returns 202). */
  async resumeCrawl(jobId: string, options?: RequestOptions): Promise<CrawlCreatedResponse> {
    return this.request<CrawlCreatedResponse>({
      method: "POST",
      path: `/v1/crawl/${encodeURIComponent(jobId)}/resume`,
      body: {},
      mutating: true,
      options,
    });
  }

  /** Starts a crawl job and polls until terminal or `paused_insufficient_credits`. */
  async crawlAndWait(
    input: CrawlRequest,
    options?: WaitOptions<CrawlStatusResponse>,
  ): Promise<CrawlStatusResponse> {
    const created = await this.crawl(input, options);
    return this.waitForCrawl(created.jobId, options);
  }

  /** Polls an existing crawl job until terminal or `paused_insufficient_credits`. */
  async waitForCrawl(
    jobId: string,
    options?: WaitOptions<CrawlStatusResponse>,
  ): Promise<CrawlStatusResponse> {
    const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const waitTimeoutMs = options?.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const deadline = Date.now() + waitTimeoutMs;

    for (;;) {
      const status = await this.getCrawl(jobId, options);
      if (options?.onPoll) {
        await options.onPoll(status);
      }
      if (TERMINAL_OR_PAUSED_JOB_STATUSES.has(status.status)) {
        return status;
      }
      if (Date.now() >= deadline) {
        throw new UnsoupedTimeoutError(
          `Timed out after ${waitTimeoutMs}ms waiting for crawl job ${jobId} (last status: ${status.status})`,
        );
      }
      await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())), options?.signal);
    }
  }

  /** `POST /v1/search` — Public web search with optional `scrapeResults`. */
  async search(input: SearchRequest, options?: RequestOptions): Promise<SearchResponse> {
    return this.request<SearchResponse>({
      method: "POST",
      path: "/v1/search",
      body: input,
      mutating: true,
      options,
    });
  }

  /** `POST /v1/parse` — Extract Markdown/text from a PDF, DOCX, PPTX, or XLSX URL or file (<= 25 MiB). */
  async parse(input: ParseRequest, options?: RequestOptions): Promise<ParseResponse> {
    if (isParseFileRequest(input)) {
      const byteSize =
        input.file instanceof Blob ? input.file.size : input.file.byteLength;
      if (byteSize > MAX_PARSE_BYTES) {
        throw new UnsoupedValidationError({
          message: `Document size (${byteSize} bytes) exceeds the maximum 25 MiB (${MAX_PARSE_BYTES} bytes) parse cap.`,
          status: 422,
          code: "PAYLOAD_TOO_LARGE",
          retryable: false,
          telemetry: { creditsCharged: 0 },
        });
      }

      const formDataFactory = (): FormData => {
        const form = new FormData();
        const blobPart: BlobPart =
          input.file instanceof Blob
            ? input.file
            : input.file instanceof Uint8Array
              ? new Uint8Array(input.file)
              : input.file;
        const blob =
          input.file instanceof Blob
            ? input.file
            : new Blob([blobPart], {
                type: input.contentType ?? "application/octet-stream",
              });
        form.append("file", blob, input.filename);
        if (input.mode !== undefined) {
          form.append("mode", input.mode);
        }
        if (input.maxCredits !== undefined) {
          form.append("maxCredits", String(input.maxCredits));
        }
        if (input.country !== undefined) {
          form.append("country", input.country);
        }
        if (input.complianceMode !== undefined) {
          form.append("complianceMode", input.complianceMode);
        }
        if (input.respectRobots !== undefined) {
          form.append("respectRobots", String(input.respectRobots));
        }
        if (input.zdr !== undefined) {
          form.append("zdr", String(input.zdr));
        }
        if (input.strictEuOnly !== undefined) {
          form.append("strictEuOnly", String(input.strictEuOnly));
        }
        return form;
      };

      return this.request<ParseResponse>({
        method: "POST",
        path: "/v1/parse",
        formDataFactory,
        mutating: true,
        options,
      });
    }

    return this.request<ParseResponse>({
      method: "POST",
      path: "/v1/parse",
      body: input,
      mutating: true,
      options,
    });
  }

  /** `GET /v1/prices` — Public EUR pricing and credit grid (no auth required, 0 cr). */
  async prices(options?: RequestOptions): Promise<PricesResponse> {
    return this.request<PricesResponse>({
      method: "GET",
      path: "/v1/prices",
      requireAuth: false,
      mutating: false,
      options,
    });
  }

  /** `POST /v1/estimate` — Pre-flight tier, WAF family, and credit range estimate (0 cr). */
  async estimate(input: EstimateRequest, options?: RequestOptions): Promise<EstimateResponse> {
    return this.request<EstimateResponse>({
      method: "POST",
      path: "/v1/estimate",
      body: input,
      mutating: false,
      options,
    });
  }

  /** `POST /v1/disputes` — Report a suspected undetected soft-block on a `req_*` (24h window, 0 cr). */
  async dispute(input: DisputeRequest, options?: RequestOptions): Promise<DisputeResponse> {
    return this.request<DisputeResponse>({
      method: "POST",
      path: "/v1/disputes",
      body: input,
      mutating: true,
      options,
    });
  }

  private async collectAllJobResults(
    fetchPage: (offset: number) => Promise<AsyncJobResultsResponse>,
    options?: AsyncAllResultsOptions,
  ): Promise<AsyncJobResultItem[]> {
    const collected: AsyncJobResultItem[] = [];
    let offset = options?.offset ?? 0;
    let stalledAttempts = 0;
    const maxStalledRetries = 2;

    for (;;) {
      const page = await fetchPage(offset);
      if (page.skippedItems && page.skippedItems.length > 0 && options?.onSkipped) {
        options.onSkipped(page.skippedItems);
      }
      collected.push(...page.results);
      if (!page.hasMore) {
        break;
      }
      if (page.nextOffset === null || page.nextOffset <= offset) {
        if (stalledAttempts < maxStalledRetries) {
          stalledAttempts += 1;
          await sleep(
            Math.min(this.retryBaseDelayMs * stalledAttempts, this.retryMaxDelayMs),
            options?.signal,
          );
          continue;
        }
        throw new UnsoupedError({
          message: `Results pagination stalled at offset ${offset} with hasMore=true (${collected.length} items collected so far).`,
          status: 503,
          code: "RESULTS_PAGINATION_STALLED",
          retryable: true,
          telemetry: page.telemetry,
        });
      }
      stalledAttempts = 0;
      offset = page.nextOffset;
    }
    return collected;
  }

  private async request<T extends { readonly telemetry: UnsoupedTelemetry }>(
    params: InternalRequestParams,
  ): Promise<T> {
    const url = `${this.baseUrl}${params.path}`;
    const maxRetries = params.options?.maxRetries ?? this.maxRetries;
    const timeoutMs = params.options?.timeoutMs ?? this.timeoutMs;

    // Generate or capture a single Idempotency-Key BEFORE entering the retry loop so
    // every retry attempt carries the exact same key.
    let idempotencyKey: string | undefined;
    if (params.options?.idempotencyKey === false) {
      idempotencyKey = undefined;
    } else if (typeof params.options?.idempotencyKey === "string") {
      idempotencyKey = params.options.idempotencyKey;
    } else if (params.mutating) {
      idempotencyKey = generateIdempotencyKey();
    }

    const serializedBody =
      params.body !== undefined && !params.formDataFactory ? JSON.stringify(params.body) : undefined;

    for (let attempt = 0; ; attempt++) {
      const headers = new Headers(this.defaultHeaders);
      headers.set("Accept", "application/json");
      headers.set("User-Agent", `unsouped-sdk-js/${SDK_VERSION}`);

      if (this.apiKey && params.requireAuth !== false) {
        headers.set("Authorization", `Bearer ${this.apiKey}`);
      }
      if (idempotencyKey) {
        headers.set(UNSOUPED_HEADERS.IDEMPOTENCY_KEY, idempotencyKey);
      }
      if (serializedBody !== undefined) {
        headers.set("Content-Type", "application/json");
      }
      if (params.options?.headers) {
        for (const [k, v] of Object.entries(params.options.headers)) {
          headers.set(k, v);
        }
      }

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      const callerSignal = params.options?.signal;
      const onCallerAbort = () => controller.abort(callerSignal?.reason);
      if (callerSignal) {
        if (callerSignal.aborted) {
          clearTimeout(timer);
          throw callerSignal.reason ?? new Error("Request aborted");
        }
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }

      try {
        const response = await this.fetchImpl(url, {
          method: params.method,
          headers,
          body: params.formDataFactory ? params.formDataFactory() : serializedBody,
          signal: controller.signal,
        });

        const telemetry = parseTelemetryHeaders(response.headers);
        const rawText = await response.text();
        let parsedBody: unknown = {};
        if (rawText.trim() !== "") {
          try {
            parsedBody = JSON.parse(rawText);
          } catch {
            parsedBody = { message: rawText };
          }
        }

        if (response.ok) {
          if (parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)) {
            return {
              ...(parsedBody as Record<string, unknown>),
              telemetry,
            } as T;
          }
          return { data: parsedBody, telemetry } as unknown as T;
        }

        const error = createErrorFromResponse(response.status, parsedBody, telemetry);
        const shouldRetry =
          attempt < maxRetries && isRetryableError(response.status, error);

        if (!shouldRetry) {
          throw error;
        }

        const retryAfter = error.retryAfter ?? telemetry.retryAfterSeconds;
        const delayMs = computeBackoffMs(
          attempt,
          this.retryBaseDelayMs,
          this.retryMaxDelayMs,
          retryAfter,
        );
        await sleep(delayMs, callerSignal);
      } catch (err) {
        if (err instanceof UnsoupedError) {
          throw err;
        }
        if (callerSignal?.aborted) {
          throw callerSignal.reason ?? err;
        }
        if (timedOut) {
          const timeoutErr = new UnsoupedTimeoutError(
            `Unsouped request to ${params.method} ${params.path} timed out after ${timeoutMs}ms`,
            err,
          );
          if (attempt < maxRetries) {
            const delayMs = computeBackoffMs(attempt, this.retryBaseDelayMs, this.retryMaxDelayMs);
            await sleep(delayMs, callerSignal);
            continue;
          }
          throw timeoutErr;
        }
        if (attempt < maxRetries) {
          const delayMs = computeBackoffMs(attempt, this.retryBaseDelayMs, this.retryMaxDelayMs);
          await sleep(delayMs, callerSignal);
          continue;
        }
        throw new UnsoupedError({
          message: err instanceof Error ? err.message : "Network request failed",
          status: 0,
          code: "NETWORK_ERROR",
          retryable: true,
          telemetry: {},
          cause: err,
        });
      } finally {
        clearTimeout(timer);
        callerSignal?.removeEventListener("abort", onCallerAbort);
      }
    }
  }
}

export function createUnsouped(config?: UnsoupedConfig): Unsouped {
  return new Unsouped(config);
}
