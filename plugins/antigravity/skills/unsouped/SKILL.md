---
name: unsouped
description: >-
  Unsouped MCP tool routing and parameterization. Use when scraping single or
  JS/WAF-protected URLs (Markdown, JSON, screenshot, PDF/Office), batch-scraping
  1-20 URLs in parallel, searching the web, mapping a domain, running an async
  site crawl, parsing remote PDF/DOCX/XLSX/PPTX files, or estimating scrape
  cost and WAF tier beforehand.
---

# Unsouped

European web data and clean Markdown extraction via MCP — hosted in Europe with GDPR coverage; pay only for usable pages.

## Tool routing

| Goal | Tool | Default & cost |
|---|---|---|
| Single page, article, docs, or PDF/Office URL | `unsouped_scrape` | Fast path `T0–T2` (`maxCredits: 2`, `1 cr`); Tier 3 `4 cr` |
| 1–20 known URLs in one turn | `unsouped_batch_scrape` | Parallel (`concurrency: 4`, cap `maxTotalCredits <= 60`) |
| Find URLs on the public web | `unsouped_search` | `2 cr / 10 results` (`6 cr / 10` on `eu_dpa`) (+ scrape cost if `scrapeResults: true`) |
| Discover URLs on one domain | `unsouped_map` | `discovery: "sitemap"` EU-only (`1 cr`); `"hybrid"` (`+2 cr`, cap 10 SERP URLs) |
| Explicit remote PDF/DOCX/XLSX/PPTX (`<= 25 MB`) | `unsouped_parse` | `max(ceil(pages/5), ceil(sizeMb/5))` cr (PDF/PPTX) or `ceil(sizeMb/5)` cr (DOCX/XLSX) in `fast` mode; `3 cr / page` `enhanced` |
| Check expected tier, WAF, and credits first | `unsouped_estimate` | `0 cr` pre-flight check |
| Recursive multi-page site crawl | `unsouped_crawl` | Async: returns `jobId` immediately |
| Check async crawl progress and results | `unsouped_crawl_status` | Poll by `jobId`; pass `includePages: false` while running |
| Check remaining credits, plan limits & entitlements | `unsouped_balance` | `0 cr` read-only balance & concurrency check |
| Report an extraction defect or tool anomaly | `unsouped_feedback` | `0 cr` diagnostic report (opt-out in Privacy settings; ZDR-safe; never include page content/PII/secrets) |

## Rendering, WAF escalation & documents

- **JS, SPA, WebComponents, and pricing pages:** pass `readiness: { waitStrategy: "network-idle" }` (or `"dom-idle"`). Both automatically run the `T2` headless browser (`1 cr`), hydrating client-side prices and open Shadow DOM. Leave `readiness` unset (`"visible"`) on static/SSR pages for sub-second `T1` latency.
- **WAF-protected targets:** start on the fast path (`T0–T2`, `1 cr`), or pass `allowTier3: true` (or `maxCredits >= 4`) when `unsouped_estimate` signals Tier 3 or a fast-path call returns `TARGET_BLOCKED`. Tier 3 (`4 cr`) streams MCP `notifications/progress` keep-alives up to `240 s`. Pass `country` (2-letter ISO-3166 alpha-2, e.g. `"DE"`, `"IT"`) for geo-specific content.
- **PDF & Office auto-routing:** `unsouped_scrape` detects direct or redirected PDF, DOCX, XLSX, and PPTX URLs (`<= 25 MB`, auth required) and routes them to the Rust parser automatically while honoring `maxCredits` (`0 cr` on scanned PDFs). Auto-routed documents support `markdown` and `json` formats; requesting `html`, `rawHtml`, `links`, or `screenshot` returns `422 UNSUPPORTED_FORMAT_FOR_DOCUMENT` at `0 cr`. Call `unsouped_parse` directly when the target is already known to be a document.
- **Structured JSON & screenshots:** add `"json"` (requires `json.schema`, `+4 cr` up to `16,000` input tokens, `+2 cr` per extra `16,000` up to `64,000`) or `"screenshot"` (`+1 cr` `viewport`, `+2 cr` `fullPage`) to `formats`.

## Token frugality & structured metadata

- **`markdown.retainLinks`:**
  - `"text"` — keeps visible anchor text and drops URLs; use this for token-frugal reading where link targets are unnecessary.
  - `"citations"` — replaces inline URLs with numbered `[1]` references plus a Citations section; use when grounding claims with source URLs.
  - `"all"` — keeps `[text](url)` inline (default); use when navigating to follow-up URLs.
  - `"none"` — strips the entire link **including its visible anchor text**; reserve strictly for cases where removing link text completely is intended.
- **`markdown.maxTokens`:** cap output deterministically on paragraph boundaries (e.g. `4000`–`12000` for research sweeps; `unsouped_batch_scrape` defaults to `12000` per URL). `markdown.stripHidden` defaults to `true`.
- **Inspect `metadata.jsonLd` and `metadata.alternates`:** when present on scrape results, check `metadata.jsonLd` for exact Schema.org offers/pricing/dates and `metadata.alternates` for clean `text/markdown`, `llms.txt`, or `hreflang` URLs before spending extra scrapes.

## Batch & crawl workflows

- **1–20 URLs:** call `unsouped_batch_scrape` once instead of serial `unsouped_scrape` loops. Set `maxTotalCredits` (cap `60`), `maxCreditsPerUrl`, `concurrency` (`1`–`5`, default `4`), and `markdown.maxTokens` to keep responses compact. Results return in input URL order; individual blocked/`404` URLs report `ok: false` at `0 cr` without failing the batch, and URLs beyond budget report `BATCH_BUDGET_EXCEEDED` at `0 cr`.
- **Large site crawls (>20 pages):** start with `unsouped_crawl` (`limit`, `maxDepth`, `maxCreditsPerPage`), then poll `unsouped_crawl_status` with `includePages: false` until complete before fetching pages via `limit`/`offset`.

## Privacy & EU compliance

Apply these flags whenever the user requests strict residency, zero retention, or TDM compliance:
- `zdr: true` (Pro+): RAM-only execution, `cache: false`, zero payload persistence (implies `strictEuOnly: true`).
- `strictEuOnly: true`: keeps transport and processing inside EU/EEA (non-EU `country` values are rejected with `422 PRIVACY_BOUNDARY_VIOLATION` at `0 cr`).
- `complianceMode: "strict-eu"` (Pro+): aborts at `0 cr` (`422 TDM_OPT_OUT_BLOCKED`) on EU AI Act Art. 53(1)(c) TDM/AI opt-outs across `unsouped_scrape`, `unsouped_batch_scrape`, `unsouped_parse`, and `unsouped_crawl` — enforcing cached origin `robots.txt` and `/.well-known/tdmrep.json` (re-checked on cross-origin redirects; bypassed from cache under `zdr: true`) alongside HTTP TDM headers (`TDM-Reservation`, `Content-Usage`, `Content-Signal`, HTTP `402`) and HTML TDM `<meta>` tags.
- `robots.txt` & `respectRobots`: `unsouped_crawl` defaults to `respectRobots: true`; synchronous `unsouped_scrape` and `unsouped_batch_scrape` default to `respectRobots: false` in `complianceMode: "standard"` (`glassBox.tdmSignals.robotsAllowed` is `null` to keep fast-path latency untouched), and populate `glassBox.tdmSignals.robotsAllowed` (`true`/`false`) whenever `respectRobots: true` or `complianceMode: "strict-eu"` is active.

## Zero-credit guarantee & error handling

Inspect `glassBox` (`requestId`, `tier`, `creditsCharged`, `creditsRemaining`, `latencyMs`, `rejectCode`) on every response. All codes below charge **`0 cr`**:
- **`424` target rejects:** `TARGET_BLOCKED` (retry once with `allowTier3: true` if fast-path), `GEO_BLOCKED` (retry with matching EU `country`), `LOGIN_WALL`, `TARGET_NOT_FOUND`, `TARGET_SERVER_ERROR`, `TARGET_TIMEOUT`, `PARSE_FETCH_FAILED`.
- **`422` pre-flight / document rejects:** `BUDGET_EXCEEDED` (raise `maxCredits` if Tier 3 or a multi-page PDF is expected), `SCANNED_PDF_NO_OCR`, `TDM_OPT_OUT_BLOCKED`, `PRIVACY_BOUNDARY_VIOLATION`, `PARSE_CORRUPT_DOCUMENT`, `UNSUPPORTED_FORMAT_FOR_DOCUMENT`.
- **`499` / `503` / `504` timeout & upstream diagnostics:** `WORKER_TIMEOUT` (`499` on client disconnect, `503`/`504` on worker or 240 s deadline timeout), `SERP_UNCONFIGURED` (`503`), `PARSE_WORKER_UNREACHABLE` (`503`), `WORKER_UNREACHABLE` (`503`).
- **Authentication:** Both `/mcp` and `/mcp/oauth` require OAuth 2.1 (1-click CIMD/DCR) or an Unsouped API key (`Authorization: Bearer usp_live_*`); unauthenticated calls return `401 AUTHENTICATION_REQUIRED` with RFC 9728 `WWW-Authenticate` metadata. Free accounts include 1,000 lifetime credits.
