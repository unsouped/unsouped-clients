"""Asynchronous httpx client for Unsouped API v1."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
import os
from pathlib import Path
import time
from typing import Any, BinaryIO, TypeVar
from urllib.parse import quote

import httpx
from pydantic import BaseModel

from .client import (
    _build_list_query,
    _build_multipart_parse,
    _compute_backoff,
    _dump_request,
    _generate_idempotency_key,
    _parse_json_body,
    _resolve_request,
)
from .constants import (
    DEFAULT_BASE_URL,
    HEADER_IDEMPOTENCY_KEY,
    SDK_VERSION,
    TERMINAL_OR_PAUSED_STATUSES,
    ComplianceMode,
    ParseMode,
)
from .errors import (
    UnsoupedError,
    UnsoupedTimeoutError,
    create_error_from_response,
    is_retryable_error,
)
from .models import (
    AsyncJobCancelResponse,
    AsyncJobResultItem,
    AsyncJobResultsResponse,
    AsyncJobSkippedArtifact,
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
    MapRequest,
    MapResponse,
    ParseRequest,
    ParseResponse,
    PricesResponse,
    ScrapeRequest,
    ScrapeResponse,
    SearchRequest,
    SearchResponse,
)
from .telemetry import parse_telemetry_headers

TModel = TypeVar("TModel", bound=BaseModel)


class AsyncUnsouped:
    """Asynchronous Unsouped v1 API client built on httpx.AsyncClient + Pydantic v2."""

    def __init__(
        self,
        api_key: str | None = None,
        *,
        base_url: str | None = None,
        timeout: float = 245.0,
        max_retries: int = 2,
        retry_base_delay: float = 0.4,
        retry_max_delay: float = 10.0,
        default_headers: dict[str, str] | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.api_key = api_key if api_key is not None else os.environ.get("UNSOUPED_API_KEY")
        raw_base = base_url or os.environ.get("UNSOUPED_BASE_URL") or DEFAULT_BASE_URL
        self.base_url = raw_base.rstrip("/")
        self.timeout = timeout
        self.max_retries = max_retries
        self.retry_base_delay = retry_base_delay
        self.retry_max_delay = retry_max_delay
        self._default_headers = dict(default_headers or {})
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(
            base_url=self.base_url,
            timeout=timeout,
            transport=transport,
        )

    @property
    def is_sandbox(self) -> bool:
        return bool(self.api_key and self.api_key.startswith("usp_test_"))

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def __aenter__(self) -> AsyncUnsouped:
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.aclose()

    async def scrape(
        self,
        request: ScrapeRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        max_retries: int | None = None,
        **kwargs: Any,
    ) -> ScrapeResponse:
        req = _resolve_request(request, ScrapeRequest, kwargs)
        return await self._request(
            "POST",
            "/v1/scrape",
            ScrapeResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
            max_retries=max_retries,
        )

    async def batch(
        self,
        request: BatchRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        max_retries: int | None = None,
        **kwargs: Any,
    ) -> BatchCreatedResponse:
        req = _resolve_request(request, BatchRequest, kwargs)
        return await self._request(
            "POST",
            "/v1/batch",
            BatchCreatedResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
            max_retries=max_retries,
        )

    async def get_batch(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int | None = None,
    ) -> BatchStatusResponse:
        qs = _build_list_query(limit=limit, offset=offset)
        return await self._request(
            "GET",
            f"/v1/batch/{quote(job_id, safe='')}{qs}",
            BatchStatusResponse,
            mutating=False,
        )

    async def get_batch_results(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int | None = None,
    ) -> AsyncJobResultsResponse:
        qs = _build_list_query(limit=limit, offset=offset, extra={"format": "json"})
        return await self._request(
            "GET",
            f"/v1/batch/{quote(job_id, safe='')}/results{qs}",
            AsyncJobResultsResponse,
            mutating=False,
        )

    async def get_all_batch_results(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int = 0,
        on_skipped: Callable[[list[AsyncJobSkippedArtifact]], None] | None = None,
    ) -> list[AsyncJobResultItem]:
        return await self._collect_all_results(
            lambda current_offset: self.get_batch_results(
                job_id, limit=limit, offset=current_offset
            ),
            offset=offset,
            on_skipped=on_skipped,
        )

    async def cancel_batch(
        self,
        job_id: str,
        *,
        idempotency_key: str | None | bool = None,
    ) -> AsyncJobCancelResponse:
        return await self._request(
            "DELETE",
            f"/v1/batch/{quote(job_id, safe='')}",
            AsyncJobCancelResponse,
            mutating=True,
            idempotency_key=idempotency_key,
        )

    async def resume_batch(
        self,
        job_id: str,
        *,
        idempotency_key: str | None | bool = None,
    ) -> BatchCreatedResponse:
        return await self._request(
            "POST",
            f"/v1/batch/{quote(job_id, safe='')}/resume",
            BatchCreatedResponse,
            json_body={},
            mutating=True,
            idempotency_key=idempotency_key,
        )

    async def wait_for_batch(
        self,
        job_id: str,
        *,
        poll_interval: float = 1.5,
        timeout: float = 300.0,
        limit: int | None = None,
        offset: int | None = None,
    ) -> BatchStatusResponse:
        deadline = time.monotonic() + timeout
        while True:
            status = await self.get_batch(job_id, limit=limit, offset=offset)
            if status.status in TERMINAL_OR_PAUSED_STATUSES:
                return status
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise UnsoupedTimeoutError(
                    f"Timed out after {timeout}s waiting for batch job {job_id} (last status: {status.status})",
                    code="CLIENT_TIMEOUT",
                    retryable=True,
                )
            await asyncio.sleep(min(poll_interval, remaining))

    async def batch_and_wait(
        self,
        request: BatchRequest | None = None,
        *,
        poll_interval: float = 1.5,
        timeout: float = 300.0,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> BatchStatusResponse:
        created = await self.batch(request, idempotency_key=idempotency_key, **kwargs)
        return await self.wait_for_batch(
            created.job_id, poll_interval=poll_interval, timeout=timeout
        )

    async def map(
        self,
        request: MapRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> MapResponse:
        req = _resolve_request(request, MapRequest, kwargs)
        return await self._request(
            "POST",
            "/v1/map",
            MapResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    async def crawl(
        self,
        request: CrawlRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> CrawlCreatedResponse:
        req = _resolve_request(request, CrawlRequest, kwargs)
        return await self._request(
            "POST",
            "/v1/crawl",
            CrawlCreatedResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    async def get_crawl(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int | None = None,
    ) -> CrawlStatusResponse:
        qs = _build_list_query(limit=limit, offset=offset)
        return await self._request(
            "GET",
            f"/v1/crawl/{quote(job_id, safe='')}{qs}",
            CrawlStatusResponse,
            mutating=False,
        )

    async def get_crawl_results(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int | None = None,
    ) -> AsyncJobResultsResponse:
        qs = _build_list_query(limit=limit, offset=offset, extra={"format": "json"})
        return await self._request(
            "GET",
            f"/v1/crawl/{quote(job_id, safe='')}/results{qs}",
            AsyncJobResultsResponse,
            mutating=False,
        )

    async def get_all_crawl_results(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int = 0,
        on_skipped: Callable[[list[AsyncJobSkippedArtifact]], None] | None = None,
    ) -> list[AsyncJobResultItem]:
        return await self._collect_all_results(
            lambda current_offset: self.get_crawl_results(
                job_id, limit=limit, offset=current_offset
            ),
            offset=offset,
            on_skipped=on_skipped,
        )

    async def _collect_all_results(
        self,
        fetch_page: Callable[[int], Awaitable[AsyncJobResultsResponse]],
        *,
        offset: int = 0,
        on_skipped: Callable[[list[AsyncJobSkippedArtifact]], None] | None = None,
    ) -> list[AsyncJobResultItem]:
        collected: list[AsyncJobResultItem] = []
        current_offset = offset
        stalled_attempts = 0
        max_stalled_retries = 2

        while True:
            page = await fetch_page(current_offset)
            if page.skipped_items and on_skipped is not None:
                on_skipped(page.skipped_items)
            collected.extend(page.results)
            if not page.has_more:
                break
            if page.next_offset is None or page.next_offset <= current_offset:
                if stalled_attempts < max_stalled_retries:
                    stalled_attempts += 1
                    await asyncio.sleep(
                        min(self.retry_base_delay * stalled_attempts, self.retry_max_delay)
                    )
                    continue
                raise UnsoupedError(
                    f"Results pagination stalled at offset {current_offset} with has_more=True ({len(collected)} items collected so far).",
                    status=503,
                    code="RESULTS_PAGINATION_STALLED",
                    retryable=True,
                    telemetry=page.telemetry,
                )
            stalled_attempts = 0
            current_offset = page.next_offset
        return collected

    async def cancel_crawl(
        self,
        job_id: str,
        *,
        idempotency_key: str | None | bool = None,
    ) -> AsyncJobCancelResponse:
        return await self._request(
            "DELETE",
            f"/v1/crawl/{quote(job_id, safe='')}",
            AsyncJobCancelResponse,
            mutating=True,
            idempotency_key=idempotency_key,
        )

    async def resume_crawl(
        self,
        job_id: str,
        *,
        idempotency_key: str | None | bool = None,
    ) -> CrawlCreatedResponse:
        return await self._request(
            "POST",
            f"/v1/crawl/{quote(job_id, safe='')}/resume",
            CrawlCreatedResponse,
            json_body={},
            mutating=True,
            idempotency_key=idempotency_key,
        )

    async def wait_for_crawl(
        self,
        job_id: str,
        *,
        poll_interval: float = 1.5,
        timeout: float = 300.0,
        limit: int | None = None,
        offset: int | None = None,
    ) -> CrawlStatusResponse:
        deadline = time.monotonic() + timeout
        while True:
            status = await self.get_crawl(job_id, limit=limit, offset=offset)
            if status.status in TERMINAL_OR_PAUSED_STATUSES:
                return status
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise UnsoupedTimeoutError(
                    f"Timed out after {timeout}s waiting for crawl job {job_id} (last status: {status.status})",
                    code="CLIENT_TIMEOUT",
                    retryable=True,
                )
            await asyncio.sleep(min(poll_interval, remaining))

    async def crawl_and_wait(
        self,
        request: CrawlRequest | None = None,
        *,
        poll_interval: float = 1.5,
        timeout: float = 300.0,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> CrawlStatusResponse:
        created = await self.crawl(request, idempotency_key=idempotency_key, **kwargs)
        return await self.wait_for_crawl(
            created.job_id, poll_interval=poll_interval, timeout=timeout
        )

    async def search(
        self,
        request: SearchRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> SearchResponse:
        req = _resolve_request(request, SearchRequest, kwargs)
        return await self._request(
            "POST",
            "/v1/search",
            SearchResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    async def parse(
        self,
        request: ParseRequest | None = None,
        *,
        url: str | None = None,
        file: bytes | Path | BinaryIO | None = None,
        filename: str | None = None,
        content_type: str | None = None,
        mode: ParseMode | None = None,
        max_credits: int | None = None,
        country: str | None = None,
        compliance_mode: ComplianceMode | None = None,
        respect_robots: bool | None = None,
        zdr: bool | None = None,
        strict_eu_only: bool | None = None,
        idempotency_key: str | None | bool = None,
    ) -> ParseResponse:
        extra_opts = {
            k: v
            for k, v in {
                "url": url,
                "file": file,
                "filename": filename,
                "content_type": content_type,
                "mode": mode,
                "max_credits": max_credits,
                "country": country,
                "compliance_mode": compliance_mode,
                "respect_robots": respect_robots,
                "zdr": zdr,
                "strict_eu_only": strict_eu_only,
            }.items()
            if v is not None
        }
        if request is not None:
            if extra_opts:
                keys = ", ".join(sorted(extra_opts))
                raise TypeError(
                    f"Cannot pass both a ParseRequest object and keyword arguments ({keys})."
                )
            return await self._request(
                "POST",
                "/v1/parse",
                ParseResponse,
                json_body=_dump_request(request),
                mutating=True,
                idempotency_key=idempotency_key,
            )

        if file is not None:
            if url is not None:
                raise TypeError("Cannot pass both `file=...` and `url=...` to parse().")
            files, form_data = await asyncio.to_thread(
                _build_multipart_parse,
                file,
                filename,
                content_type,
                mode,
                max_credits,
                country,
                zdr,
                strict_eu_only,
                compliance_mode,
                respect_robots,
            )
            return await self._request(
                "POST",
                "/v1/parse",
                ParseResponse,
                files=files,
                form_data=form_data,
                mutating=True,
                idempotency_key=idempotency_key,
            )

        if url is None or not url.strip():
            raise ValueError("Provide either `url=...`, `file=...`, or a `ParseRequest`.")

        req = ParseRequest(
            url=url,
            mode=mode,
            max_credits=max_credits,
            country=country,
            compliance_mode=compliance_mode,
            respect_robots=respect_robots,
            zdr=zdr,
            strict_eu_only=strict_eu_only,
        )
        return await self._request(
            "POST",
            "/v1/parse",
            ParseResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    async def prices(self) -> PricesResponse:
        return await self._request(
            "GET",
            "/v1/prices",
            PricesResponse,
            require_auth=False,
            mutating=False,
        )

    async def estimate(
        self,
        request: EstimateRequest | None = None,
        **kwargs: Any,
    ) -> EstimateResponse:
        req = _resolve_request(request, EstimateRequest, kwargs)
        return await self._request(
            "POST",
            "/v1/estimate",
            EstimateResponse,
            json_body=_dump_request(req),
            mutating=False,
        )

    async def dispute(
        self,
        request: DisputeRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> DisputeResponse:
        req = _resolve_request(request, DisputeRequest, kwargs)
        return await self._request(
            "POST",
            "/v1/disputes",
            DisputeResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    async def _request(
        self,
        method: str,
        path: str,
        response_model: type[TModel],
        *,
        json_body: dict[str, Any] | None = None,
        files: dict[str, Any] | None = None,
        form_data: dict[str, str] | None = None,
        require_auth: bool = True,
        mutating: bool = False,
        idempotency_key: str | None | bool = None,
        max_retries: int | None = None,
    ) -> TModel:
        retries = self.max_retries if max_retries is None else max_retries

        resolved_idem: str | None
        if idempotency_key is False:
            resolved_idem = None
        elif isinstance(idempotency_key, str):
            resolved_idem = idempotency_key
        elif mutating:
            resolved_idem = _generate_idempotency_key()
        else:
            resolved_idem = None

        headers: dict[str, str] = {
            "Accept": "application/json",
            "User-Agent": f"unsouped-sdk-python/{SDK_VERSION}",
            **self._default_headers,
        }
        if self.api_key and require_auth:
            headers["Authorization"] = f"Bearer {self.api_key}"
        if resolved_idem:
            headers[HEADER_IDEMPOTENCY_KEY] = resolved_idem

        attempt = 0
        while True:
            try:
                response = await self._client.request(
                    method,
                    path,
                    headers=headers,
                    json=json_body,
                    files=files,
                    data=form_data,
                )
            except httpx.TimeoutException as exc:
                if attempt < retries:
                    await asyncio.sleep(
                        _compute_backoff(attempt, self.retry_base_delay, self.retry_max_delay)
                    )
                    attempt += 1
                    continue
                raise UnsoupedTimeoutError(
                    f"Unsouped request to {method} {path} timed out",
                    code="CLIENT_TIMEOUT",
                    retryable=True,
                ) from exc
            except httpx.HTTPError as exc:
                if attempt < retries:
                    await asyncio.sleep(
                        _compute_backoff(attempt, self.retry_base_delay, self.retry_max_delay)
                    )
                    attempt += 1
                    continue
                raise UnsoupedError(
                    f"Network error calling {method} {path}: {exc}",
                    code="NETWORK_ERROR",
                    retryable=True,
                ) from exc

            telemetry = parse_telemetry_headers(response.headers)
            body = _parse_json_body(response)

            if response.is_success:
                payload = dict(body) if isinstance(body, dict) else {"data": body}
                payload["telemetry"] = telemetry
                return response_model.model_validate(payload)

            err = create_error_from_response(response.status_code, body, telemetry)
            if attempt < retries and is_retryable_error(response.status_code, err):
                retry_after = (
                    err.retry_after
                    if err.retry_after is not None
                    else telemetry.retry_after_seconds
                )
                await asyncio.sleep(
                    _compute_backoff(
                        attempt,
                        self.retry_base_delay,
                        self.retry_max_delay,
                        retry_after=retry_after,
                    )
                )
                attempt += 1
                continue
            raise err
