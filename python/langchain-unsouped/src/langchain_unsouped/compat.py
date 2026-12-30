"""Optional langchain-core compatibility layer with clean duck-typed fallbacks."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from typing import Any

try:
    from langchain_core.document_loaders import BaseLoader as LCBaseLoader
    from langchain_core.documents import Document as LCDocument
    from langchain_core.tools import BaseTool as LCBaseTool

    HAS_LANGCHAIN_CORE = True
    BaseLoader = LCBaseLoader
    BaseTool = LCBaseTool
    Document = LCDocument
except ImportError:
    HAS_LANGCHAIN_CORE = False

    @dataclass
    class Document:  # type: ignore[no-redef]
        """Lightweight LangChain-compatible Document."""

        page_content: str
        metadata: dict[str, Any] = field(default_factory=dict)

    class BaseLoader:  # type: ignore[no-redef]
        """Lightweight LangChain-compatible BaseLoader."""

        def lazy_load(self) -> Iterator[Document]:
            raise NotImplementedError

        def load(self) -> list[Document]:
            return list(self.lazy_load())

        async def alazy_load(self) -> AsyncIterator[Document]:
            for doc in self.lazy_load():
                yield doc

        async def aload(self) -> list[Document]:
            return [doc async for doc in self.alazy_load()]

    class BaseTool:  # type: ignore[no-redef]
        """Lightweight LangChain-compatible BaseTool."""

        name: str = ""
        description: str = ""
        args_schema: Any = None

        def _run(self, *args: Any, **kwargs: Any) -> Any:
            raise NotImplementedError

        async def _arun(self, *args: Any, **kwargs: Any) -> Any:
            return self._run(*args, **kwargs)

        def invoke(self, tool_input: dict[str, Any] | str) -> Any:
            if isinstance(tool_input, dict):
                return self._run(**tool_input)
            return self._run(tool_input)

        async def ainvoke(self, tool_input: dict[str, Any] | str) -> Any:
            if isinstance(tool_input, dict):
                return await self._arun(**tool_input)
            return await self._arun(tool_input)


__all__ = ["BaseLoader", "BaseTool", "Document", "HAS_LANGCHAIN_CORE"]
