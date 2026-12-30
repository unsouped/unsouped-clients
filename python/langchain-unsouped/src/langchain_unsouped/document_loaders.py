"""LangChain document loader backed by the official unsouped Python SDK."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from typing import Any, Literal

from unsouped import (
    AsyncUnsouped,
    Unsouped,
    UnsoupedBlockedError,
    UnsoupedError,
    UnsoupedValidationError,
    is_block_reject_code,
)

from .compat import BaseLoader, Document


def _is_zero_credit_block_error(err: Exception) -> bool:
    if isinstance(err, UnsoupedBlockedError):
        return True
    return isinstance(err, UnsoupedValidationError) and is_block_reject_code(err.code)


class UnsoupedLoader(BaseLoader):
    """Load web content into LangChain Documents via Unsouped (`scrape`, `crawl`, or `map`)."""

    def __init__(
        self,
        url: str,
        *,
        mode: Literal["scrape", "crawl", "map"] = "scrape",
        api_key: str | None = None,
        base_url: str | None = None,
        client: Unsouped | None = None,
        async_client: AsyncUnsouped | None = None,
        limit: int | None = None,
        max_depth: int | None = None,
        max_credits: int | None = None,
        country: str | None = None,
        zdr: bool | None = None,
        strict_eu_only: bool | None = None,
        compliance_mode: Literal["standard", "strict-eu"] | None = None,
        respect_robots: bool | None = None,
        include_paths: list[str] | None = None,
        exclude_paths: list[str] | None = None,
        include_subdomains: bool | None = None,
        poll_interval: float = 1.5,
        continue_on_block: bool = False,
    ) -> None:
        self.url = url
        self.mode = mode
        self.api_key = api_key
        self.base_url = base_url
        self._client = client
        self._async_client = async_client
        self.limit = limit
        self.max_depth = max_depth
        self.max_credits = max_credits
        self.country = country
        self.zdr = zdr
        self.strict_eu_only = strict_eu_only
        self.compliance_mode = compliance_mode
        self.respect_robots = respect_robots
        self.include_paths = include_paths
        self.exclude_paths = exclude_paths
        self.include_subdomains = include_subdomains
        self.poll_interval = poll_interval
        self.continue_on_block = continue_on_block

    def _get_client(self) -> tuple[Unsouped, bool]:
        if self._client is not None:
            return self._client, False
        return Unsouped(api_key=self.api_key, base_url=self.base_url), True

    def _get_async_client(self) -> tuple[AsyncUnsouped, bool]:
        if self._async_client is not None:
            return self._async_client, False
        return AsyncUnsouped(api_key=self.api_key, base_url=self.base_url), True

    def _assert_crawl_downloadable(self) -> None:
        if self.zdr:
            raise UnsoupedValidationError(
                'UnsoupedLoader(mode="crawl") cannot download stored artifacts when zdr=True '
                '(ZDR delivers crawl results to webhooks only). Use mode="scrape" for RAM-only ZDR '
                "or configure a webhook on client.crawl().",
                status=403,
                code="ZDR_ARTIFACTS_UNAVAILABLE",
                retryable=False,
            )

    def lazy_load(self) -> Iterator[Document]:
        client, owns = self._get_client()
        try:
            if self.mode == "map":
                try:
                    res = client.map(
                        url=self.url,
                        limit=self.limit,
                        zdr=self.zdr,
                        strict_eu_only=self.strict_eu_only,
                    )
                except Exception as err:
                    if self.continue_on_block and _is_zero_credit_block_error(err):
                        return
                    raise
                for link in res.data.urls:
                    yield Document(
                        page_content=link,
                        metadata={
                            "source": link,
                            "discovery": res.data.discovery,
                            "boundary": res.metadata.boundary,
                            "request_id": res.id or res.telemetry.request_id,
                        },
                    )
                return

            if self.mode == "crawl":
                self._assert_crawl_downloadable()
                job = client.crawl_and_wait(
                    url=self.url,
                    limit=self.limit,
                    max_depth=self.max_depth,
                    formats=["markdown"],
                    max_credits_per_page=self.max_credits,
                    country=self.country,
                    zdr=False,
                    strict_eu_only=self.strict_eu_only,
                    compliance_mode=self.compliance_mode,
                    respect_robots=self.respect_robots,
                    include_paths=self.include_paths,
                    exclude_paths=self.exclude_paths,
                    include_subdomains=self.include_subdomains,
                    poll_interval=self.poll_interval,
                )
                if job.status != "completed":
                    raise UnsoupedError(
                        f'Crawl job {job.job_id} finished with status "{job.status}" '
                        f"({job.pages_completed}/{job.pages_discovered} pages completed).",
                        status=402 if job.status == "paused_insufficient_credits" else 500,
                        code=(
                            "INSUFFICIENT_CREDITS"
                            if job.status == "paused_insufficient_credits"
                            else "CRAWL_INCOMPLETE"
                        ),
                        retryable=False,
                        telemetry=job.telemetry,
                    )
                if job.zdr_metadata_only:
                    raise UnsoupedValidationError(
                        f"Crawl job {job.job_id} ran with ZDR enabled and stored no downloadable artifacts.",
                        status=403,
                        code="ZDR_ARTIFACTS_UNAVAILABLE",
                        retryable=False,
                        telemetry=job.telemetry,
                    )
                for item in client.get_all_crawl_results(job.job_id):
                    yield Document(
                        page_content=item.markdown or item.html or "",
                        metadata={
                            "source": item.final_url or item.url,
                            "job_id": item.job_id,
                            "page_id": item.page_id,
                            "depth": item.depth,
                            "tier": item.tier,
                            "credits_charged": item.credits_charged,
                            "retention": job.retention,
                            "fetched_at": item.fetched_at,
                        },
                    )
                return

            try:
                res = client.scrape(
                    url=self.url,
                    formats=["markdown"],
                    max_credits=self.max_credits,
                    country=self.country,
                    zdr=self.zdr,
                    strict_eu_only=self.strict_eu_only,
                    compliance_mode=self.compliance_mode,
                    respect_robots=self.respect_robots,
                )
            except Exception as err:
                if self.continue_on_block and _is_zero_credit_block_error(err):
                    return
                raise

            meta: dict[str, Any] = {
                "source": res.data.final_url or self.url,
                "title": res.data.title,
                "tier": res.execution.tier,
                "region": res.execution.region,
                "boundary": res.execution.boundary,
                "retention": res.execution.retention,
                "credits_charged": res.billing.credits_charged,
                "request_id": res.id or res.telemetry.request_id,
            }
            yield Document(page_content=res.data.markdown or "", metadata=meta)
        finally:
            if owns:
                client.close()

    async def alazy_load(self) -> AsyncIterator[Document]:
        client, owns = self._get_async_client()
        try:
            if self.mode == "map":
                try:
                    res = await client.map(
                        url=self.url,
                        limit=self.limit,
                        zdr=self.zdr,
                        strict_eu_only=self.strict_eu_only,
                    )
                except Exception as err:
                    if self.continue_on_block and _is_zero_credit_block_error(err):
                        return
                    raise
                for link in res.data.urls:
                    yield Document(
                        page_content=link,
                        metadata={
                            "source": link,
                            "discovery": res.data.discovery,
                            "boundary": res.metadata.boundary,
                            "request_id": res.id or res.telemetry.request_id,
                        },
                    )
                return

            if self.mode == "crawl":
                self._assert_crawl_downloadable()
                job = await client.crawl_and_wait(
                    url=self.url,
                    limit=self.limit,
                    max_depth=self.max_depth,
                    formats=["markdown"],
                    max_credits_per_page=self.max_credits,
                    country=self.country,
                    zdr=False,
                    strict_eu_only=self.strict_eu_only,
                    compliance_mode=self.compliance_mode,
                    respect_robots=self.respect_robots,
                    include_paths=self.include_paths,
                    exclude_paths=self.exclude_paths,
                    include_subdomains=self.include_subdomains,
                    poll_interval=self.poll_interval,
                )
                if job.status != "completed":
                    raise UnsoupedError(
                        f'Crawl job {job.job_id} finished with status "{job.status}" '
                        f"({job.pages_completed}/{job.pages_discovered} pages completed).",
                        status=402 if job.status == "paused_insufficient_credits" else 500,
                        code=(
                            "INSUFFICIENT_CREDITS"
                            if job.status == "paused_insufficient_credits"
                            else "CRAWL_INCOMPLETE"
                        ),
                        retryable=False,
                        telemetry=job.telemetry,
                    )
                if job.zdr_metadata_only:
                    raise UnsoupedValidationError(
                        f"Crawl job {job.job_id} ran with ZDR enabled and stored no downloadable artifacts.",
                        status=403,
                        code="ZDR_ARTIFACTS_UNAVAILABLE",
                        retryable=False,
                        telemetry=job.telemetry,
                    )
                for item in await client.get_all_crawl_results(job.job_id):
                    yield Document(
                        page_content=item.markdown or item.html or "",
                        metadata={
                            "source": item.final_url or item.url,
                            "job_id": item.job_id,
                            "page_id": item.page_id,
                            "depth": item.depth,
                            "tier": item.tier,
                            "credits_charged": item.credits_charged,
                            "retention": job.retention,
                            "fetched_at": item.fetched_at,
                        },
                    )
                return

            try:
                res = await client.scrape(
                    url=self.url,
                    formats=["markdown"],
                    max_credits=self.max_credits,
                    country=self.country,
                    zdr=self.zdr,
                    strict_eu_only=self.strict_eu_only,
                    compliance_mode=self.compliance_mode,
                    respect_robots=self.respect_robots,
                )
            except Exception as err:
                if self.continue_on_block and _is_zero_credit_block_error(err):
                    return
                raise

            meta: dict[str, Any] = {
                "source": res.data.final_url or self.url,
                "title": res.data.title,
                "tier": res.execution.tier,
                "region": res.execution.region,
                "boundary": res.execution.boundary,
                "retention": res.execution.retention,
                "credits_charged": res.billing.credits_charged,
                "request_id": res.id or res.telemetry.request_id,
            }
            yield Document(page_content=res.data.markdown or "", metadata=meta)
        finally:
            if owns:
                await client.aclose()
