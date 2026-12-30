"""Optional llama-index-core compatibility layer with clean duck-typed fallbacks."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

try:
    from llama_index.core.readers.base import BaseReader as LIBaseReader
    from llama_index.core.schema import Document as LIDocument
    from llama_index.core.tools.tool_spec.base import BaseToolSpec as LIBaseToolSpec

    HAS_LLAMA_INDEX_CORE = True
    BaseReader = LIBaseReader
    BaseToolSpec = LIBaseToolSpec
    Document = LIDocument
except ImportError:
    HAS_LLAMA_INDEX_CORE = False

    @dataclass
    class Document:  # type: ignore[no-redef]
        """Lightweight LlamaIndex-compatible Document."""

        text: str
        metadata: dict[str, Any] = field(default_factory=dict)
        id_: str | None = None

    @dataclass
    class SimpleFunctionTool:
        """Lightweight callable tool descriptor when llama-index-core is not installed."""

        name: str
        description: str
        fn: Callable[..., Any]

        def __call__(self, *args: Any, **kwargs: Any) -> Any:
            return self.fn(*args, **kwargs)

    class BaseReader:  # type: ignore[no-redef]
        """Lightweight LlamaIndex-compatible BaseReader."""

        def load_data(self, *args: Any, **kwargs: Any) -> list[Document]:
            raise NotImplementedError

        async def aload_data(self, *args: Any, **kwargs: Any) -> list[Document]:
            return self.load_data(*args, **kwargs)

    class BaseToolSpec:  # type: ignore[no-redef]
        """Lightweight LlamaIndex-compatible BaseToolSpec."""

        spec_functions: list[str] = []

        def to_tool_list(self) -> list[SimpleFunctionTool]:
            tools: list[SimpleFunctionTool] = []
            for fn_name in self.spec_functions:
                fn = getattr(self, fn_name)
                tools.append(
                    SimpleFunctionTool(
                        name=fn_name,
                        description=(fn.__doc__ or "").strip(),
                        fn=fn,
                    )
                )
            return tools


__all__ = ["BaseReader", "BaseToolSpec", "Document", "HAS_LLAMA_INDEX_CORE"]
