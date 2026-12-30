# `@unsouped/ai-sdk`

Official [Vercel AI SDK](https://ai-sdk.dev) tools for [Unsouped](https://unsouped.com).

## Install

```bash
npm install @unsouped/ai-sdk ai zod
```

## Usage

```ts
import { generateText } from "ai";
import { createUnsoupedTools } from "@unsouped/ai-sdk";

const tools = createUnsoupedTools({
  apiKey: process.env.UNSOUPED_API_KEY,
});

const result = await generateText({
  model: yourModel,
  tools,
  prompt: "Estimate and scrape https://example.com and summarize the key points.",
});
```

Individual tool factories (`scrapeTool`, `searchTool`, `mapTool`, `parseTool`, `estimateTool`) are also exported. Target blocks (`424`) and policy rejects (`422`) are caught and returned to the model as structured `0 cr` messages with actionable suggestions.

## License

MIT
