# `langchain-unsouped`

Standalone LangChain integration for [Unsouped](https://unsouped.com):
- `UnsoupedLoader` (`mode="scrape" | "crawl" | "map"`)
- `UnsoupedScrapeTool`
- `UnsoupedSearchTool`
- `UnsoupedMapTool`

Integrates natively with `langchain-core` (`BaseLoader`, `BaseTool`, `Document`) when installed, and stays cleanly duck-typed with zero heavy transitive dependencies otherwise.

## Install

```bash
pip install langchain-unsouped langchain-core
```

## License

MIT
