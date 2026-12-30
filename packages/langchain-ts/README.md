# `@unsouped/langchain`

TypeScript LangChain document loader (`UnsoupedDocumentLoader`) and tools (`createUnsoupedLangChainTools`, `UnsoupedScrapeTool`, `UnsoupedSearchTool`, `UnsoupedMapTool`) powered by `@unsouped/sdk`.

## Install

```bash
npm install @unsouped/langchain @langchain/core
```

## Usage

```ts
import {
  UnsoupedDocumentLoader,
  createUnsoupedLangChainTools,
} from "@unsouped/langchain";

// 1. Load documents (scrape, crawl via 0-credit stored results, or map)
const loader = new UnsoupedDocumentLoader({
  url: "https://docs.example.eu",
  mode: "crawl",
  limit: 50,
  clientConfig: { apiKey: process.env.UNSOUPED_API_KEY },
});
const docs = await loader.load();

// 2. Native @langchain/core tool() instances for LangGraph ToolNode / bindTools
const tools = await createUnsoupedLangChainTools({
  apiKey: process.env.UNSOUPED_API_KEY,
});
```

## License

MIT
