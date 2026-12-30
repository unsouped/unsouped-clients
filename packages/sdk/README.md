# `@unsouped/sdk`

Official zero-dependency TypeScript / JavaScript SDK (ESM + CJS) for the [Unsouped](https://unsouped.com) v1 API.

## Install

```bash
npm install @unsouped/sdk
```

## Features

- Zero runtime dependencies (native `fetch` on Node >= 20, Deno, Bun, Edge runtimes)
- Full Unsouped v1 API coverage: `scrape`, `batch`, `getBatch`, `cancelBatch`, `resumeBatch`, `batchAndWait`, `map`, `crawl`, `getCrawl`, `cancelCrawl`, `resumeCrawl`, `crawlAndWait`, `search`, `parse` (URL + multipart upload), `prices`, `estimate`, `dispute`
- Automatic `Idempotency-Key` generation on mutating requests (preserved across retries; overrideable)
- Typed `X-Unsouped-*` telemetry on every response and error
- Typed error hierarchy (`UnsoupedBlockedError` 424 `0 cr`, `UnsoupedValidationError` 422, `UnsoupedPaymentRequiredError` 402, `UnsoupedConflictError` 409, `UnsoupedRateLimitError` 429 with `retryAfter`, `UnsoupedServerError` 500/503)
- Automatic exponential backoff retries on retryable `429`/`500`/`503`

## Usage

```ts
import { Unsouped, UnsoupedBlockedError } from "@unsouped/sdk";

const client = new Unsouped({ apiKey: process.env.UNSOUPED_API_KEY });

const result = await client.scrape({
  url: "https://example.com",
  formats: ["markdown"],
  maxCredits: 4,
  country: "DE",
  complianceMode: "strict-eu",
});

console.log(result.data.markdown);
console.log(result.telemetry);
```

## License

MIT
