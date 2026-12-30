"""LangChain tools backed by the official unsouped Python SDK."""

from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel, Field

from unsouped import AsyncUnsouped, Unsouped, UnsoupedBlockedError, UnsoupedValidationError

from .compat import BaseTool


class ScrapeToolInput(BaseModel):
    url: str = Field(description="HTTP or HTTPS URL to scrape.")
    max_credits: int | None = Field(default=None, description="Maximum credits cap.")
    country: str | None = Field(default=None, description="2-letter ISO-3166 country code.")


class SearchToolInput(BaseModel):
    query: str = Field(description="Web search query.")
    limit: int = Field(default=5, ge=1, le=20, description="Number of results to return.")
    allow_external_search: bool | None = Field(
        default=None,
        description="Opt in to Zone B external SERP when ZDR/strict-eu is enabled.",
    )


class MapToolInput(BaseModel):
    url: str = Field(description="Root website URL to map.")
    limit: int = Field(default=50, ge=1, le=1000, description="Maximum URLs to discover.")


class UnsoupedScrapeTool(BaseTool):
    """LangChain tool that scrapes a URL into clean Markdown with 0-credit block handling."""

    name: str = "unsouped_scrape"
    description: str = (
        "Fetch a web page via EU-first Unsouped and return clean Markdown. "
        "Anti-bot blocks, login walls, and 404s automatically cost 0 credits."
    )
    args_schema: type[BaseModel] = ScrapeToolInput

    def __init__(
        self,
        *,
        client: Unsouped | None = None,
        async_client: AsyncUnsouped | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
        max_output_chars: int = 24_000,
        **kwargs: Any,
    ) -> None:
        if hasattr(super(), "__init__"):
            try:
                super().__init__(**kwargs)
            except TypeError:
                pass
        self._client = client
        self._async_client = async_client
        self._api_key = api_key
        self._base_url = base_url
        self._max_output_chars = max_output_chars

    def _run(
        self,
        url: str,
        max_credits: int | None = None,
        country: str | None = None,
        **_: Any,
    ) -> str:
        client = self._client or Unsouped(api_key=self._api_key, base_url=self._base_url)
        owns = self._client is None
        try:
            res = client.scrape(
                url=url,
                formats=["markdown"],
                max_credits=max_credits,
                country=country,
            )
            md = res.data.markdown or ""
            return md[: self._max_output_chars]
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f"Unsouped rejected {url} ({err.code}, 0 credits charged): {err.message}"
        finally:
            if owns:
                client.close()

    async def _arun(
        self,
        url: str,
        max_credits: int | None = None,
        country: str | None = None,
        **_: Any,
    ) -> str:
        client = self._async_client or AsyncUnsouped(api_key=self._api_key, base_url=self._base_url)
        owns = self._async_client is None
        try:
            res = await client.scrape(
                url=url,
                formats=["markdown"],
                max_credits=max_credits,
                country=country,
            )
            md = res.data.markdown or ""
            return md[: self._max_output_chars]
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f"Unsouped rejected {url} ({err.code}, 0 credits charged): {err.message}"
        finally:
            if owns:
                await client.aclose()


class UnsoupedSearchTool(BaseTool):
    """LangChain tool for Unsouped public web search."""

    name: str = "unsouped_search"
    description: str = "Search the public web via Unsouped and return structured JSON results."
    args_schema: type[BaseModel] = SearchToolInput

    def __init__(
        self,
        *,
        client: Unsouped | None = None,
        async_client: AsyncUnsouped | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
        **kwargs: Any,
    ) -> None:
        if hasattr(super(), "__init__"):
            try:
                super().__init__(**kwargs)
            except TypeError:
                pass
        self._client = client
        self._async_client = async_client
        self._api_key = api_key
        self._base_url = base_url

    def _run(
        self,
        query: str,
        limit: int = 5,
        allow_external_search: bool | None = None,
        **_: Any,
    ) -> str:
        client = self._client or Unsouped(api_key=self._api_key, base_url=self._base_url)
        owns = self._client is None
        try:
            res = client.search(
                query=query,
                limit=limit,
                allow_external_search=allow_external_search,
            )
            return json.dumps([item.model_dump(exclude_none=True) for item in res.data.results])
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f'Unsouped rejected search "{query}" ({err.code}, 0 credits charged): {err.message}'
        finally:
            if owns:
                client.close()

    async def _arun(
        self,
        query: str,
        limit: int = 5,
        allow_external_search: bool | None = None,
        **_: Any,
    ) -> str:
        client = self._async_client or AsyncUnsouped(api_key=self._api_key, base_url=self._base_url)
        owns = self._async_client is None
        try:
            res = await client.search(
                query=query,
                limit=limit,
                allow_external_search=allow_external_search,
            )
            return json.dumps([item.model_dump(exclude_none=True) for item in res.data.results])
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f'Unsouped rejected search "{query}" ({err.code}, 0 credits charged): {err.message}'
        finally:
            if owns:
                await client.aclose()


class UnsoupedMapTool(BaseTool):
    """LangChain tool for Unsouped website URL discovery."""

    name: str = "unsouped_map"
    description: str = "Discover URLs on a target site via Unsouped sitemap discovery (Zone A)."
    args_schema: type[BaseModel] = MapToolInput

    def __init__(
        self,
        *,
        client: Unsouped | None = None,
        async_client: AsyncUnsouped | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
        **kwargs: Any,
    ) -> None:
        if hasattr(super(), "__init__"):
            try:
                super().__init__(**kwargs)
            except TypeError:
                pass
        self._client = client
        self._async_client = async_client
        self._api_key = api_key
        self._base_url = base_url

    def _run(self, url: str, limit: int = 50, **_: Any) -> str:
        client = self._client or Unsouped(api_key=self._api_key, base_url=self._base_url)
        owns = self._client is None
        try:
            res = client.map(url=url, limit=limit)
            return json.dumps(res.data.urls)
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f"Unsouped rejected map {url} ({err.code}, 0 credits charged): {err.message}"
        finally:
            if owns:
                client.close()

    async def _arun(self, url: str, limit: int = 50, **_: Any) -> str:
        client = self._async_client or AsyncUnsouped(api_key=self._api_key, base_url=self._base_url)
        owns = self._async_client is None
        try:
            res = await client.map(url=url, limit=limit)
            return json.dumps(res.data.urls)
        except (UnsoupedBlockedError, UnsoupedValidationError) as err:
            return f"Unsouped rejected map {url} ({err.code}, 0 credits charged): {err.message}"
        finally:
            if owns:
                await client.aclose()
