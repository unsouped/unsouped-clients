"""Typed parsing for X-Unsouped-* and RateLimit/Retry-After response headers."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import math

from pydantic import BaseModel, ConfigDict

from .constants import (
    HEADER_BOUNDARY,
    HEADER_CACHE,
    HEADER_CREDITS_CHARGED,
    HEADER_CREDITS_REMAINING,
    HEADER_LATENCY_MS,
    HEADER_PROXY_COUNTRY,
    HEADER_REGION,
    HEADER_REJECT_CODE,
    HEADER_REQUEST_ID,
    HEADER_RETENTION,
    HEADER_TIER,
)


class UnsoupedTelemetry(BaseModel):
    """Parsed glass-box telemetry extracted from X-Unsouped-* HTTP headers."""

    model_config = ConfigDict(frozen=True)

    request_id: str | None = None
    region: str | None = None
    proxy_country: str | None = None
    retention: str | None = None
    boundary: str | None = None
    tier: str | None = None
    cache: str | None = None
    latency_ms: int | None = None
    credits_charged: int | None = None
    credits_remaining: int | None = None
    reject_code: str | None = None
    rate_limit_limit: int | None = None
    rate_limit_remaining: int | None = None
    rate_limit_reset: int | None = None
    retry_after_seconds: int | None = None


def _get_header_ci(headers: Mapping[str, str], name: str) -> str | None:
    direct = headers.get(name)
    if direct is not None:
        return direct
    lower = name.lower()
    for key, value in headers.items():
        if key.lower() == lower:
            return value
    return None


def _parse_int(raw: str | None) -> int | None:
    if raw is None or not raw.strip():
        return None
    try:
        return int(raw.strip())
    except ValueError:
        return None


def _parse_str(raw: str | None) -> str | None:
    if raw is None:
        return None
    val = raw.strip()
    return val if val else None


def parse_retry_after_header(raw: str | None) -> int | None:
    """Parse HTTP Retry-After (delta-seconds or HTTP-date) into non-negative integer seconds."""
    if not raw:
        return None
    trimmed = raw.strip()
    if trimmed.isdigit():
        return int(trimmed)
    try:
        dt = parsedate_to_datetime(trimmed)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        delta = (dt - datetime.now(timezone.utc)).total_seconds()
        return max(0, math.ceil(delta))
    except (TypeError, ValueError):
        return None


def parse_telemetry_headers(headers: Mapping[str, str]) -> UnsoupedTelemetry:
    """Parse canonical X-Unsouped-* response headers into an UnsoupedTelemetry model."""
    return UnsoupedTelemetry(
        request_id=_parse_str(_get_header_ci(headers, HEADER_REQUEST_ID)),
        region=_parse_str(_get_header_ci(headers, HEADER_REGION)),
        proxy_country=_parse_str(_get_header_ci(headers, HEADER_PROXY_COUNTRY)),
        retention=_parse_str(_get_header_ci(headers, HEADER_RETENTION)),
        boundary=_parse_str(_get_header_ci(headers, HEADER_BOUNDARY)),
        tier=_parse_str(_get_header_ci(headers, HEADER_TIER)),
        cache=_parse_str(_get_header_ci(headers, HEADER_CACHE)),
        latency_ms=_parse_int(_get_header_ci(headers, HEADER_LATENCY_MS)),
        credits_charged=_parse_int(_get_header_ci(headers, HEADER_CREDITS_CHARGED)),
        credits_remaining=_parse_int(_get_header_ci(headers, HEADER_CREDITS_REMAINING)),
        reject_code=_parse_str(_get_header_ci(headers, HEADER_REJECT_CODE)),
        rate_limit_limit=_parse_int(_get_header_ci(headers, "RateLimit-Limit")),
        rate_limit_remaining=_parse_int(_get_header_ci(headers, "RateLimit-Remaining")),
        rate_limit_reset=_parse_int(_get_header_ci(headers, "RateLimit-Reset")),
        retry_after_seconds=parse_retry_after_header(_get_header_ci(headers, "Retry-After")),
    )
