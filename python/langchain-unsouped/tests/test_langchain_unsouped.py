"""Tests for langchain-unsouped loader and tools aligned with frozen OpenAPI 3.1."""

from __future__ import annotations

import json

import httpx
import pytest

from unsouped import SANDBOX_URLS, AsyncUnsouped, Unsouped
from langchain_unsouped import (
    UnsoupedLoader,
    UnsoupedMapTool,
    UnsoupedScrapeTool,
    UnsoupedSearchTool,
)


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
                        "id": "req_lc_blk",
                        "status": "failed",
                        "retryable": True,
                        "billing": {"creditsCharged": 0},
                        "failure": {
                            "code": "TARGET_BLOCKED",
                            "failedBy": "target",
                            "message": "Anti-bot block",
                            "retryable": True,
                        },
                    },
                    headers={"X-Unsouped-Reject-Code": "TARGET_BLOCKED", "X-Unsouped-Credits-Charged": "0"},
                )
            if "/tdm-opt-out" in url:
                return httpx.Response(
                    422,
                    json={
                        "id": "req_lc_tdm",
                        "status": "failed",
                        "retryable": False,
                        "billing": {"creditsCharged": 0},
                        "failure": {
                            "code": "TDM_OPT_OUT_BLOCKED",
                            "failedBy": "caller",
                            "message": "TDM opt-out respected (0 cr)",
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
                    "id": "req_lc_1",
                    "status": "unlocked",
                    "data": {
                        "url": url,
                        "finalUrl": url,
                        "targetStatus": 200,
                        "title": "Mock Doc",
                        "markdown": f"# Doc for {url}",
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
                        "latencyMs": 12,
                        "tiersAttempted": ["T1"],
                    },
                },
                headers={
                    "X-Unsouped-Request-Id": "req_lc_1",
                    "X-Unsouped-Region": "eu-de-fsn1",
                    "X-Unsouped-Tier": "T1",
                    "X-Unsouped-Boundary": "eu-strict",
                    "X-Unsouped-Retention": "tenant-cache-24h",
                    "X-Unsouped-Credits-Charged": "1",
                },
            )

        if path == "/v1/map":
            urls = [body["url"], f"{body['url']}/guide"]
            return httpx.Response(
                200,
                json={
                    "id": "req_lc_2",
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
                headers={"X-Unsouped-Request-Id": "req_lc_2", "X-Unsouped-Boundary": "eu-strict"},
            )

        if path == "/v1/search":
            return httpx.Response(
                200,
                json={
                    "id": "req_lc_3",
                    "status": "completed",
                    "data": {
                        "query": body["query"],
                        "results": [
                            {
                                "position": 1,
                                "title": "Result 1",
                                "url": "https://example.eu/1",
                                "snippet": "Snippet",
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
                headers={"X-Unsouped-Request-Id": "req_lc_3"},
            )

        if path == "/v1/crawl":
            return httpx.Response(
                202,
                json={
                    "id": "req_lc_c1",
                    "jobId": "crawl_lc_1",
                    "status": "queued",
                    "seedUrl": body["url"],
                    "zdr": False,
                    "retention": "artifact-7d",
                    "createdAt": "2026-12-18T11:00:00.000Z",
                    "billing": {"creditsCharged": 0, "creditsRemaining": 1000},
                },
            )

        if path == "/v1/crawl/crawl_lc_1":
            return httpx.Response(
                200,
                json={
                    "id": "req_lc_c2",
                    "jobId": "crawl_lc_1",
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
                            "url": "https://example.com/a",
                            "depth": 0,
                            "status": "unlocked",
                            "tier": "T1",
                            "statusCode": 200,
                            "rejectCode": None,
                            "creditsCharged": 1,
                        },
                        {
                            "id": "p2",
                            "url": "https://example.com/b",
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

        if path == "/v1/crawl/crawl_lc_1/results":
            return httpx.Response(
                200,
                json={
                    "id": "req_lc_c3",
                    "jobId": "crawl_lc_1",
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
                            "jobId": "crawl_lc_1",
                            "pageId": "p1",
                            "url": "https://example.com/a",
                            "finalUrl": "https://example.com/a",
                            "depth": 0,
                            "tier": "T1",
                            "statusCode": 200,
                            "creditsCharged": 1,
                            "markdown": "# Doc for https://example.com/a",
                            "fetchedAt": "2026-12-18T11:01:00.000Z",
                        },
                        {
                            "kind": "crawl",
                            "jobId": "crawl_lc_1",
                            "pageId": "p2",
                            "url": "https://example.com/b",
                            "finalUrl": "https://example.com/b",
                            "depth": 1,
                            "tier": "T1",
                            "statusCode": 200,
                            "creditsCharged": 1,
                            "markdown": "# Doc for https://example.com/b",
                            "fetchedAt": "2026-12-18T11:01:00.000Z",
                        },
                    ],
                },
            )

        return httpx.Response(404)

    return httpx.MockTransport(handler)


def test_loader_scrape_crawl_map_and_424_422_blocks() -> None:
    client = Unsouped(
        api_key="usp_live_lc", base_url="https://api.unsouped.test", transport=_mock_transport()
    )

    docs = UnsoupedLoader(url="https://example.com", mode="scrape", client=client).load()
    assert len(docs) == 1
    assert docs[0].page_content == "# Doc for https://example.com"
    assert docs[0].metadata["tier"] == "T1"
    assert docs[0].metadata["boundary"] == "eu-strict"

    crawl_docs = UnsoupedLoader(
        url="https://example.com", mode="crawl", client=client, poll_interval=0.001
    ).load()
    assert len(crawl_docs) == 2
    assert crawl_docs[0].page_content == "# Doc for https://example.com/a"

    map_docs = UnsoupedLoader(url="https://example.com", mode="map", client=client).load()
    assert len(map_docs) == 2

    # 424 TARGET_BLOCKED caught when continue_on_block=True
    assert (
        UnsoupedLoader(
            url=SANDBOX_URLS["BLOCKED"],
            mode="scrape",
            client=client,
            continue_on_block=True,
        ).load()
        == []
    )

    # 422 TDM_OPT_OUT_BLOCKED also caught when continue_on_block=True
    assert (
        UnsoupedLoader(
            url="https://example.com/tdm-opt-out",
            mode="scrape",
            compliance_mode="strict-eu",
            client=client,
            continue_on_block=True,
        ).load()
        == []
    )
    client.close()


@pytest.mark.asyncio
async def test_tools_sync_and_async() -> None:
    sync_client = Unsouped(
        api_key="usp_live_lc", base_url="https://api.unsouped.test", transport=_mock_transport()
    )
    async_client = AsyncUnsouped(
        api_key="usp_live_lc", base_url="https://api.unsouped.test", transport=_mock_transport()
    )

    scrape_tool = UnsoupedScrapeTool(client=sync_client, async_client=async_client)
    assert scrape_tool.invoke({"url": "https://example.com"}) == "# Doc for https://example.com"
    blocked_msg = await scrape_tool.ainvoke({"url": SANDBOX_URLS["BLOCKED"]})
    assert "TARGET_BLOCKED" in blocked_msg
    assert "0 credits charged" in blocked_msg

    search_tool = UnsoupedSearchTool(client=sync_client, async_client=async_client)
    search_items = json.loads(await search_tool.ainvoke({"query": "unsouped"}))
    assert search_items[0]["url"] == "https://example.eu/1"

    map_tool = UnsoupedMapTool(client=sync_client, async_client=async_client)
    urls = json.loads(map_tool.invoke({"url": "https://example.com"}))
    assert len(urls) == 2

    sync_client.close()
    await async_client.aclose()
