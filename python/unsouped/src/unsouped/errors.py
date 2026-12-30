"""Typed exception hierarchy for Unsouped API v1."""

from __future__ import annotations

from typing import Any

from .constants import REJECT_CODE_SET
from .telemetry import UnsoupedTelemetry

RETRYABLE_STATUSES: frozenset[int] = frozenset({429, 500, 502, 503, 504})


def is_block_reject_code(code: str | None) -> bool:
    """Return True if `code` is in Unsouped's closed 0-credit block/policy reject enum."""
    return isinstance(code, str) and code in REJECT_CODE_SET


class UnsoupedError(Exception):
    """Base exception for all Unsouped API and transport errors."""

    def __init__(
        self,
        message: str,
        *,
        status: int = 0,
        code: str = "INTERNAL_ERROR",
        retryable: bool = False,
        telemetry: UnsoupedTelemetry | None = None,
        request_id: str | None = None,
        failed_by: str | None = None,
        target_status: int | None = None,
        retry_after: int | None = None,
        upgrade_cta: dict[str, Any] | None = None,
        details: Any = None,
        raw_body: Any = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.retryable = retryable
        self.telemetry = telemetry or UnsoupedTelemetry()
        self.request_id = request_id or self.telemetry.request_id
        self.credits_charged = (
            self.telemetry.credits_charged if self.telemetry.credits_charged is not None else 0
        )
        self.reject_code = self.telemetry.reject_code
        self.failed_by = failed_by
        self.target_status = target_status
        self.retry_after = (
            retry_after if retry_after is not None else self.telemetry.retry_after_seconds
        )
        self.upgrade_cta = upgrade_cta
        self.details = details
        self.raw_body = raw_body


class UnsoupedBlockedError(UnsoupedError):
    """HTTP 424 Failed Dependency — guaranteed 0 credits charged."""


class UnsoupedValidationError(UnsoupedError):
    """HTTP 422 Unprocessable Entity — guaranteed 0 credits charged."""


class UnsoupedPaymentRequiredError(UnsoupedError):
    """HTTP 402 Payment Required — insufficient credits or API key spend limit reached."""


class UnsoupedConflictError(UnsoupedError):
    """HTTP 409 Conflict — idempotency in-flight/ZDR-no-replay, duplicate dispute, or job not paused."""


class UnsoupedRateLimitError(UnsoupedError):
    """HTTP 429 Too Many Requests — rate limit or daily 0-credit failure cap reached."""

    def __init__(self, message: str, *, retry_after: int | None = None, **kwargs: Any) -> None:
        super().__init__(message, **kwargs)
        self.retry_after = (
            retry_after if retry_after is not None else self.telemetry.retry_after_seconds
        )


class UnsoupedAuthError(UnsoupedError):
    """HTTP 401 Unauthorized / 403 Forbidden."""


class UnsoupedServerError(UnsoupedError):
    """HTTP 500 / 502 / 503 / 504 retryable server error (0 credits charged)."""


class UnsoupedTimeoutError(UnsoupedError):
    """Client-side request or async job polling timeout."""


def _default_code_for_status(status: int) -> str:
    return {
        401: "UNAUTHORIZED",
        402: "INSUFFICIENT_CREDITS",
        403: "FORBIDDEN",
        404: "NOT_FOUND",
        409: "IDEMPOTENCY_IN_FLIGHT",
        422: "VALIDATION_ERROR",
        424: "TARGET_BLOCKED",
        429: "RATE_LIMIT_EXCEEDED",
        503: "SERVICE_UNAVAILABLE",
    }.get(status, "INTERNAL_ERROR")


def create_error_from_response(
    status: int,
    body: Any,
    telemetry: UnsoupedTelemetry,
) -> UnsoupedError:
    """Construct the exact typed UnsoupedError subclass for a non-2xx HTTP response."""
    req_id: str | None = None
    code: str | None = None
    message: str | None = None
    retryable: bool | None = None
    failed_by: str | None = None
    target_status: int | None = None
    upgrade_cta: dict[str, Any] | None = None
    details: Any = None
    retry_after: int | None = None

    if isinstance(body, dict):
        if isinstance(body.get("id"), str):
            req_id = body["id"]
        if isinstance(body.get("upgradeCta"), dict):
            upgrade_cta = body["upgradeCta"]

        nested = body.get("failure") or body.get("error")
        if isinstance(nested, dict):
            code = nested.get("code") if isinstance(nested.get("code"), str) else None
            message = nested.get("message") if isinstance(nested.get("message"), str) else None
            if isinstance(nested.get("retryable"), bool):
                retryable = nested["retryable"]
            if isinstance(nested.get("failedBy"), str):
                failed_by = nested["failedBy"]
            if isinstance(nested.get("targetStatus"), int):
                target_status = nested["targetStatus"]
            details = nested.get("details")
            if isinstance(nested.get("retryAfterSeconds"), int):
                retry_after = nested["retryAfterSeconds"]
            elif isinstance(nested.get("retryAfter"), int):
                retry_after = nested["retryAfter"]

        if code is None and isinstance(body.get("code"), str):
            code = body["code"]
        if message is None:
            if isinstance(body.get("message"), str):
                message = body["message"]
            elif isinstance(body.get("error"), str):
                message = body["error"]
        if retryable is None and isinstance(body.get("retryable"), bool):
            retryable = body["retryable"]
        if details is None:
            details = body.get("details")
        if retry_after is None:
            if isinstance(body.get("retryAfterSeconds"), int):
                retry_after = body["retryAfterSeconds"]
            elif isinstance(body.get("retryAfter"), int):
                retry_after = body["retryAfter"]

    resolved_code = code or telemetry.reject_code or _default_code_for_status(status)
    resolved_msg = message or f"Unsouped API request failed with HTTP {status} ({resolved_code})"
    default_retryable = status in RETRYABLE_STATUSES or (
        status == 409 and resolved_code == "IDEMPOTENCY_IN_FLIGHT"
    )
    resolved_retryable = retryable if retryable is not None else default_retryable
    resolved_retry_after = (
        retry_after if retry_after is not None else telemetry.retry_after_seconds
    )

    kwargs: dict[str, Any] = {
        "status": status,
        "code": resolved_code,
        "retryable": resolved_retryable,
        "telemetry": telemetry,
        "request_id": telemetry.request_id or req_id,
        "failed_by": failed_by,
        "target_status": target_status,
        "retry_after": resolved_retry_after,
        "upgrade_cta": upgrade_cta,
        "details": details,
        "raw_body": body,
    }

    if status == 424:
        return UnsoupedBlockedError(resolved_msg, **kwargs)
    if status in (400, 422):
        kwargs["retryable"] = False
        return UnsoupedValidationError(resolved_msg, **kwargs)
    if status == 402:
        kwargs["retryable"] = False
        return UnsoupedPaymentRequiredError(resolved_msg, **kwargs)
    if status == 409:
        return UnsoupedConflictError(resolved_msg, **kwargs)
    if status == 429:
        return UnsoupedRateLimitError(resolved_msg, **kwargs)
    if status in (401, 403):
        kwargs["retryable"] = False
        return UnsoupedAuthError(resolved_msg, **kwargs)
    if status >= 500:
        return UnsoupedServerError(resolved_msg, **kwargs)
    return UnsoupedError(resolved_msg, **kwargs)


def is_retryable_error(status: int, err: UnsoupedError) -> bool:
    """Return True if a failed response should be retried automatically."""
    if not err.retryable:
        return False
    return status in RETRYABLE_STATUSES or (
        status == 409 and err.code == "IDEMPOTENCY_IN_FLIGHT"
    )
