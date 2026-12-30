"""Tests for sync Unsouped and async AsyncUnsouped aligned with frozen OpenAPI 3.1."""

from __future__ import annotations

import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import threading
from typing import Any

import httpx
import pytest

from unsouped import (
    MAX_PARSE_BYTES,
    SANDBOX_URLS,
    AsyncUnsouped,
    Unsouped,
    UnsoupedAuthError,
    UnsoupedBlockedError,
    UnsoupedConflictError,
    UnsoupedError,
    UnsoupedPaymentRequiredError,
    UnsoupedRateLimitError,
    UnsoupedServerError,
    UnsoupedValidationError,
)


def _error_envelope(
    *,
    req_id: str,
    code: str,
    failed_by: str,
    message: str,
    retryable: bool,
    credits_remaining: int | None = None,
    retry_after_seconds: int | None = None,
    target_status: int | None = None,
) -> dict[str, Any]:
    billing: dict[str, Any] = {"creditsCharged": 0}
    if credits_remaining is not None:
        billing["creditsRemaining"] = credits_remaining
    failure: dict[str, Any] = {
        "code": code,
        "failedBy": failed_by,
        "message": message,
        "retryable": retryable,
    }
    if retry_after_seconds is not None:
        failure["retryAfterSeconds"] = retry_after_seconds
    if target_status is not None:
        failure["targetStatus"] = target_status
    return {
        "id": req_id,
        "status": "failed",
        "retryable": retryable,
        "billing": billing,
        "failure": failure,
    }


def make_mock_v1_handler():
    state: dict[str, Any] = {
        "requests": [],
        "failures": [],
        "jobs": {},
        "seq": 1,
    }

    def next_req_id() -> str:
        val = f"req_py_{state['seq']:04d}"
        state["seq"] += 1
        return val

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        raw_path = request.url.raw_path.decode("ascii")
        method = request.method
        idem = request.headers.get("Idempotency-Key")
        state["requests"].append(
            {
                "method": method,
                "path": path,
                "raw_path": raw_path,
                "idempotency_key": idem,
                "body": request.content.decode("utf-8", errors="replace"),
            }
        )

        if state["failures"]:
            fail = state["failures"].pop(0)
            req_id = next_req_id()
            hdrs = {
                "X-Unsouped-Request-Id": req_id,
                "X-Unsouped-Region": "eu-de-fsn1",
                "X-Unsouped-Credits-Charged": "0",
            }
            if "retry_after" in fail:
                hdrs["Retry-After"] = str(fail["retry_after"])
            return httpx.Response(
                fail["status"],
                json=_error_envelope(
                    req_id=req_id,
                    code=fail["code"],
                    failed_by="platform" if fail["status"] >= 500 else "caller",
                    message=fail["message"],
                    retryable=fail.get("retryable", True),
                    retry_after_seconds=fail.get("retry_after"),
                ),
                headers=hdrs,
            )

        if method == "GET" and path == "/v1/prices":
            return httpx.Response(
                200,
                json={
                    "currency": "EUR",
                    "region": "eu-de-fsn1",
                    "payOnlyForUnlocked": True,
                    "operations": {"scrapeT0ToT2Credits": 1, "scrapeT3Credits": 3},
                    "plans": [
                        {
                            "tier": "pro",
                            "displayName": "Pro",
                            "billingType": "subscription",
                            "priceEurCents": 8900,
                            "annualPriceEurCents": 89000,
                            "annualDiscountPercent": 16.7,
                            "includedCredits": 100000,
                            "apiConcurrency": 25,
                            "dailyZeroCreditFailureCap": 4000,
                            "includesZdr": True,
                            "includesStrictEuCompliance": True,
                        }
                    ],
                    "keyless": {"requestsPerHourPerSubnet": 15},
                    "freeTierLifetimeCaps": {"credits": 1000},
                    "foundingPromo": {"code": "FOUNDING30"},
                },
                headers={"X-Unsouped-Request-Id": next_req_id(), "X-Unsouped-Credits-Charged": "0"},
            )

        auth = request.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            req_id = next_req_id()
            return httpx.Response(
                401,
                json=_error_envelope(
                    req_id=req_id,
                    code="UNAUTHORIZED",
                    failed_by="caller",
                    message="Missing key",
                    retryable=False,
                ),
                headers={"X-Unsouped-Request-Id": req_id, "X-Unsouped-Credits-Charged": "0"},
            )
        token = auth[len("Bearer ") :]
        if token == "usp_live_empty":
            req_id = next_req_id()
            return httpx.Response(
                402,
                json=_error_envelope(
                    req_id=req_id,
                    code="INSUFFICIENT_CREDITS",
                    failed_by="caller",
                    message="Wallet empty",
                    retryable=False,
                    credits_remaining=0,
                ),
                headers={
                    "X-Unsouped-Request-Id": req_id,
                    "X-Unsouped-Credits-Charged": "0",
                    "X-Unsouped-Credits-Remaining": "0",
                },
            )

        is_sandbox = token.startswith("usp_test_")
        ct = request.headers.get("content-type", "")
        body = (
            json.loads(request.content.decode("utf-8"))
            if request.content and "multipart/form-data" not in ct
            else {}
        )

        if method == "POST" and path == "/v1/scrape":
            url = body.get("url", "")
            req_id = next_req_id()
            if url == SANDBOX_URLS["BLOCKED"]:
                return httpx.Response(
                    424,
                    json=_error_envelope(
                        req_id=req_id,
                        code="TARGET_BLOCKED",
                        failed_by="target",
                        message="Blocked (0 cr)",
                        retryable=True,
                        credits_remaining=1000,
                        target_status=403,
                    ),
                    headers={
                        "X-Unsouped-Request-Id": req_id,
                        "X-Unsouped-Region": "eu-de-fsn1",
                        "X-Unsouped-Tier": "T3a",
                        "X-Unsouped-Reject-Code": "TARGET_BLOCKED",
                        "X-Unsouped-Credits-Charged": "0",
                        "X-Unsouped-Credits-Remaining": "1000",
                    },
                )
            if url == "https://example.com/in-flight":
                return httpx.Response(
                    409,
                    json=_error_envelope(
                        req_id=req_id,
                        code="IDEMPOTENCY_IN_FLIGHT",
                        failed_by="caller",
                        message="Duplicate request currently executing",
                        retryable=True,
                    ),
                    headers={"X-Unsouped-Request-Id": req_id, "X-Unsouped-Credits-Charged": "0"},
                )
            if body.get("maxCredits", 3) < 3 and "/t3" in url:
                return httpx.Response(
                    422,
                    json=_error_envelope(
                        req_id=req_id,
                        code="BUDGET_EXCEEDED",
                        failed_by="caller",
                        message="Needs 3 cr",
                        retryable=False,
                    ),
                    headers={
                        "X-Unsouped-Request-Id": req_id,
                        "X-Unsouped-Reject-Code": "BUDGET_EXCEEDED",
                        "X-Unsouped-Credits-Charged": "0",
                    },
                )
            charged = 0 if is_sandbox else 1
            zdr = bool(body.get("zdr"))
            retention = "zero-retention" if zdr else "tenant-cache-24h"
            cache_status = "BYPASS" if zdr else "MISS"
            country = body.get("country", "DE")
            llm_meta = (
                {
                    "provider": "openrouter-eu",
                    "model": "mistralai/mistral-small-3.2-24b-instruct",
                    "region": "eu-de-fsn1",
                    "endpointHost": "eu.openrouter.ai",
                    "zdrEnforced": True,
                    "disableCache": True,
                    "maxInputTokens": 16000,
                    "inputTokens": 400,
                    "outputTokens": 50,
                    "preSlicedBytes": 1024,
                    "truncated": False,
                    "latencyMs": 33,
                }
                if "json" in (body.get("formats") or [])
                else None
            )
            metadata_payload: dict[str, Any] = {
                "partial": False,
                "timedOutFormats": [],
                "sandbox": is_sandbox,
            }
            if llm_meta is not None:
                metadata_payload["llm"] = llm_meta
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "status": "unlocked",
                    "data": {
                        "url": url,
                        "finalUrl": url,
                        "targetStatus": 200,
                        "title": "Title",
                        "markdown": f"# Title\n\nContent from {url}",
                    },
                    "metadata": metadata_payload,
                    "billing": {
                        "creditsCharged": charged,
                        "creditsRemaining": 1000 - charged,
                        "breakdown": {"scrape": charged, "screenshot": 0, "json": 0},
                    },
                    "execution": {
                        "tier": "T1",
                        "region": "eu-de-fsn1",
                        "proxyCountry": country,
                        "retention": retention,
                        "boundary": "eu-strict",
                        "cache": cache_status,
                        "complianceMode": body.get("complianceMode", "standard"),
                        "zdr": zdr,
                        "strictEuOnly": bool(body.get("strictEuOnly")),
                        "latencyMs": 10,
                        "tiersAttempted": ["T1"],
                    },
                },
                headers={
                    "X-Unsouped-Request-Id": req_id,
                    "X-Unsouped-Region": "eu-de-fsn1",
                    "X-Unsouped-Proxy-Country": country,
                    "X-Unsouped-Retention": retention,
                    "X-Unsouped-Boundary": "eu-strict",
                    "X-Unsouped-Tier": "T1",
                    "X-Unsouped-Cache": cache_status,
                    "X-Unsouped-Credits-Charged": str(charged),
                    "X-Unsouped-Credits-Remaining": str(1000 - charged),
                },
            )

        if method == "POST" and path == "/v1/parse":
            req_id = next_req_id()
            if "multipart/form-data" in ct:
                md = "# Multipart PDF"
                kind = "other" if b"unknown.bin" in request.content else "pdf"
                return httpx.Response(
                    200,
                    json={
                        "id": req_id,
                        "status": "parsed",
                        "data": {
                            "kind": kind,
                            "pageCount": 3,
                            "sizeBytes": len(request.content),
                            "markdown": md,
                            "text": md,
                        },
                        "metadata": {
                            "sandbox": is_sandbox,
                            "zdr": False,
                            "retention": "tenant-cache-24h",
                            "responseSha256": hashlib.sha256(md.encode()).hexdigest(),
                        },
                        "billing": {"creditsCharged": 1, "creditsRemaining": 999},
                    },
                    headers={"X-Unsouped-Request-Id": req_id, "X-Unsouped-Credits-Charged": "1"},
                )
            if body.get("url") == SANDBOX_URLS["SCANNED_PDF"]:
                return httpx.Response(
                    422,
                    json=_error_envelope(
                        req_id=req_id,
                        code="SCANNED_PDF_NO_OCR",
                        failed_by="caller",
                        message="Scanned PDF without text layer (0 cr)",
                        retryable=False,
                    ),
                    headers={
                        "X-Unsouped-Request-Id": req_id,
                        "X-Unsouped-Reject-Code": "SCANNED_PDF_NO_OCR",
                        "X-Unsouped-Credits-Charged": "0",
                    },
                )
            md = "# Parsed PDF"
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "status": "parsed",
                    "data": {
                        "kind": "pdf",
                        "pageCount": 5,
                        "sizeBytes": 12345,
                        "markdown": md,
                    },
                    "metadata": {
                        "sandbox": is_sandbox,
                        "zdr": False,
                        "retention": "tenant-cache-24h",
                        "responseSha256": hashlib.sha256(md.encode()).hexdigest(),
                    },
                    "billing": {"creditsCharged": 1, "creditsRemaining": 999},
                },
                headers={"X-Unsouped-Request-Id": req_id, "X-Unsouped-Credits-Charged": "1"},
            )

        if method == "POST" and path == "/v1/map":
            req_id = next_req_id()
            discovery = body.get("discovery", "sitemap")
            urls = [body["url"], f"{body['url']}/docs"]
            boundary = "external-serp-query" if discovery == "hybrid" else "eu-strict"
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "status": "completed",
                    "data": {
                        "url": body["url"],
                        "discovery": discovery,
                        "urls": urls,
                        "totalUrls": len(urls),
                    },
                    "metadata": {
                        "sandbox": is_sandbox,
                        "boundary": boundary,
                        "serpUsed": discovery == "hybrid",
                        "warnings": [],
                    },
                    "billing": {"creditsCharged": 1, "creditsRemaining": 999},
                },
                headers={
                    "X-Unsouped-Request-Id": req_id,
                    "X-Unsouped-Boundary": boundary,
                    "X-Unsouped-Credits-Charged": "1",
                },
            )

        if method == "POST" and path == "/v1/search":
            req_id = next_req_id()
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "status": "completed",
                    "data": {
                        "query": body["query"],
                        "results": [
                            {
                                "position": 1,
                                "title": "EU Guide",
                                "url": "https://example.eu/guide",
                                "snippet": "Summary",
                            }
                        ],
                        "totalResults": 1,
                    },
                    "metadata": {
                        "sandbox": is_sandbox,
                        "boundary": "external-serp-query",
                        "serpTier": "standard",
                        "provider": "sandbox" if is_sandbox else "serper",
                        "failoverTriggered": False,
                        "warnings": [],
                    },
                    "billing": {
                        "creditsCharged": 2,
                        "creditsRemaining": 998,
                        "breakdown": {"search": 2, "scrapeResults": 0},
                    },
                },
                headers={
                    "X-Unsouped-Request-Id": req_id,
                    "X-Unsouped-Boundary": "external-serp-query",
                    "X-Unsouped-Credits-Charged": "2",
                },
            )

        if method == "POST" and path == "/v1/estimate":
            req_id = next_req_id()
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "domain": "example.com",
                    "pathBucket": "root",
                    "tierHint": "T2",
                    "wafFamily": "none",
                    "confidenceBand": "high",
                    "chronicallyBlocked": False,
                    "creditRange": {"min": 1, "max": 3, "addons": 0, "totalMin": 1, "totalMax": 3},
                },
                headers={"X-Unsouped-Request-Id": req_id, "X-Unsouped-Credits-Charged": "0"},
            )

        if method == "POST" and path == "/v1/disputes":
            req_id = next_req_id()
            return httpx.Response(
                200,
                json={
                    "id": "dsp_py_1",
                    "requestId": body["requestId"],
                    "status": "auto_refunded",
                    "creditsRefunded": 1,
                    "bucketId": "bkt_py_1",
                    "refundedToOriginalBucket": True,
                    "resolutionNote": "Confirmed soft-block offline; refunded 1 credit",
                    "verdict": "SOFT_BLOCK",
                    "billing": {"creditsCharged": 0, "creditsRemaining": 1001},
                },
                headers={"X-Unsouped-Request-Id": req_id, "X-Unsouped-Credits-Charged": "0"},
            )

        if method == "POST" and path == "/v1/crawl":
            req_id = next_req_id()
            job_id = "crawl_py_1"
            pause = "pause-me" in body.get("url", "")
            state["jobs"][job_id] = {
                "status": "queued",
                "polls": 0,
                "pause": pause,
                "resumed": False,
                "seed_url": body["url"],
            }
            return httpx.Response(
                202,
                json={
                    "id": req_id,
                    "jobId": job_id,
                    "status": "queued",
                    "seedUrl": body["url"],
                    "zdr": False,
                    "retention": "artifact-7d",
                    "createdAt": "2026-12-18T11:00:00.000Z",
                    "billing": {"creditsCharged": 0, "creditsRemaining": 1000},
                },
                headers={
                    "X-Unsouped-Request-Id": req_id,
                    "X-Unsouped-Retention": "artifact-7d",
                    "X-Unsouped-Credits-Charged": "0",
                },
            )

        if path == "/v1/crawl/crawl_py_1/resume" and method == "POST":
            req_id = next_req_id()
            job = state["jobs"]["crawl_py_1"]
            job["resumed"] = True
            job["status"] = "queued"
            return httpx.Response(
                202,
                json={
                    "id": req_id,
                    "jobId": "crawl_py_1",
                    "status": "queued",
                    "seedUrl": job["seed_url"],
                    "zdr": False,
                    "retention": "artifact-7d",
                    "createdAt": "2026-12-18T11:00:00.000Z",
                    "billing": {"creditsCharged": 0, "creditsRemaining": 1000},
                },
                headers={"X-Unsouped-Request-Id": req_id},
            )

        if path == "/v1/crawl/crawl_py_1/results" and method == "GET":
            req_id = next_req_id()
            limit = int(request.url.params.get("limit", "200"))
            offset = int(request.url.params.get("offset", "0"))
            items = [
                {
                    "kind": "crawl",
                    "jobId": "crawl_py_1",
                    "pageId": f"page_{i}",
                    "url": f"https://example.com/p{i}",
                    "finalUrl": f"https://example.com/p{i}",
                    "depth": i - 1,
                    "tier": "T1",
                    "statusCode": 200,
                    "creditsCharged": 1,
                    "markdown": f"# Artifact {i}",
                    "fetchedAt": "2026-12-18T11:02:00.000Z",
                }
                for i in (1, 2)
            ]
            chunk = items[offset : offset + limit]
            has_more = offset + len(chunk) < len(items)
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "jobId": "crawl_py_1",
                    "kind": "crawl",
                    "totalAvailable": len(items),
                    "returnedCount": len(chunk),
                    "skippedCount": 0,
                    "skippedItems": [],
                    "hasMore": has_more,
                    "nextOffset": offset + len(chunk) if has_more else None,
                    "truncated": has_more,
                    "truncatedReason": "page_limit" if has_more else None,
                    "results": chunk,
                },
                headers={"X-Unsouped-Request-Id": req_id, "X-Unsouped-Credits-Charged": "0"},
            )

        if path == "/v1/crawl/crawl_py_1" and method == "DELETE":
            req_id = next_req_id()
            state["jobs"]["crawl_py_1"]["status"] = "cancelled"
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "jobId": "crawl_py_1",
                    "status": "cancelled",
                    "cancelled": True,
                },
                headers={"X-Unsouped-Request-Id": req_id},
            )

        if path == "/v1/crawl/crawl_py_1" and method == "GET":
            req_id = next_req_id()
            job = state["jobs"]["crawl_py_1"]
            job["polls"] += 1
            if job["pause"] and not job["resumed"]:
                job["status"] = "paused_insufficient_credits"
            elif job["polls"] >= 2:
                job["status"] = "completed"
            else:
                job["status"] = "running"
            completed = 2 if job["status"] == "completed" else 1
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "jobId": "crawl_py_1",
                    "status": job["status"],
                    "seedUrl": job["seed_url"],
                    "zdr": False,
                    "retention": "artifact-7d",
                    "pagesDiscovered": 2,
                    "pagesCompleted": completed,
                    "pagesFailed": 0,
                    "creditsSpent": completed,
                    "pausedAt": (
                        "2026-12-18T11:01:00.000Z"
                        if job["status"] == "paused_insufficient_credits"
                        else None
                    ),
                    "resumeDeadlineAt": (
                        "2026-12-19T11:01:00.000Z"
                        if job["status"] == "paused_insufficient_credits"
                        else None
                    ),
                    "createdAt": "2026-12-18T11:00:00.000Z",
                    "updatedAt": "2026-12-18T11:01:00.000Z",
                    "completedAt": (
                        "2026-12-18T11:02:00.000Z" if job["status"] == "completed" else None
                    ),
                    "zdrMetadataOnly": False,
                    "pages": [
                        {
                            "id": f"page_{i}",
                            "url": f"https://example.com/p{i}",
                            "depth": i - 1,
                            "status": "unlocked",
                            "tier": "T1",
                            "statusCode": 200,
                            "rejectCode": None,
                            "creditsCharged": 1,
                            "artifactKey": f"crawl/org/crawl_py_1/page_{i}.zst",
                            "artifactExpiresAt": "2026-12-25T11:02:00.000Z",
                        }
                        for i in range(1, completed + 1)
                    ],
                },
                headers={
                    "X-Unsouped-Request-Id": req_id,
                    "X-Unsouped-Retention": "artifact-7d",
                },
            )

        if method == "POST" and path == "/v1/batch":
            req_id = next_req_id()
            urls = body["urls"]
            state["jobs"]["batch_py_1"] = {"urls": urls, "status": "queued"}
            return httpx.Response(
                202,
                json={
                    "id": req_id,
                    "jobId": "batch_py_1",
                    "status": "queued",
                    "totalItems": len(urls),
                    "zdr": False,
                    "retention": "artifact-7d",
                    "createdAt": "2026-12-18T11:00:00.000Z",
                    "billing": {"creditsCharged": 0, "creditsRemaining": 1000},
                },
                headers={"X-Unsouped-Request-Id": req_id},
            )

        if path == "/v1/batch/batch_py_1" and method == "GET":
            req_id = next_req_id()
            urls = state["jobs"]["batch_py_1"]["urls"]
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "jobId": "batch_py_1",
                    "status": "completed",
                    "zdr": False,
                    "retention": "artifact-7d",
                    "totalItems": len(urls),
                    "completedItems": len(urls),
                    "failedItems": 0,
                    "creditsSpent": len(urls),
                    "pausedAt": None,
                    "resumeDeadlineAt": None,
                    "createdAt": "2026-12-18T11:00:00.000Z",
                    "updatedAt": "2026-12-18T11:01:00.000Z",
                    "completedAt": "2026-12-18T11:01:00.000Z",
                    "zdrMetadataOnly": False,
                    "items": [
                        {
                            "id": f"item_{idx}",
                            "itemIndex": idx,
                            "url": u,
                            "status": "unlocked",
                            "tier": "T1",
                            "statusCode": 200,
                            "rejectCode": None,
                            "creditsCharged": 1,
                            "artifactKey": f"batch/org/batch_py_1/item_{idx}.zst",
                            "artifactExpiresAt": "2026-12-25T11:01:00.000Z",
                        }
                        for idx, u in enumerate(urls)
                    ],
                },
                headers={"X-Unsouped-Request-Id": req_id},
            )

        if path == "/v1/batch/batch_py_1/results" and method == "GET":
            req_id = next_req_id()
            urls = state["jobs"]["batch_py_1"]["urls"]
            limit = int(request.url.params.get("limit", "200"))
            offset = int(request.url.params.get("offset", "0"))
            items = [
                {
                    "kind": "batch",
                    "jobId": "batch_py_1",
                    "pageId": f"item_{idx}",
                    "itemIndex": idx,
                    "url": u,
                    "finalUrl": u,
                    "tier": "T1",
                    "statusCode": 200,
                    "creditsCharged": 1,
                    "markdown": f"# Batch Artifact {idx}",
                    "fetchedAt": "2026-12-18T11:01:00.000Z",
                }
                for idx, u in enumerate(urls)
            ]
            chunk = items[offset : offset + limit]
            has_more = offset + len(chunk) < len(items)
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "jobId": "batch_py_1",
                    "kind": "batch",
                    "totalAvailable": len(items),
                    "returnedCount": len(chunk),
                    "skippedCount": 0,
                    "skippedItems": [],
                    "hasMore": has_more,
                    "nextOffset": offset + len(chunk) if has_more else None,
                    "truncated": has_more,
                    "truncatedReason": "page_limit" if has_more else None,
                    "results": chunk,
                },
                headers={"X-Unsouped-Request-Id": req_id, "X-Unsouped-Credits-Charged": "0"},
            )

        if path == "/v1/batch/batch_py_1" and method == "DELETE":
            req_id = next_req_id()
            return httpx.Response(
                200,
                json={
                    "id": req_id,
                    "jobId": "batch_py_1",
                    "status": "cancelled",
                    "cancelled": True,
                },
                headers={"X-Unsouped-Request-Id": req_id},
            )

        req_id = next_req_id()
        return httpx.Response(
            404,
            json=_error_envelope(
                req_id=req_id,
                code="NOT_FOUND",
                failed_by="caller",
                message="Not found",
                retryable=False,
            ),
        )

    return handler, state


def test_sync_client_telemetry_sandbox_and_errors() -> None:
    handler, state = make_mock_v1_handler()
    transport = httpx.MockTransport(handler)

    with Unsouped(
        api_key="usp_live_demo",
        base_url="https://api.unsouped.test",
        transport=transport,
        max_retries=0,
    ) as client:
        res = client.scrape(url="https://example.com", country="FR", zdr=True)
        assert res.status == "unlocked"
        assert res.data.final_url == "https://example.com"
        assert res.data.markdown == "# Title\n\nContent from https://example.com"
        assert res.billing.credits_charged == 1
        assert res.execution.tier == "T1"
        assert res.telemetry.region == "eu-de-fsn1"
        assert res.telemetry.proxy_country == "FR"
        assert res.telemetry.retention == "zero-retention"
        assert res.telemetry.tier == "T1"
        assert res.telemetry.cache == "BYPASS"
        assert res.telemetry.credits_charged == 1
        assert state["requests"][0]["idempotency_key"].startswith("usp_idem_")

        with pytest.raises(UnsoupedBlockedError) as blocked:
            client.scrape(url=SANDBOX_URLS["BLOCKED"])
        assert blocked.value.status == 424
        assert blocked.value.code == "TARGET_BLOCKED"
        assert blocked.value.failed_by == "target"
        assert blocked.value.target_status == 403
        assert blocked.value.credits_charged == 0

        with pytest.raises(UnsoupedValidationError) as budget:
            client.scrape(url="https://example.com/t3", max_credits=1)
        assert budget.value.status == 422
        assert budget.value.code == "BUDGET_EXCEEDED"
        assert budget.value.credits_charged == 0

        with pytest.raises(UnsoupedConflictError) as conflict:
            client.scrape(url="https://example.com/in-flight")
        assert conflict.value.status == 409
        assert conflict.value.code == "IDEMPOTENCY_IN_FLIGHT"

        with pytest.raises(UnsoupedValidationError) as scanned:
            client.parse(url=SANDBOX_URLS["SCANNED_PDF"])
        assert scanned.value.code == "SCANNED_PDF_NO_OCR"

        parsed_file = client.parse(
            file=b"%PDF-1.7 test",
            filename="doc.pdf",
            content_type="application/pdf",
        )
        assert parsed_file.status == "parsed"
        assert parsed_file.data.kind == "pdf"
        assert parsed_file.data.markdown == "# Multipart PDF"

        # Client-side 25 MiB cap on file-like BinaryIO streams without unbounded buffering
        class OversizedStream(io.RawIOBase):
            def __init__(self) -> None:
                self.reads = 0

            def read(self, size: int = -1) -> bytes:
                self.reads += 1
                chunk = 1024 * 1024 if size < 0 else size
                return b"x" * chunk

        stream = OversizedStream()
        with pytest.raises(UnsoupedValidationError) as too_large:
            client.parse(file=stream, filename="huge.pdf")  # type: ignore[arg-type]
        assert too_large.value.status == 422
        assert too_large.value.code == "PAYLOAD_TOO_LARGE"
        assert stream.reads <= (MAX_PARSE_BYTES // (64 * 1024)) + 2

        # quote(job_id, safe="") escapes slashes in job IDs
        with pytest.raises(UnsoupedError):
            client.get_crawl("org/evil/../../admin")
        assert "%2F" in state["requests"][-1]["raw_path"]

        prices = client.prices()
        assert prices.currency == "EUR"
        assert prices.pay_only_for_unlocked is True
        assert prices.plans[0].tier == "pro"
        assert prices.plans[0].includes_zdr is True

        est = client.estimate(url="https://example.com")
        assert est.domain == "example.com"
        assert est.tier_hint == "T2"
        assert est.credit_range.total_min == 1

        mapped = client.map(url="https://example.com")
        assert len(mapped.data.urls) == 2
        assert mapped.data.total_urls == 2

        searched = client.search(query="EU GDPR")
        assert searched.data.results[0].url == "https://example.eu/guide"
        assert searched.data.total_results == 1
        assert searched.telemetry.boundary == "external-serp-query"

        disp = client.dispute(request_id="req_py_0001", reason="Captcha slipped through")
        assert disp.id == "dsp_py_1"
        assert disp.status == "auto_refunded"
        assert disp.credits_refunded == 1

    with Unsouped(
        api_key="usp_live_empty",
        base_url="https://api.unsouped.test",
        transport=httpx.MockTransport(handler),
    ) as empty_client:
        with pytest.raises(UnsoupedPaymentRequiredError) as pay_err:
            empty_client.scrape(url="https://example.com")
        assert pay_err.value.status == 402

    with Unsouped(
        api_key="",
        base_url="https://api.unsouped.test",
        transport=httpx.MockTransport(handler),
    ) as unauth_client:
        with pytest.raises(UnsoupedAuthError) as auth_err:
            unauth_client.scrape(url="https://example.com")
        assert auth_err.value.status == 401


def test_sync_retry_preserves_idempotency_key_and_crawl_resume() -> None:
    handler, state = make_mock_v1_handler()
    state["failures"].extend(
        [
            {"status": 503, "code": "SERVICE_UNAVAILABLE", "message": "Busy"},
            {"status": 429, "code": "RATE_LIMIT_EXCEEDED", "message": "Burst", "retry_after": 0},
        ]
    )

    with Unsouped(
        api_key="usp_test_sandbox",
        base_url="https://api.unsouped.test",
        transport=httpx.MockTransport(handler),
        max_retries=3,
        retry_base_delay=0.005,
        retry_max_delay=0.02,
    ) as client:
        assert client.is_sandbox is True
        res = client.scrape(url=SANDBOX_URLS["OK"])
        assert res.telemetry.credits_charged == 0
        assert len(state["requests"]) == 3
        keys = [r["idempotency_key"] for r in state["requests"]]
        assert keys[0] == keys[1] == keys[2]

        # Exhausted 429 raises UnsoupedRateLimitError with retry_after
        state["failures"].append(
            {"status": 429, "code": "RATE_LIMIT_EXCEEDED", "message": "Wait", "retry_after": 9}
        )
        with pytest.raises(UnsoupedRateLimitError) as rl_err:
            client.scrape(url="https://example.com", max_retries=0)
        assert rl_err.value.retry_after == 9

        # Exhausted 503 raises UnsoupedServerError
        state["failures"].append(
            {"status": 503, "code": "SERVICE_UNAVAILABLE", "message": "Down"}
        )
        with pytest.raises(UnsoupedServerError):
            client.scrape(url="https://example.com", max_retries=0)

        # crawl_and_wait -> paused -> resume_crawl (202 queued) -> wait_for_crawl -> completed
        paused = client.crawl_and_wait(url="https://example.com/pause-me", poll_interval=0.005)
        assert paused.status == "paused_insufficient_credits"
        assert paused.pages_completed == 1

        resumed = client.resume_crawl(paused.job_id)
        assert resumed.status == "queued"

        done = client.wait_for_crawl(paused.job_id, poll_interval=0.005, limit=50, offset=0)
        assert done.status == "completed"
        assert len(done.pages) == 2
        assert done.pages[0].status == "unlocked"

        cancelled = client.cancel_crawl(paused.job_id)
        assert cancelled.cancelled is True

        batch = client.batch_and_wait(
            urls=["https://example.com/1", "https://example.com/2"],
            poll_interval=0.005,
        )
        assert batch.status == "completed"
        assert batch.total_items == 2
        assert len(batch.items) == 2


@pytest.mark.asyncio
async def test_async_client_full_flow() -> None:
    handler, state = make_mock_v1_handler()
    state["failures"].append({"status": 503, "code": "SERVICE_UNAVAILABLE", "message": "Retry me"})

    async with AsyncUnsouped(
        api_key="usp_live_async",
        base_url="https://api.unsouped.test",
        transport=httpx.MockTransport(handler),
        max_retries=2,
        retry_base_delay=0.005,
    ) as client:
        res = await client.scrape(url="https://example.com")
        assert res.status == "unlocked"
        assert state["requests"][0]["idempotency_key"] == state["requests"][1]["idempotency_key"]

        crawl = await client.crawl_and_wait(url="https://example.com", poll_interval=0.005)
        assert crawl.status == "completed"
        assert crawl.pages_completed == 2


def test_live_local_http_server_roundtrip() -> None:
    """Smoke test over real TCP loopback socket using stdlib ThreadingHTTPServer."""

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            body = json.loads(raw.decode("utf-8"))
            url = body["url"]
            resp = json.dumps(
                {
                    "id": "req_live_tcp_1",
                    "status": "unlocked",
                    "data": {
                        "url": url,
                        "finalUrl": url,
                        "targetStatus": 200,
                        "markdown": f"# Live TCP {url}",
                    },
                    "metadata": {"partial": False, "timedOutFormats": [], "sandbox": False},
                    "billing": {
                        "creditsCharged": 1,
                        "creditsRemaining": 999,
                        "breakdown": {"scrape": 1, "screenshot": 0, "json": 0},
                    },
                    "execution": {
                        "tier": "T1",
                        "region": "eu-de-fsn1",
                        "proxyCountry": "DE",
                        "retention": "tenant-cache-24h",
                        "boundary": "eu-strict",
                        "cache": "MISS",
                        "complianceMode": "standard",
                        "zdr": False,
                        "strictEuOnly": False,
                        "latencyMs": 5,
                        "tiersAttempted": ["T1"],
                    },
                }
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.send_header("X-Unsouped-Request-Id", "req_live_tcp_1")
            self.send_header("X-Unsouped-Tier", "T1")
            self.send_header("X-Unsouped-Credits-Charged", "1")
            self.end_headers()
            self.wfile.write(resp)

        def log_message(self, format: str, *args: Any) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with Unsouped(api_key="usp_live_tcp", base_url=f"http://127.0.0.1:{port}") as client:
            res = client.scrape(url="https://example.com/tcp")
            assert res.status == "unlocked"
            assert res.data.markdown == "# Live TCP https://example.com/tcp"
            assert res.telemetry.request_id == "req_live_tcp_1"
            assert res.telemetry.credits_charged == 1
    finally:
        server.shutdown()
        server.server_close()


def test_request_strictness_openrouter_provider_retries_basename_and_results() -> None:
    from pydantic import ValidationError

    handler, state = make_mock_v1_handler()
    with Unsouped(
        api_key="usp_live_strict",
        base_url="https://api.unsouped.test",
        transport=httpx.MockTransport(handler),
        max_retries=2,
        retry_base_delay=0.005,
        retry_max_delay=0.02,
    ) as client:
        # 1. Unknown request kwargs raise ValidationError instead of being silently dropped
        with pytest.raises(ValidationError):
            client.scrape(url="https://example.com", max_credit=4)

        # 2. openrouter-eu LLM provider and kind="other" parse validate cleanly
        json_res = client.scrape(
            url="https://example.com",
            formats=["json"],
            json={"schema": {"type": "object"}},
        )
        assert json_res.metadata.llm is not None
        assert json_res.metadata.llm.provider == "openrouter-eu"

        class NamedBuffer(io.BytesIO):
            name = "/Users/alice/private/dir/unknown.bin"

        parsed_other = client.parse(
            file=NamedBuffer(b"binary"),
            mode="auto",
            country="DE",
            compliance_mode="strict-eu",
            respect_robots=True,
        )
        assert parsed_other.data.kind == "other"
        last_parse_body = state["requests"][-1]["body"]
        assert 'filename="unknown.bin"' in last_parse_body
        assert "/Users/alice" not in last_parse_body
        assert 'name="mode"' in last_parse_body
        assert 'name="country"' in last_parse_body
        assert 'name="complianceMode"' in last_parse_body
        assert "strict-eu" in last_parse_body
        assert 'name="respectRobots"' in last_parse_body
        assert "true" in last_parse_body

        # 2b. Passing both a request object and extra kwargs raises TypeError instead of silently dropping kwargs
        from unsouped import ParseRequest, ScrapeRequest, UnsoupedError

        with pytest.raises(TypeError):
            client.scrape(ScrapeRequest(url="https://example.com"), zdr=True)
        with pytest.raises(TypeError):
            client.parse(ParseRequest(url="https://example.com/a.pdf"), zdr=True)

        # 2c. Stalled results pagination (has_more=True without advancing offset) retries and raises UnsoupedError
        stall_calls = 0
        skipped_seen: list[Any] = []

        def stalled_handler(_request: httpx.Request) -> httpx.Response:
            nonlocal stall_calls
            stall_calls += 1
            return httpx.Response(
                200,
                json={
                    "jobId": "job_stall",
                    "kind": "crawl",
                    "results": [],
                    "returnedCount": 0,
                    "totalAvailable": 10,
                    "offset": 0,
                    "limit": 10,
                    "hasMore": True,
                    "nextOffset": 0,
                    "truncatedReason": "deadline_exceeded",
                    "skippedItems": [{"id": "pg_big", "reason": "too_large"}],
                },
            )

        with Unsouped(
            api_key="usp_live_stall",
            base_url="https://api.unsouped.test",
            transport=httpx.MockTransport(stalled_handler),
            retry_base_delay=0.001,
            retry_max_delay=0.005,
        ) as stall_client:
            with pytest.raises(UnsoupedError) as stall_err:
                stall_client.get_all_crawl_results(
                    "job_stall",
                    on_skipped=lambda items: skipped_seen.extend(items),
                )
            assert stall_err.value.code == "RESULTS_PAGINATION_STALLED"
            assert stall_err.value.retryable is True
            assert stall_calls == 3
            assert len(skipped_seen) == 3

        # 3. Non-retryable 429 must NOT retry
        state["requests"].clear()
        state["failures"].append(
            {
                "status": 429,
                "code": "OAUTH_CLIENT_SPEND_LIMIT_EXCEEDED",
                "message": "Spend limit hit",
                "retryable": False,
                "retry_after": 60,
            }
        )
        with pytest.raises(UnsoupedRateLimitError) as nr_err:
            client.scrape(url="https://example.com")
        assert nr_err.value.retryable is False
        assert len(state["requests"]) == 1

        # 4. 409 IDEMPOTENCY_IN_FLIGHT with retryable=True retries with same Idempotency-Key
        state["requests"].clear()
        state["failures"].append(
            {
                "status": 409,
                "code": "IDEMPOTENCY_IN_FLIGHT",
                "message": "In flight",
                "retryable": True,
                "retry_after": 0,
            }
        )
        ok_after_409 = client.scrape(url="https://example.com")
        assert ok_after_409.status == "unlocked"
        assert len(state["requests"]) == 2
        assert state["requests"][0]["idempotency_key"] == state["requests"][1]["idempotency_key"]

        # 5. Paginated get_all_crawl_results / get_all_batch_results
        crawl = client.crawl_and_wait(url="https://example.com", poll_interval=0.005)
        crawl_results = client.get_all_crawl_results(crawl.job_id, limit=1)
        assert len(crawl_results) == 2
        assert crawl_results[0].markdown == "# Artifact 1"

        batch = client.batch_and_wait(
            urls=["https://example.com/1", "https://example.com/2"],
            poll_interval=0.005,
        )
        batch_results = client.get_all_batch_results(batch.job_id, limit=1)
        assert len(batch_results) == 2
        assert batch_results[1].markdown == "# Batch Artifact 1"

        # 6. serp_tier and crawl path filters serialize properly
        client.search(query="eu ai act", serp_tier="eu_dpa", resolve_redirect_links=True)
        search_body = json.loads(state["requests"][-1]["body"])
        assert search_body["serpTier"] == "eu_dpa"
        assert search_body["resolveRedirectLinks"] is True

        client.crawl(
            url="https://example.com",
            include_paths=["/docs"],
            exclude_paths=["/blog"],
            include_subdomains=True,
        )
        crawl_body = json.loads(state["requests"][-1]["body"])
        assert crawl_body["includePaths"] == ["/docs"]
        assert crawl_body["excludePaths"] == ["/blog"]
        assert crawl_body["includeSubdomains"] is True
