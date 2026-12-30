"""Synchronous httpx client for Unsouped API v1."""

from __future__ import annotations

from collections.abc import Callable
import os
from pathlib import Path
import random
import time
from typing import Any, BinaryIO, TypeVar
from urllib.parse import quote, urlencode
import uuid

import httpx
from pydantic import BaseModel

from .constants import (
    DEFAULT_BASE_URL,
    HEADER_IDEMPOTENCY_KEY,
    MAX_PARSE_BYTES,
    SDK_VERSION,
    TERMINAL_OR_PAUSED_STATUSES,
    ComplianceMode,
    ParseMode,
)
from .errors import (
    UnsoupedError,
    UnsoupedTimeoutError,
    UnsoupedValidationError,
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
from .telemetry import UnsoupedTelemetry, parse_telemetry_headers

TModel = TypeVar("TModel", bound=BaseModel)


def _generate_idempotency_key() -> str:
    return f"usp_idem_{uuid.uuid4()}"


def _compute_backoff(
    attempt: int,
    base_delay: float,
    max_delay: float,
    retry_after: int | None = None,
) -> float:
    if retry_after is not None and retry_after >= 0:
        return min(float(retry_after), max_delay)
    exponential = base_delay * (2**attempt)
    jitter = random.uniform(0.0, min(0.2, base_delay))
    return min(exponential + jitter, max_delay)


def _dump_request(model: BaseModel) -> dict[str, Any]:
    return model.model_dump(by_alias=True, exclude_none=True)


def _parse_json_body(response: httpx.Response) -> Any:
    if not response.content:
        return {}
    try:
        return response.json()
    except ValueError:
        return {"message": response.text}


def _build_list_query(
    limit: int | None = None,
    offset: int | None = None,
    extra: dict[str, str] | None = None,
) -> str:
    params: dict[str, str | int] = dict(extra or {})
    if limit is not None:
        params["limit"] = limit
    if offset is not None:
        params["offset"] = offset
    return f"?{urlencode(params)}" if params else ""


def _read_bounded_bytes(stream: BinaryIO, max_bytes: int = MAX_PARSE_BYTES) -> bytes:
    """Read at most `max_bytes` from a binary file-like object before aborting with PAYLOAD_TOO_LARGE."""
    chunks: list[bytes] = []
    total = 0
    chunk_size = 64 * 1024
    while True:
        remaining = max_bytes - total + 1
        chunk = stream.read(min(chunk_size, remaining))
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise UnsoupedValidationError(
                f"Uploaded document exceeds the maximum 25 MiB ({max_bytes} bytes) parse cap.",
                status=422,
                code="PAYLOAD_TOO_LARGE",
                retryable=False,
                telemetry=UnsoupedTelemetry(credits_charged=0),
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _resolve_request(
    request: TModel | None,
    model_cls: type[TModel],
    kwargs: dict[str, Any],
) -> TModel:
    if request is not None:
        if kwargs:
            keys = ", ".join(sorted(kwargs))
            raise TypeError(
                f"Cannot pass both a {model_cls.__name__} object and keyword arguments ({keys})."
            )
        return request
    return model_cls(**kwargs)


def _build_multipart_parse(
    file: bytes | Path | BinaryIO,
    filename: str | None,
    content_type: str | None,
    mode: ParseMode | None,
    max_credits: int | None,
    country: str | None,
    zdr: bool | None,
    strict_eu_only: bool | None,
    compliance_mode: ComplianceMode | None = None,
    respect_robots: bool | None = None,
) -> tuple[dict[str, Any], dict[str, str]]:
    if isinstance(file, str):
        raise TypeError(
            "Pass pathlib.Path(...) for local files, bytes/BinaryIO for in-memory data, or url=... for remote URLs."
        )
    if isinstance(file, Path):
        resolved_name = os.path.basename(filename or file.name)
        size = file.stat().st_size
        if size > MAX_PARSE_BYTES:
            raise UnsoupedValidationError(
                f"Document size ({size} bytes) exceeds the maximum 25 MiB ({MAX_PARSE_BYTES} bytes) parse cap.",
                status=422,
                code="PAYLOAD_TOO_LARGE",
                retryable=False,
                telemetry=UnsoupedTelemetry(credits_charged=0),
            )
        with file.open("rb") as fh:
            file_bytes = _read_bounded_bytes(fh, MAX_PARSE_BYTES)
    elif isinstance(file, bytes):
        resolved_name = os.path.basename(filename or "document.bin")
        if len(file) > MAX_PARSE_BYTES:
            raise UnsoupedValidationError(
                f"Document size ({len(file)} bytes) exceeds the maximum 25 MiB ({MAX_PARSE_BYTES} bytes) parse cap.",
                status=422,
                code="PAYLOAD_TOO_LARGE",
                retryable=False,
                telemetry=UnsoupedTelemetry(credits_charged=0),
            )
        file_bytes = file
    else:
        raw_name = filename or getattr(file, "name", "document.bin")
        resolved_name = os.path.basename(str(raw_name)) or "document.bin"
        file_bytes = _read_bounded_bytes(file, MAX_PARSE_BYTES)

    files = {"file": (resolved_name, file_bytes, content_type or "application/octet-stream")}
    data: dict[str, str] = {}
    if mode is not None:
        data["mode"] = str(mode)
    if max_credits is not None:
        data["maxCredits"] = str(max_credits)
    if country is not None:
        data["country"] = str(country)
    if compliance_mode is not None:
        data["complianceMode"] = str(compliance_mode)
    if respect_robots is not None:
        data["respectRobots"] = "true" if respect_robots else "false"
    if zdr is not None:
        data["zdr"] = "true" if zdr else "false"
    if strict_eu_only is not None:
        data["strictEuOnly"] = "true" if strict_eu_only else "false"
    return files, data


class Unsouped:
    """Synchronous Unsouped v1 API client built on httpx + Pydantic v2."""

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
        transport: httpx.BaseTransport | None = None,
        http_client: httpx.Client | None = None,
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
        self._client = http_client or httpx.Client(
            base_url=self.base_url,
            timeout=timeout,
            transport=transport,
        )

    @property
    def is_sandbox(self) -> bool:
        return bool(self.api_key and self.api_key.startswith("usp_test_"))

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def __enter__(self) -> Unsouped:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def scrape(
        self,
        request: ScrapeRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        max_retries: int | None = None,
        **kwargs: Any,
    ) -> ScrapeResponse:
        req = _resolve_request(request, ScrapeRequest, kwargs)
        return self._request(
            "POST",
            "/v1/scrape",
            ScrapeResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
            max_retries=max_retries,
        )

    def batch(
        self,
        request: BatchRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        max_retries: int | None = None,
        **kwargs: Any,
    ) -> BatchCreatedResponse:
        req = _resolve_request(request, BatchRequest, kwargs)
        return self._request(
            "POST",
            "/v1/batch",
            BatchCreatedResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
            max_retries=max_retries,
        )

    def get_batch(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int | None = None,
    ) -> BatchStatusResponse:
        qs = _build_list_query(limit=limit, offset=offset)
        return self._request(
            "GET",
            f"/v1/batch/{quote(job_id, safe='')}{qs}",
            BatchStatusResponse,
            mutating=False,
        )

    def get_batch_results(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int | None = None,
    ) -> AsyncJobResultsResponse:
        qs = _build_list_query(limit=limit, offset=offset, extra={"format": "json"})
        return self._request(
            "GET",
            f"/v1/batch/{quote(job_id, safe='')}/results{qs}",
            AsyncJobResultsResponse,
            mutating=False,
        )

    def get_all_batch_results(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int = 0,
        on_skipped: Callable[[list[AsyncJobSkippedArtifact]], None] | None = None,
    ) -> list[AsyncJobResultItem]:
        return self._collect_all_results(
            lambda current_offset: self.get_batch_results(
                job_id, limit=limit, offset=current_offset
            ),
            offset=offset,
            on_skipped=on_skipped,
        )

    def cancel_batch(
        self,
        job_id: str,
        *,
        idempotency_key: str | None | bool = None,
    ) -> AsyncJobCancelResponse:
        return self._request(
            "DELETE",
            f"/v1/batch/{quote(job_id, safe='')}",
            AsyncJobCancelResponse,
            mutating=True,
            idempotency_key=idempotency_key,
        )

    def resume_batch(
        self,
        job_id: str,
        *,
        idempotency_key: str | None | bool = None,
    ) -> BatchCreatedResponse:
        return self._request(
            "POST",
            f"/v1/batch/{quote(job_id, safe='')}/resume",
            BatchCreatedResponse,
            json_body={},
            mutating=True,
            idempotency_key=idempotency_key,
        )

    def wait_for_batch(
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
            status = self.get_batch(job_id, limit=limit, offset=offset)
            if status.status in TERMINAL_OR_PAUSED_STATUSES:
                return status
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise UnsoupedTimeoutError(
                    f"Timed out after {timeout}s waiting for batch job {job_id} (last status: {status.status})",
                    code="CLIENT_TIMEOUT",
                    retryable=True,
                )
            time.sleep(min(poll_interval, remaining))

    def batch_and_wait(
        self,
        request: BatchRequest | None = None,
        *,
        poll_interval: float = 1.5,
        timeout: float = 300.0,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> BatchStatusResponse:
        created = self.batch(request, idempotency_key=idempotency_key, **kwargs)
        return self.wait_for_batch(created.job_id, poll_interval=poll_interval, timeout=timeout)

    def map(
        self,
        request: MapRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> MapResponse:
        req = _resolve_request(request, MapRequest, kwargs)
        return self._request(
            "POST",
            "/v1/map",
            MapResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    def crawl(
        self,
        request: CrawlRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> CrawlCreatedResponse:
        req = _resolve_request(request, CrawlRequest, kwargs)
        return self._request(
            "POST",
            "/v1/crawl",
            CrawlCreatedResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    def get_crawl(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int | None = None,
    ) -> CrawlStatusResponse:
        qs = _build_list_query(limit=limit, offset=offset)
        return self._request(
            "GET",
            f"/v1/crawl/{quote(job_id, safe='')}{qs}",
            CrawlStatusResponse,
            mutating=False,
        )

    def get_crawl_results(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int | None = None,
    ) -> AsyncJobResultsResponse:
        qs = _build_list_query(limit=limit, offset=offset, extra={"format": "json"})
        return self._request(
            "GET",
            f"/v1/crawl/{quote(job_id, safe='')}/results{qs}",
            AsyncJobResultsResponse,
            mutating=False,
        )

    def get_all_crawl_results(
        self,
        job_id: str,
        *,
        limit: int | None = None,
        offset: int = 0,
        on_skipped: Callable[[list[AsyncJobSkippedArtifact]], None] | None = None,
    ) -> list[AsyncJobResultItem]:
        return self._collect_all_results(
            lambda current_offset: self.get_crawl_results(
                job_id, limit=limit, offset=current_offset
            ),
            offset=offset,
            on_skipped=on_skipped,
        )

    def _collect_all_results(
        self,
        fetch_page: Callable[[int], AsyncJobResultsResponse],
        *,
        offset: int = 0,
        on_skipped: Callable[[list[AsyncJobSkippedArtifact]], None] | None = None,
    ) -> list[AsyncJobResultItem]:
        collected: list[AsyncJobResultItem] = []
        current_offset = offset
        stalled_attempts = 0
        max_stalled_retries = 2

        while True:
            page = fetch_page(current_offset)
            if page.skipped_items and on_skipped is not None:
                on_skipped(page.skipped_items)
            collected.extend(page.results)
            if not page.has_more:
                break
            if page.next_offset is None or page.next_offset <= current_offset:
                if stalled_attempts < max_stalled_retries:
                    stalled_attempts += 1
                    time.sleep(min(self.retry_base_delay * stalled_attempts, self.retry_max_delay))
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

    def cancel_crawl(
        self,
        job_id: str,
        *,
        idempotency_key: str | None | bool = None,
    ) -> AsyncJobCancelResponse:
        return self._request(
            "DELETE",
            f"/v1/crawl/{quote(job_id, safe='')}",
            AsyncJobCancelResponse,
            mutating=True,
            idempotency_key=idempotency_key,
        )

    def resume_crawl(
        self,
        job_id: str,
        *,
        idempotency_key: str | None | bool = None,
    ) -> CrawlCreatedResponse:
        return self._request(
            "POST",
            f"/v1/crawl/{quote(job_id, safe='')}/resume",
            CrawlCreatedResponse,
            json_body={},
            mutating=True,
            idempotency_key=idempotency_key,
        )

    def wait_for_crawl(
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
            status = self.get_crawl(job_id, limit=limit, offset=offset)
            if status.status in TERMINAL_OR_PAUSED_STATUSES:
                return status
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise UnsoupedTimeoutError(
                    f"Timed out after {timeout}s waiting for crawl job {job_id} (last status: {status.status})",
                    code="CLIENT_TIMEOUT",
                    retryable=True,
                )
            time.sleep(min(poll_interval, remaining))

    def crawl_and_wait(
        self,
        request: CrawlRequest | None = None,
        *,
        poll_interval: float = 1.5,
        timeout: float = 300.0,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> CrawlStatusResponse:
        created = self.crawl(request, idempotency_key=idempotency_key, **kwargs)
        return self.wait_for_crawl(created.job_id, poll_interval=poll_interval, timeout=timeout)

    def search(
        self,
        request: SearchRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> SearchResponse:
        req = _resolve_request(request, SearchRequest, kwargs)
        return self._request(
            "POST",
            "/v1/search",
            SearchResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    def parse(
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
            req = request
            return self._request(
                "POST",
                "/v1/parse",
                ParseResponse,
                json_body=_dump_request(req),
                mutating=True,
                idempotency_key=idempotency_key,
            )

        if file is not None:
            if url is not None:
                raise TypeError("Cannot pass both `file=...` and `url=...` to parse().")
            files, form_data = _build_multipart_parse(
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
            return self._request(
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
        return self._request(
            "POST",
            "/v1/parse",
            ParseResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    def prices(self) -> PricesResponse:
        return self._request(
            "GET",
            "/v1/prices",
            PricesResponse,
            require_auth=False,
            mutating=False,
        )

    def estimate(
        self,
        request: EstimateRequest | None = None,
        **kwargs: Any,
    ) -> EstimateResponse:
        req = _resolve_request(request, EstimateRequest, kwargs)
        return self._request(
            "POST",
            "/v1/estimate",
            EstimateResponse,
            json_body=_dump_request(req),
            mutating=False,
        )

    def dispute(
        self,
        request: DisputeRequest | None = None,
        *,
        idempotency_key: str | None | bool = None,
        **kwargs: Any,
    ) -> DisputeResponse:
        req = _resolve_request(request, DisputeRequest, kwargs)
        return self._request(
            "POST",
            "/v1/disputes",
            DisputeResponse,
            json_body=_dump_request(req),
            mutating=True,
            idempotency_key=idempotency_key,
        )

    def _request(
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
                response = self._client.request(
                    method,
                    path,
                    headers=headers,
                    json=json_body,
                    files=files,
                    data=form_data,
                )
            except httpx.TimeoutException as exc:
                if attempt < retries:
                    time.sleep(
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
                    time.sleep(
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
                time.sleep(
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
