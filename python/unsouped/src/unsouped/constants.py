"""Canonical constants and Literal types for the Unsouped v1 API."""

from __future__ import annotations

from typing import Literal

SDK_VERSION = "0.1.1"
DEFAULT_BASE_URL = "https://api.unsouped.com"
MAX_PARSE_BYTES = 25 * 1024 * 1024

HEADER_REQUEST_ID = "X-Unsouped-Request-Id"
HEADER_REGION = "X-Unsouped-Region"
HEADER_PROXY_COUNTRY = "X-Unsouped-Proxy-Country"
HEADER_RETENTION = "X-Unsouped-Retention"
HEADER_BOUNDARY = "X-Unsouped-Boundary"
HEADER_TIER = "X-Unsouped-Tier"
HEADER_CACHE = "X-Unsouped-Cache"
HEADER_LATENCY_MS = "X-Unsouped-Latency-Ms"
HEADER_CREDITS_CHARGED = "X-Unsouped-Credits-Charged"
HEADER_CREDITS_REMAINING = "X-Unsouped-Credits-Remaining"
HEADER_REJECT_CODE = "X-Unsouped-Reject-Code"
HEADER_IDEMPOTENCY_KEY = "Idempotency-Key"

OutputFormat = Literal["markdown", "html", "rawHtml", "links", "screenshot", "json"]
WaitStrategy = Literal["html", "visible", "dom-idle", "network-idle"]
RetainLinksMode = Literal["all", "citations", "text", "none"]
JsonEngine = Literal["auto_eu", "strict_zdr_eu", "sovereign_eu"]
RetentionMode = Literal["tenant-cache-24h", "artifact-7d", "zero-retention"]
SovereigntyBoundary = Literal["eu-strict", "external-serp-query"]
EscalationTier = Literal["T0", "T1", "T2", "T3a", "T3b"]
CacheStatus = Literal["HIT", "MISS", "BYPASS"]
ComplianceMode = Literal["standard", "strict-eu"]
ParseMode = Literal["fast", "enhanced", "auto"]
SerpTier = Literal["standard", "eu_dpa"]
AsyncJobStatus = Literal[
    "queued",
    "running",
    "paused_insufficient_credits",
    "completed",
    "partial",
    "cancelled",
    "failed",
]
JobItemStatus = Literal["queued", "running", "unlocked", "blocked", "failed", "skipped"]
DisputeStatus = Literal["pending_review", "auto_refunded", "manual_refunded", "rejected"]
WafFamily = Literal[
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
]

RETENTION_MODES: tuple[str, ...] = ("tenant-cache-24h", "artifact-7d", "zero-retention")
SOVEREIGNTY_BOUNDARIES: tuple[str, ...] = ("eu-strict", "external-serp-query")
ESCALATION_TIERS: tuple[str, ...] = ("T0", "T1", "T2", "T3a", "T3b")
CACHE_STATUSES: tuple[str, ...] = ("HIT", "MISS", "BYPASS")

RejectCode = Literal[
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
]

REJECT_CODES: tuple[str, ...] = (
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
)

REJECT_CODE_SET: frozenset[str] = frozenset(REJECT_CODES)

SANDBOX_URLS = {
    "OK": "https://test.unsouped.local/ok",
    "BLOCKED": "https://test.unsouped.local/blocked",
    "NOT_FOUND": "https://test.unsouped.local/404",
    "LOGIN_WALL": "https://test.unsouped.local/login-wall",
    "TIER_3": "https://test.unsouped.local/t3",
    "SCANNED_PDF": "https://test.unsouped.local/scanned-pdf",
}

TERMINAL_OR_PAUSED_STATUSES: frozenset[str] = frozenset(
    {
        "completed",
        "partial",
        "failed",
        "cancelled",
        "paused_insufficient_credits",
    }
)
