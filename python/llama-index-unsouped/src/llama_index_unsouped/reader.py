"""LlamaIndex reader backed by the official unsouped Python SDK."""

from __future__ import annotations

from typing import Literal

from unsouped import (
    AsyncUnsouped,
    Unsouped,
    UnsoupedBlockedError,
    UnsoupedError,
    UnsoupedValidationError,
    is_block_reject_code,
)

from .compat import BaseReader, Document


def _is_zero_credit_block_error(err: Exception) -> bool:
    if isinstance(err, UnsoupedBlockedError):
        return True
    return isinstance(err, UnsoupedValidationError) and is_block_reject_code(err.code)


class UnsoupedReader(BaseReader):
    """Load web pages into LlamaIndex Documents via Unsouped (`scrape` or `crawl`)."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        client: Unsouped | None = None,
        async_client: AsyncUnsouped | None = None,
        mode: Literal["scrape", "crawl"] = "scrape",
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
        self.api_key = api_key
        self.base_url = base_url
        self._client = client
        self._async_client = async_client
        self.mode = mode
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

    def _assert_crawl_downloadable(self) -> None:
        if self.zdr:
            raise UnsoupedValidationError(
                'UnsoupedReader(mode="crawl") cannot download stored artifacts when zdr=True '
                '(ZDR delivers crawl results to webhooks only). Use mode="scrape" for RAM-only ZDR '
                "or configure a webhook on client.crawl().",
                status=403,
                code="ZDR_ARTIFACTS_UNAVAILABLE",
                retryable=False,
            )

    def load_data(
        self,
        url: str,
        *,
        mode: Literal["scrape", "crawl"] | None = None,
        limit: int | None = None,
        max_depth: int | None = None,
    ) -> list[Document]:
        active_mode = mode or self.mode
        client = self._client or Unsouped(api_key=self.api_key, base_url=self.base_url)
        owns = self._client is None
        try:
            if active_mode == "crawl":
                self._assert_crawl_downloadable()
                job = client.crawl_and_wait(
                    url=url,
                    limit=limit,
                    max_depth=max_depth,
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
                return [
                    Document(
                        text=item.markdown or item.html or "",
                        metadata={
                            "url": item.final_url or item.url,
                            "job_id": item.job_id,
                            "page_id": item.page_id,
                            "depth": item.depth,
                            "tier": item.tier,
                            "credits_charged": item.credits_charged,
                            "retention": job.retention,
                            "fetched_at": item.fetched_at,
                        },
                    )
                    for item in client.get_all_crawl_results(job.job_id)
                ]

            try:
                res = client.scrape(
                    url=url,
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
                    return []
                raise

            return [
                Document(
                    text=res.data.markdown or "",
                    metadata={
                        "url": res.data.final_url or url,
                        "title": res.data.title,
                        "tier": res.execution.tier,
                        "region": res.execution.region,
                        "boundary": res.execution.boundary,
                        "retention": res.execution.retention,
                        "credits_charged": res.billing.credits_charged,
                        "request_id": res.id or res.telemetry.request_id,
                    },
                )
            ]
        finally:
            if owns:
                client.close()

    async def aload_data(
        self,
        url: str,
        *,
        mode: Literal["scrape", "crawl"] | None = None,
        limit: int | None = None,
        max_depth: int | None = None,
    ) -> list[Document]:
        active_mode = mode or self.mode
        client = self._async_client or AsyncUnsouped(api_key=self.api_key, base_url=self.base_url)
        owns = self._async_client is None
        try:
            if active_mode == "crawl":
                self._assert_crawl_downloadable()
                job = await client.crawl_and_wait(
                    url=url,
                    limit=limit,
                    max_depth=max_depth,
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
                return [
                    Document(
                        text=item.markdown or item.html or "",
                        metadata={
                            "url": item.final_url or item.url,
                            "job_id": item.job_id,
                            "page_id": item.page_id,
                            "depth": item.depth,
                            "tier": item.tier,
                            "credits_charged": item.credits_charged,
                            "retention": job.retention,
                            "fetched_at": item.fetched_at,
                        },
                    )
                    for item in await client.get_all_crawl_results(job.job_id)
                ]

            try:
                res = await client.scrape(
                    url=url,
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
                    return []
                raise

            return [
                Document(
                    text=res.data.markdown or "",
                    metadata={
                        "url": res.data.final_url or url,
                        "title": res.data.title,
                        "tier": res.execution.tier,
                        "region": res.execution.region,
                        "boundary": res.execution.boundary,
                        "retention": res.execution.retention,
                        "credits_charged": res.billing.credits_charged,
                        "request_id": res.id or res.telemetry.request_id,
                    },
                )
            ]
        finally:
            if owns:
                await client.aclose()
