"""LlamaIndex BaseToolSpec exposing Unsouped scrape, search, map, parse, and estimate."""

from __future__ import annotations

import json
from typing import Any

from unsouped import Unsouped, UnsoupedBlockedError, UnsoupedValidationError

from .compat import BaseToolSpec


class UnsoupedToolSpec(BaseToolSpec):
    """LlamaIndex tool specification powered by the official unsouped Python SDK."""

    spec_functions = ["scrape", "search", "map", "parse", "estimate"]

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        client: Unsouped | None = None,
        max_output_chars: int = 24_000,
    ) -> None:
        self._client = client
        self._api_key = api_key
        self._base_url = base_url
        self._max_output_chars = max_output_chars

    def _run_with_client(self, fn: Any) -> Any:
        client = self._client or Unsouped(api_key=self._api_key, base_url=self._base_url)
        owns = self._client is None
        try:
            return fn(client)
        finally:
            if owns:
                client.close()

    def scrape(
        self,
        url: str,
        max_credits: int | None = None,
        country: str | None = None,
    ) -> str:
        """Fetch a web page into clean Markdown via Unsouped (0 credits charged on blocks)."""
        try:
            res = self._run_with_client(
                lambda c: c.scrape(
                    url=url,
                    formats=["markdown"],
                    max_credits=max_credits,
                    country=country,
                )
            )
            return (res.data.markdown or "")[: self._max_output_chars]
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f"Unsouped rejected {url} ({err.code}, 0 credits charged): {err.message}"

    def search(
        self,
        query: str,
        limit: int = 5,
        allow_external_search: bool | None = None,
    ) -> str:
        """Search the public web via Unsouped and return JSON results."""
        try:
            res = self._run_with_client(
                lambda c: c.search(
                    query=query,
                    limit=limit,
                    allow_external_search=allow_external_search,
                )
            )
            return json.dumps([item.model_dump(exclude_none=True) for item in res.data.results])
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f'Unsouped rejected search "{query}" ({err.code}, 0 credits charged): {err.message}'

    def map(self, url: str, limit: int = 50) -> str:
        """Discover URLs on a target site using Unsouped sitemap discovery."""
        try:
            res = self._run_with_client(lambda c: c.map(url=url, limit=limit))
            return json.dumps(res.data.urls)
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f"Unsouped rejected map {url} ({err.code}, 0 credits charged): {err.message}"

    def parse(self, url: str, max_credits: int | None = None) -> str:
        """Parse a PDF, DOCX, PPTX, or XLSX document URL into clean Markdown (0 cr on scanned PDF)."""
        try:
            res = self._run_with_client(lambda c: c.parse(url=url, max_credits=max_credits))
            return res.data.markdown[: self._max_output_chars]
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f"Unsouped rejected document {url} ({err.code}, 0 credits charged): {err.message}"

    def estimate(self, url: str) -> str:
        """Estimate expected escalation tier, WAF family, and credit range (0 cr)."""
        res = self._run_with_client(lambda c: c.estimate(url=url))
        return json.dumps(res.model_dump(exclude={"telemetry"}, exclude_none=True))
