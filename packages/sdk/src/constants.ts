export const DEFAULT_BASE_URL = "https://api.unsouped.com";
export const SDK_VERSION = "0.1.1";
export const MAX_PARSE_BYTES = 25 * 1024 * 1024;

export const UNSOUPED_HEADERS = {
  REQUEST_ID: "X-Unsouped-Request-Id",
  REGION: "X-Unsouped-Region",
  PROXY_COUNTRY: "X-Unsouped-Proxy-Country",
  RETENTION: "X-Unsouped-Retention",
  BOUNDARY: "X-Unsouped-Boundary",
  TIER: "X-Unsouped-Tier",
  CACHE: "X-Unsouped-Cache",
  LATENCY_MS: "X-Unsouped-Latency-Ms",
  CREDITS_CHARGED: "X-Unsouped-Credits-Charged",
  CREDITS_REMAINING: "X-Unsouped-Credits-Remaining",
  REJECT_CODE: "X-Unsouped-Reject-Code",
  IDEMPOTENCY_KEY: "Idempotency-Key",
} as const;

export type UnsoupedHeaderName = (typeof UNSOUPED_HEADERS)[keyof typeof UNSOUPED_HEADERS];

export const OUTPUT_FORMATS = [
  "markdown",
  "html",
  "rawHtml",
  "links",
  "screenshot",
  "json",
] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

export const WAIT_STRATEGIES = ["html", "visible", "dom-idle", "network-idle"] as const;
export type WaitStrategy = (typeof WAIT_STRATEGIES)[number];

export const RETAIN_LINKS_MODES = ["all", "citations", "text", "none"] as const;
export type RetainLinksMode = (typeof RETAIN_LINKS_MODES)[number];

export const JSON_ENGINES = ["auto_eu", "strict_zdr_eu", "sovereign_eu"] as const;
export type JsonEngine = (typeof JSON_ENGINES)[number];

export const RETENTION_MODES = ["tenant-cache-24h", "artifact-7d", "zero-retention"] as const;
export type RetentionMode = (typeof RETENTION_MODES)[number];

export const SOVEREIGNTY_BOUNDARIES = ["eu-strict", "external-serp-query"] as const;
export type SovereigntyBoundary = (typeof SOVEREIGNTY_BOUNDARIES)[number];

export const ESCALATION_TIERS = ["T0", "T1", "T2", "T3a", "T3b"] as const;
export type EscalationTier = (typeof ESCALATION_TIERS)[number];

export const CACHE_STATUSES = ["HIT", "MISS", "BYPASS"] as const;
export type CacheStatus = (typeof CACHE_STATUSES)[number];

export const COMPLIANCE_MODES = ["standard", "strict-eu"] as const;
export type ComplianceMode = (typeof COMPLIANCE_MODES)[number];

export const PARSE_MODES = ["fast", "enhanced", "auto"] as const;
export type ParseMode = (typeof PARSE_MODES)[number];

export const SERP_TIERS = ["standard", "eu_dpa"] as const;
export type SerpTier = (typeof SERP_TIERS)[number];

export const ASYNC_JOB_STATUSES = [
  "queued",
  "running",
  "paused_insufficient_credits",
  "completed",
  "partial",
  "cancelled",
  "failed",
] as const;
export type AsyncJobStatus = (typeof ASYNC_JOB_STATUSES)[number];

export const JOB_ITEM_STATUSES = [
  "queued",
  "running",
  "unlocked",
  "blocked",
  "failed",
  "skipped",
] as const;
export type JobItemStatus = (typeof JOB_ITEM_STATUSES)[number];

export const DISPUTE_STATUSES = [
  "pending_review",
  "auto_refunded",
  "manual_refunded",
  "rejected",
] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];

export const WAF_FAMILIES = [
  "cloudflare",
  "datadome",
  "aws_waf",
  "akamai",
  "imperva",
  "human_perimeterx",
  "anubis",
  "sucuri",
  "kasada",
  "f5_asm",
  "google_sorry",
  "custom",
] as const;
export type WafFamily = (typeof WAF_FAMILIES)[number];

export const REJECT_CODES = [
  "TARGET_BLOCKED",
  "LOGIN_WALL",
  "GEO_BLOCKED",
  "TARGET_NOT_FOUND",
  "TARGET_SERVER_ERROR",
  "TARGET_TIMEOUT",
  "BUDGET_EXCEEDED",
  "TDM_OPT_OUT_BLOCKED",
  "SCANNED_PDF_NO_OCR",
  "PRIVACY_BOUNDARY_VIOLATION",
  "PARSE_WORKER_UNREACHABLE",
  "PARSE_FETCH_FAILED",
  "PARSE_CORRUPT_DOCUMENT",
  "WORKER_UNREACHABLE",
  "WORKER_TIMEOUT",
  "SERP_UNCONFIGURED",
  "UNSUPPORTED_FORMAT_FOR_DOCUMENT",
] as const;
export type RejectCode = (typeof REJECT_CODES)[number];

export const API_ERROR_CODES = [
  ...REJECT_CODES,
  "GEO_UNAVAILABLE",
  "INVALID_URL_SCHEME",
  "IDEMPOTENCY_PAYLOAD_MISMATCH",
  "IDEMPOTENCY_IN_FLIGHT",
  "IDEMPOTENCY_ZDR_NO_REPLAY",
  "PAYLOAD_TOO_LARGE",
  "DISPUTE_ALREADY_EXISTS",
  "DISPUTE_WINDOW_EXPIRED",
  "RESUME_WINDOW_EXPIRED",
  "JOB_NOT_PAUSED",
  "NOT_FOUND",
  "INSUFFICIENT_CREDITS",
  "SPEND_LIMIT_EXCEEDED",
  "BILLING_FROZEN",
  "ORG_SUSPENDED",
  "RATE_LIMIT_EXCEEDED",
  "DAILY_FAILURE_CAP_EXCEEDED",
  "LLM_EXTRACTION_FAILED",
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "PLAN_TIER_REQUIRED",
  "SSRF_BLOCKED",
  "ZDR_ARTIFACTS_UNAVAILABLE",
  "ARTIFACT_STORAGE_UNAVAILABLE",
  "ARTIFACTS_EXPIRED_OR_EMPTY",
  "KEYLESS_TIER3_UPGRADE_REQUIRED",
  "KEYLESS_FEATURE_UPGRADE_REQUIRED",
  "FREE_TIER_T3B_DISABLED",
  "FREE_TIER_T3A_CAP_EXCEEDED",
  "FREE_TIER_JSON_CAP_EXCEEDED",
  "INVALID_CLIENT_IP",
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const SANDBOX_URLS = {
  OK: "https://test.unsouped.local/ok",
  BLOCKED: "https://test.unsouped.local/blocked",
  NOT_FOUND: "https://test.unsouped.local/404",
  LOGIN_WALL: "https://test.unsouped.local/login-wall",
  TIER_3: "https://test.unsouped.local/t3",
  SCANNED_PDF: "https://test.unsouped.local/scanned-pdf",
} as const;
