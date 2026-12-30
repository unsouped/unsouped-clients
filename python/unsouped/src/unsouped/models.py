"""Pydantic v2 request and response models aligned 100% with the frozen Unsouped OpenAPI 3.1 contract."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from .constants import (
    ComplianceMode,
    JsonEngine,
    OutputFormat,
    ParseMode,
    RetainLinksMode,
    SerpTier,
    WaitStrategy,
)
from .telemetry import UnsoupedTelemetry


def _to_camel(value: str) -> str:
    parts = value.split("_")
    return parts[0] + "".join(word.capitalize() for word in parts[1:])


class _CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=_to_camel,
        populate_by_name=True,
        extra="forbid",
    )


class _ResponseModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=_to_camel,
        populate_by_name=True,
        extra="allow",
    )


class MarkdownOptions(_CamelModel):
    retain_links: RetainLinksMode | None = None
    strip_hidden: bool | None = None
    max_tokens: int | None = None


class ScreenshotOptions(_CamelModel):
    mode: Literal["viewport", "fullPage"] | None = None
    format: Literal["png", "jpeg"] | None = None
    quality: int | None = None


class JsonExtractionOptions(_CamelModel):
    schema_: dict[str, Any] = Field(alias="schema")
    prompt: str | None = None
    engine: JsonEngine | None = None
    max_input_tokens: int | None = None


class ReadinessOptions(_CamelModel):
    wait_strategy: WaitStrategy | None = None


class UnblockOptions(_CamelModel):
    retry_auth_wall: bool | None = None
    force_fresh_tier: bool | None = None
    allow_isp_spillover: bool | None = None


class WaitAction(_CamelModel):
    type: Literal["wait"] = "wait"
    milliseconds: int


class ClickAction(_CamelModel):
    type: Literal["click"] = "click"
    selector: str


class ScrollAction(_CamelModel):
    type: Literal["scroll"] = "scroll"
    direction: Literal["up", "down"] = "down"
    amount: int | None = None
    selector: str | None = None


ReadOnlyAction = WaitAction | ClickAction | ScrollAction


class SerpQueryWarning(_ResponseModel):
    code: str
    categories: list[str] = Field(default_factory=list)
    message: str


class SimpleBilling(_ResponseModel):
    credits_charged: int = 0
    credits_remaining: int = 0


class ZeroCreditBilling(_ResponseModel):
    credits_charged: Literal[0] = 0
    credits_remaining: int = 0


class TdmSignals(_ResponseModel):
    robots_allowed: bool | None = None
    robots_ai_opt_out: bool = False
    crawl_delay_seconds: float | None = None
    tdm_reservation: bool = False
    tdm_policy_url: str | None = None
    content_usage_ai: str = "unspecified"
    content_usage_tdm: str = "unspecified"
    content_signal_ai_train: str = "unspecified"
    content_signal_search: str = "unspecified"
    content_signal_ai_input: str | None = None
    http402_pay_per_crawl: bool = False


class LlmExecutionMeta(_ResponseModel):
    provider: str
    model: str
    region: str
    endpoint_host: str
    zdr_enforced: bool
    disable_cache: bool = True
    max_input_tokens: int = 0
    input_tokens: int = 0
    output_tokens: int | None = None
    pre_sliced_bytes: int = 0
    truncated: bool = False
    latency_ms: int = 0


class ScrapeData(_ResponseModel):
    url: str
    final_url: str
    target_status: int = 200
    title: str | None = None
    markdown: str | None = None
    html: str | None = None
    raw_html: str | None = None
    links: list[str] | None = None
    screenshot: str | None = None
    screenshot_format: str | None = None
    json_data: dict[str, Any] | None = Field(default=None, alias="json")


class ScrapeMetadata(_ResponseModel):
    partial: bool = False
    timed_out_formats: list[str] = Field(default_factory=list)
    sandbox: bool = False
    tdm_signals: TdmSignals | None = None
    llm: LlmExecutionMeta | None = None


class ScrapeBillingBreakdown(_ResponseModel):
    scrape: int = 0
    screenshot: int = 0
    json_cost: int = Field(default=0, alias="json")


class ScrapeBilling(_ResponseModel):
    credits_charged: int = 0
    credits_remaining: int | None = None
    breakdown: ScrapeBillingBreakdown = Field(default_factory=ScrapeBillingBreakdown)


class ScrapeExecution(_ResponseModel):
    tier: str = "T1"
    region: str = "eu-de-fsn1"
    proxy_country: str = "none"
    retention: str = "tenant-cache-24h"
    boundary: str = "eu-strict"
    cache: str = "MISS"
    compliance_mode: str = "standard"
    zdr: bool = False
    strict_eu_only: bool = False
    latency_ms: int = 0
    tiers_attempted: list[str] = Field(default_factory=list)


class ScrapeRequest(_CamelModel):
    url: str
    formats: list[OutputFormat] | None = None
    max_credits: int | None = None
    cache: bool | None = None
    max_age_seconds: int | None = None
    country: str | None = None
    zdr: bool | None = None
    strict_eu_only: bool | None = None
    compliance_mode: ComplianceMode | None = None
    respect_robots: bool | None = None
    readiness: ReadinessOptions | None = None
    markdown: MarkdownOptions | None = None
    screenshot: ScreenshotOptions | None = None
    json_options: JsonExtractionOptions | None = Field(default=None, alias="json")
    unblock: UnblockOptions | None = None
    actions: list[ReadOnlyAction] | None = None


class ScrapeResponse(_ResponseModel):
    id: str = ""
    status: str = "unlocked"
    data: ScrapeData
    metadata: ScrapeMetadata = Field(default_factory=ScrapeMetadata)
    billing: ScrapeBilling = Field(default_factory=ScrapeBilling)
    execution: ScrapeExecution = Field(default_factory=ScrapeExecution)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class BatchRequest(_CamelModel):
    urls: list[str]
    formats: list[OutputFormat] | None = None
    max_credits_per_url: int | None = None
    country: str | None = None
    zdr: bool | None = None
    strict_eu_only: bool | None = None
    compliance_mode: ComplianceMode | None = None
    respect_robots: bool | None = None
    markdown: MarkdownOptions | None = None
    screenshot: ScreenshotOptions | None = None
    json_options: JsonExtractionOptions | None = Field(default=None, alias="json")
    unblock: UnblockOptions | None = None
    webhook_url: str | None = None


class BatchCreatedResponse(_ResponseModel):
    id: str = ""
    job_id: str
    status: str
    total_items: int
    zdr: bool = False
    retention: str = "artifact-7d"
    created_at: str = ""
    billing: ZeroCreditBilling = Field(default_factory=ZeroCreditBilling)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class BatchJobItem(_ResponseModel):
    id: str
    item_index: int
    url: str
    status: str
    tier: str | None = None
    status_code: int | None = None
    reject_code: str | None = None
    credits_charged: int = 0
    artifact_key: str | None = None
    artifact_expires_at: str | None = None


class BatchStatusResponse(_ResponseModel):
    id: str = ""
    job_id: str
    status: str
    zdr: bool = False
    retention: str = "artifact-7d"
    total_items: int = 0
    completed_items: int = 0
    failed_items: int = 0
    credits_spent: int = 0
    paused_at: str | None = None
    resume_deadline_at: str | None = None
    created_at: str = ""
    updated_at: str = ""
    completed_at: str | None = None
    zdr_metadata_only: bool = False
    note: str | None = None
    items: list[BatchJobItem] = Field(default_factory=list)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class AsyncJobCancelResponse(_ResponseModel):
    id: str = ""
    job_id: str
    status: str
    cancelled: bool
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class AsyncJobSkippedArtifact(_ResponseModel):
    id: str
    reason: str


class AsyncJobResultItem(_ResponseModel):
    kind: str = "crawl"
    job_id: str = ""
    page_id: str = ""
    url: str = ""
    final_url: str | None = None
    depth: int | None = None
    item_index: int | None = None
    tier: str = "T1"
    status_code: int = 200
    credits_charged: int = 0
    proxy_country: str | None = None
    markdown: str | None = None
    html: str | None = None
    raw_html: str | None = None
    links: list[str] | None = None
    screenshot: str | None = None
    json_data: dict[str, Any] | None = Field(default=None, alias="json")
    partial: bool | None = None
    timed_out_formats: list[str] | None = None
    tdm_signals: TdmSignals | None = None
    fetched_at: str = ""


class AsyncJobResultsResponse(_ResponseModel):
    id: str = ""
    job_id: str
    kind: str = "crawl"
    total_available: int = 0
    returned_count: int = 0
    skipped_count: int = 0
    skipped_items: list[AsyncJobSkippedArtifact] = Field(default_factory=list)
    has_more: bool = False
    next_offset: int | None = None
    truncated: bool = False
    truncated_reason: str | None = None
    results: list[AsyncJobResultItem] = Field(default_factory=list)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class MapRequest(_CamelModel):
    url: str
    discovery: Literal["sitemap", "hybrid"] | None = None
    limit: int | None = None
    allow_external_search: bool | None = None
    zdr: bool | None = None
    strict_eu_only: bool | None = None


class MapData(_ResponseModel):
    url: str
    discovery: str = "sitemap"
    urls: list[str] = Field(default_factory=list)
    total_urls: int = 0


class MapMetadata(_ResponseModel):
    sandbox: bool = False
    boundary: str = "eu-strict"
    serp_used: bool = False
    warnings: list[SerpQueryWarning] = Field(default_factory=list)


class MapResponse(_ResponseModel):
    id: str = ""
    status: str = "completed"
    data: MapData
    metadata: MapMetadata = Field(default_factory=MapMetadata)
    billing: SimpleBilling = Field(default_factory=SimpleBilling)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class CrawlRequest(_CamelModel):
    url: str
    limit: int | None = None
    max_depth: int | None = None
    max_hops: int | None = None
    formats: list[OutputFormat] | None = None
    respect_robots: bool | None = None
    include_paths: list[str] | None = None
    exclude_paths: list[str] | None = None
    include_subdomains: bool | None = None
    max_credits_per_page: int | None = None
    country: str | None = None
    zdr: bool | None = None
    strict_eu_only: bool | None = None
    compliance_mode: ComplianceMode | None = None
    markdown: MarkdownOptions | None = None
    screenshot: ScreenshotOptions | None = None
    json_options: JsonExtractionOptions | None = Field(default=None, alias="json")
    unblock: UnblockOptions | None = None
    webhook_url: str | None = None


class CrawlCreatedResponse(_ResponseModel):
    id: str = ""
    job_id: str
    status: str
    seed_url: str
    zdr: bool = False
    retention: str = "artifact-7d"
    created_at: str = ""
    billing: ZeroCreditBilling = Field(default_factory=ZeroCreditBilling)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class CrawlPageItem(_ResponseModel):
    id: str
    url: str
    depth: int = 0
    status: str
    tier: str | None = None
    status_code: int | None = None
    reject_code: str | None = None
    credits_charged: int = 0
    artifact_key: str | None = None
    artifact_expires_at: str | None = None


class CrawlStatusResponse(_ResponseModel):
    id: str = ""
    job_id: str
    status: str
    seed_url: str
    zdr: bool = False
    retention: str = "artifact-7d"
    pages_discovered: int = 0
    pages_completed: int = 0
    pages_failed: int = 0
    credits_spent: int = 0
    paused_at: str | None = None
    resume_deadline_at: str | None = None
    created_at: str = ""
    updated_at: str = ""
    completed_at: str | None = None
    zdr_metadata_only: bool = False
    note: str | None = None
    pages: list[CrawlPageItem] = Field(default_factory=list)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class SearchRequest(_CamelModel):
    query: str
    limit: int | None = None
    country: str | None = None
    language: str | None = None
    serp_tier: SerpTier | None = None
    allow_external_search: bool | None = None
    scrape_results: bool | None = None
    resolve_redirect_links: bool | None = None
    formats: list[OutputFormat] | None = None
    zdr: bool | None = None
    strict_eu_only: bool | None = None


class SearchScrapedResult(_ResponseModel):
    unlocked: bool
    tier: str | None = None
    markdown: str | None = None
    html: str | None = None
    raw_html: str | None = None
    links: list[str] | None = None
    reject_code: str | None = None
    credits_charged: int = 0


class SearchResultItem(_ResponseModel):
    position: int
    title: str
    url: str
    domain: str | None = None
    snippet: str = ""
    scraped: SearchScrapedResult | None = None


class SearchData(_ResponseModel):
    query: str
    results: list[SearchResultItem] = Field(default_factory=list)
    total_results: int = 0


class SearchMetadata(_ResponseModel):
    sandbox: bool = False
    boundary: str = "external-serp-query"
    serp_tier: str = "standard"
    provider: str = "serper"
    failover_triggered: bool = False
    warnings: list[SerpQueryWarning] = Field(default_factory=list)


class SearchBillingBreakdown(_ResponseModel):
    search: int = 0
    scrape_results: int = 0


class SearchBilling(_ResponseModel):
    credits_charged: int = 0
    credits_remaining: int = 0
    breakdown: SearchBillingBreakdown = Field(default_factory=SearchBillingBreakdown)


class SearchResponse(_ResponseModel):
    id: str = ""
    status: str = "completed"
    data: SearchData
    metadata: SearchMetadata = Field(default_factory=SearchMetadata)
    billing: SearchBilling = Field(default_factory=SearchBilling)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class ParseRequest(_CamelModel):
    url: str
    mode: ParseMode | None = None
    max_credits: int | None = None
    country: str | None = None
    compliance_mode: ComplianceMode | None = None
    respect_robots: bool | None = None
    zdr: bool | None = None
    strict_eu_only: bool | None = None


class ParseData(_ResponseModel):
    kind: str = "pdf"
    page_count: int | None = None
    size_bytes: int = 0
    markdown: str
    text: str | None = None
    metadata: dict[str, Any] | None = None


class ParseMetadata(_ResponseModel):
    sandbox: bool = False
    zdr: bool = False
    retention: str = "tenant-cache-24h"
    response_sha256: str = ""


class ParseResponse(_ResponseModel):
    id: str = ""
    status: str = "parsed"
    data: ParseData
    metadata: ParseMetadata = Field(default_factory=ParseMetadata)
    billing: SimpleBilling = Field(default_factory=SimpleBilling)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class PlanPricingSpec(_ResponseModel):
    tier: str
    display_name: str
    billing_type: str
    price_eur_cents: int | None = None
    annual_price_eur_cents: int | None = None
    annual_discount_percent: float | None = None
    included_credits: int | None = None
    api_concurrency: int | None = None
    daily_zero_credit_failure_cap: int | None = None
    max_crawl_pages: int | None = None
    rollover_ratio: float | None = None
    rollover_max_multiplier: float | None = None
    includes_zdr: bool = False
    includes_strict_eu_compliance: bool = False
    founding30_eligible_monthly: bool | None = None


class PricesResponse(_ResponseModel):
    currency: str = "EUR"
    region: str = "eu-de-fsn1"
    pay_only_for_unlocked: bool = True
    operations: dict[str, Any] = Field(default_factory=dict)
    plans: list[PlanPricingSpec] = Field(default_factory=list)
    keyless: dict[str, Any] = Field(default_factory=dict)
    free_tier_lifetime_caps: dict[str, Any] = Field(default_factory=dict)
    founding_promo: dict[str, Any] = Field(default_factory=dict)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class EstimateJsonOptions(_CamelModel):
    max_input_tokens: int | None = None


class EstimateRequest(_CamelModel):
    url: str
    formats: list[OutputFormat] | None = None
    json_options: EstimateJsonOptions | None = Field(default=None, alias="json")


class CreditRange(_ResponseModel):
    min: int
    max: int
    addons: int = 0
    total_min: int
    total_max: int


class EstimateResponse(_ResponseModel):
    id: str = ""
    domain: str
    path_bucket: str = "root"
    tier_hint: str = "unknown"
    waf_family: str = "unknown"
    confidence_band: str = "low"
    chronically_blocked: bool = False
    credit_range: CreditRange
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)


class DisputeRequest(_CamelModel):
    request_id: str
    reason: str


class DisputeResponse(_ResponseModel):
    id: str
    request_id: str
    status: str
    credits_refunded: int = 0
    bucket_id: str | None = None
    refunded_to_original_bucket: bool = False
    resolution_note: str = ""
    verdict: str | None = None
    billing: ZeroCreditBilling = Field(default_factory=ZeroCreditBilling)
    telemetry: UnsoupedTelemetry = Field(default_factory=UnsoupedTelemetry)
