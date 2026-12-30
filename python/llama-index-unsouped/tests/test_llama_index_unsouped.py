"""Tests for llama-index-unsouped reader and tool spec aligned with frozen OpenAPI 3.1."""

from __future__ import annotations

import hashlib
import json

import httpx
import pytest

from unsouped import SANDBOX_URLS, AsyncUnsouped, Unsouped
from llama_index_unsouped import UnsoupedReader, UnsoupedToolSpec


def _mock_transport() -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        body = json.loads(request.content.decode("utf-8")) if request.content else {}

        if path == "/v1/scrape":
            url = body["url"]
            if url == SANDBOX_URLS["BLOCKED"]:
                return httpx.Response(
                    424,
                    json={
                        "id": "req_li_blk",
                        "status": "failed",
                        "retryable": True,
                        "billing": {"creditsCharged": 0},
                        "failure": {
                            "code": "TARGET_BLOCKED",
                            "failedBy": "target",
                            "message": "WAF blocked",
                            "retryable": True,
                        },
                    },
                    headers={"X-Unsouped-Reject-Code": "TARGET_BLOCKED", "X-Unsouped-Credits-Charged": "0"},
                )
            if "/tdm-opt-out" in url:
                return httpx.Response(
                    422,
                    json={
                        "id": "req_li_tdm",
                        "status": "failed",
                        "retryable": False,
                        "billing": {"creditsCharged": 0},
                        "failure": {
                            "code": "TDM_OPT_OUT_BLOCKED",
                            "failedBy": "caller",
                            "message": "TDM opt-out blocked (0 cr)",
                            "retryable": False,
                        },
                    },
                    headers={
                        "X-Unsouped-Reject-Code": "TDM_OPT_OUT_BLOCKED",
                        "X-Unsouped-Credits-Charged": "0",
                    },
                )
            return httpx.Response(
                200,
                json={
                    "id": "req_li_1",
                    "status": "unlocked",
                    "data": {
                        "url": url,
                        "finalUrl": url,
                        "targetStatus": 200,
                        "title": "Llama Mock",
                        "markdown": f"# Llama Doc {url}",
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
                        "latencyMs": 10,
                        "tiersAttempted": ["T1"],
                    },
                },
                headers={
                    "X-Unsouped-Request-Id": "req_li_1",
                    "X-Unsouped-Tier": "T1",
                    "X-Unsouped-Region": "eu-de-fsn1",
                    "X-Unsouped-Boundary": "eu-strict",
                    "X-Unsouped-Credits-Charged": "1",
                },
            )

        if path == "/v1/parse":
            if body.get("url") == SANDBOX_URLS["SCANNED_PDF"]:
                return httpx.Response(
                    422,
                    json={
                        "id": "req_li_scan",
                        "status": "failed",
                        "retryable": False,
                        "billing": {"creditsCharged": 0},
                        "failure": {
                            "code": "SCANNED_PDF_NO_OCR",
                            "failedBy": "caller",
                            "message": "Scanned PDF (0 cr)",
                            "retryable": False,
                        },
                    },
                    headers={
                        "X-Unsouped-Reject-Code": "SCANNED_PDF_NO_OCR",
                        "X-Unsouped-Credits-Charged": "0",
                    },
                )
            md = "# Parsed PDF"
            return httpx.Response(
                200,
                json={
                    "id": "req_li_p",
                    "status": "parsed",
                    "data": {"kind": "pdf", "pageCount": 4, "sizeBytes": 1024, "markdown": md},
                    "metadata": {
                        "sandbox": False,
                        "zdr": False,
                        "retention": "tenant-cache-24h",
                        "responseSha256": hashlib.sha256(md.encode()).hexdigest(),
                    },
                    "billing": {"creditsCharged": 1, "creditsRemaining": 999},
                },
            )

        if path == "/v1/map":
            urls = [body["url"], f"{body['url']}/api"]
            return httpx.Response(
                200,
                json={
                    "id": "req_li_m",
                    "status": "completed",
                    "data": {
                        "url": body["url"],
                        "discovery": "sitemap",
                        "urls": urls,
                        "totalUrls": len(urls),
                    },
                    "metadata": {
                        "sandbox": False,
                        "boundary": "eu-strict",
                        "serpUsed": False,
                        "warnings": [],
                    },
                    "billing": {"creditsCharged": 1, "creditsRemaining": 999},
                },
            )

        if path == "/v1/search":
            return httpx.Response(
                200,
                json={
                    "id": "req_li_s",
                    "status": "completed",
                    "data": {
                        "query": body["query"],
                        "results": [
                            {
                                "position": 1,
                                "title": "Llama Guide",
                                "url": "https://example.eu/llama",
                                "snippet": "Guide",
                            }
                        ],
                        "totalResults": 1,
                    },
                    "metadata": {
                        "sandbox": False,
                        "boundary": "external-serp-query",
                        "provider": "serper",
                        "failoverTriggered": False,
                        "warnings": [],
                    },
                    "billing": {
                        "creditsCharged": 2,
                        "creditsRemaining": 998,
                        "breakdown": {"search": 2, "scrapeResults": 0},
                    },
                },
            )

        if path == "/v1/estimate":
            return httpx.Response(
                200,
                json={
                    "id": "req_li_e",
                    "domain": "example.com",
                    "pathBucket": "root",
                    "tierHint": "T1",
                    "wafFamily": "none",
                    "confidenceBand": "high",
                    "chronicallyBlocked": False,
                    "creditRange": {"min": 1, "max": 3, "addons": 0, "totalMin": 1, "totalMax": 3},
                },
            )

        if path == "/v1/crawl":
            return httpx.Response(
                202,
                json={
                    "id": "req_li_c1",
                    "jobId": "crawl_li_1",
                    "status": "queued",
                    "seedUrl": body["url"],
                    "zdr": False,
                    "retention": "artifact-7d",
                    "createdAt": "2026-12-18T11:00:00.000Z",
                    "billing": {"creditsCharged": 0, "creditsRemaining": 1000},
                },
            )

        if path == "/v1/crawl/crawl_li_1":
            return httpx.Response(
                200,
                json={
                    "id": "req_li_c2",
                    "jobId": "crawl_li_1",
                    "status": "completed",
                    "seedUrl": "https://example.com",
                    "zdr": False,
                    "retention": "artifact-7d",
                    "pagesDiscovered": 2,
                    "pagesCompleted": 2,
                    "pagesFailed": 0,
                    "creditsSpent": 2,
                    "pausedAt": None,
                    "resumeDeadlineAt": None,
                    "createdAt": "2026-12-18T11:00:00.000Z",
                    "updatedAt": "2026-12-18T11:01:00.000Z",
                    "completedAt": "2026-12-18T11:01:00.000Z",
                    "zdrMetadataOnly": False,
                    "pages": [
                        {
                            "id": "p1",
                            "url": "https://example.com/1",
                            "depth": 0,
                            "status": "unlocked",
                            "tier": "T1",
                            "statusCode": 200,
                            "rejectCode": None,
                            "creditsCharged": 1,
                        },
                        {
                            "id": "p2",
                            "url": "https://example.com/2",
                            "depth": 1,
                            "status": "unlocked",
                            "tier": "T1",
                            "statusCode": 200,
                            "rejectCode": None,
                            "creditsCharged": 1,
                        },
                    ],
                },
            )

        if path == "/v1/crawl/crawl_li_1/results":
            return httpx.Response(
                200,
                json={
                    "id": "req_li_c3",
                    "jobId": "crawl_li_1",
                    "kind": "crawl",
                    "totalAvailable": 2,
                    "returnedCount": 2,
                    "skippedCount": 0,
                    "skippedItems": [],
                    "hasMore": False,
                    "nextOffset": None,
                    "truncated": False,
                    "truncatedReason": None,
                    "results": [
                        {
                            "kind": "crawl",
                            "jobId": "crawl_li_1",
                            "pageId": "p1",
                            "url": "https://example.com/1",
                            "finalUrl": "https://example.com/1",
                            "depth": 0,
                            "tier": "T1",
                            "statusCode": 200,
                            "creditsCharged": 1,
                            "markdown": "# Llama Doc https://example.com/1",
                            "fetchedAt": "2026-12-18T11:01:00.000Z",
                        },
                        {
                            "kind": "crawl",
                            "jobId": "crawl_li_1",
                            "pageId": "p2",
                            "url": "https://example.com/2",
                            "finalUrl": "https://example.com/2",
                            "depth": 1,
                            "tier": "T1",
                            "statusCode": 200,
                            "creditsCharged": 1,
                            "markdown": "# Llama Doc https://example.com/2",
                            "fetchedAt": "2026-12-18T11:01:00.000Z",
                        },
                    ],
                },
            )

        return httpx.Response(404)

    return httpx.MockTransport(handler)


@pytest.mark.asyncio
async def test_reader_sync_and_async_with_424_and_422_continue_on_block() -> None:
    client = Unsouped(
        api_key="usp_live_li", base_url="https://api.unsouped.test", transport=_mock_transport()
    )
    async_client = AsyncUnsouped(
        api_key="usp_live_li", base_url="https://api.unsouped.test", transport=_mock_transport()
    )

    reader = UnsoupedReader(client=client, async_client=async_client, poll_interval=0.001)
    docs = reader.load_data("https://example.com")
    assert len(docs) == 1
    assert docs[0].text == "# Llama Doc https://example.com"
    assert docs[0].metadata["tier"] == "T1"

    crawl_docs = await reader.aload_data("https://example.com", mode="crawl")
    assert len(crawl_docs) == 2
    assert crawl_docs[0].text == "# Llama Doc https://example.com/1"

    tolerant = UnsoupedReader(client=client, continue_on_block=True)
    assert tolerant.load_data(SANDBOX_URLS["BLOCKED"]) == []
    assert tolerant.load_data("https://example.com/tdm-opt-out") == []

    client.close()
    await async_client.aclose()


def test_tool_spec() -> None:
    client = Unsouped(
        api_key="usp_live_li", base_url="https://api.unsouped.test", transport=_mock_transport()
    )
    spec = UnsoupedToolSpec(client=client)
    tool_list = spec.to_tool_list()
    assert len(tool_list) == 5

    assert spec.scrape("https://example.com") == "# Llama Doc https://example.com"
    blocked = spec.scrape(SANDBOX_URLS["BLOCKED"])
    assert "TARGET_BLOCKED" in blocked and "0 credits charged" in blocked

    scanned = spec.parse(SANDBOX_URLS["SCANNED_PDF"])
    assert "SCANNED_PDF_NO_OCR" in scanned and "0 credits charged" in scanned

    assert json.loads(spec.map("https://example.com"))[1] == "https://example.com/api"
    assert json.loads(spec.search("unsouped"))[0]["url"] == "https://example.eu/llama"
    assert json.loads(spec.estimate("https://example.com"))["tier_hint"] == "T1"
    client.close()
