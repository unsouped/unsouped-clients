---
name: unsouped
description: European web data, Markdown/JSON extraction, site crawling, document parsing, and web search via Unsouped Remote MCP, CLI, TypeScript SDK, or Python SDK. Hosted in Europe with GDPR coverage — pay only for usable pages. Use when extracting clean Markdown or structured JSON, batch-scraping URLs, mapping or crawling sites, parsing PDF/DOCX/PPTX/XLSX documents, checking account balance, or estimating scrape cost before running.
license: MIT
compatibility: Works with Remote MCP (https://mcp.unsouped.com), Node.js >=20 CLI (npx unsouped), TypeScript (@unsouped/sdk), and Python >=3.10 (unsouped).
metadata:
  homepage: https://unsouped.com
  repository: https://github.com/unsouped/unsouped-clients
  mcp_endpoint: https://mcp.unsouped.com/mcp
---

# Unsouped Agent Skill

Use **Unsouped** to retrieve web content, search the web, map domains, crawl documentation, and parse office/PDF documents with **EU data residency** and transparent usage billing (pay only for usable pages).

## 1. Choose Your Access Path (OAuth 2.1 → API Key)

### Option A — Hosted Remote MCP (Recommended for Interactive Agents)
Connect directly to `https://mcp.unsouped.com/mcp` (or the backwards-compatible alias `https://mcp.unsouped.com/mcp/oauth`; Streamable HTTP, supports both MCP `2026-07-28` CIMD and `2025-11-25` DCR). Both endpoints require authentication (Free accounts include 1,000 lifetime credits):
1. **OAuth 2.1 (1-Click Browser Sign-In):** Unauthenticated requests receive HTTP `401` with `WWW-Authenticate` `resource_metadata` so Antigravity, Claude, Cursor, VS Code, and Codex prompt 1-click PKCE `S256` sign-in.
2. **API Key (Headless / CI):** Send header `Authorization: Bearer usp_live_...` (or `usp_test_...` for deterministic sandbox testing at `0 cr`).

Available MCP tools (10):
- `unsouped_scrape` — single URL to clean Markdown, JSON, links, HTML, or screenshot (streams progress notifications when escalating to Tier 3).
- `unsouped_batch_scrape` — scrape 1–20 URLs in parallel with bounded concurrency, a global credit cap, and live progress notifications.
- `unsouped_estimate` — pre-flight tier and credit range estimate (`0 cr`).
- `unsouped_map` — discover site URLs (`sitemap` Zone A default, or `hybrid` opt-in).
- `unsouped_search` — public web search (`2 cr / 10 results` standard, `6 cr / 10 results` `eu_dpa`, optional `scrapeResults`).
- `unsouped_parse` — parse PDF/DOCX/PPTX/XLSX up to `25 MB` (`max(ceil(pages / 5), ceil(sizeMb / 5))` cr in `fast` mode, `0 cr` on scanned PDFs; `enhanced` `3 cr / page` up to 20 pages / 15 MB, or `auto`).
- `unsouped_crawl` + `unsouped_crawl_status` — asynchronous multi-page crawl.
- `unsouped_balance` — check credit balance, active FIFO credit buckets, plan limits, and privacy entitlements (`0 cr`).
- `unsouped_feedback` — report an extraction defect, missed soft-block, or tool anomaly (`0 cr`, 30-day retention, workspace Privacy opt-out supported; never include page content, PII, or secrets).

### Option B — CLI (`npx unsouped` / `usp`)
```bash
# Authenticate (OAuth 2.1 loopback PKCE browser flow, or --api-key fallback)
npx unsouped login
npx unsouped login --api-key "$UNSOUPED_API_KEY"

# Scrape clean Markdown (prefer --format citations for RAG grounding)
npx unsouped scrape https://example.com --format citations --max-credits 4 --json-envelope

# Pre-flight cost check (0 cr)
npx unsouped estimate https://example.com --json-envelope

# Discover URLs, search, parse files, or crawl asynchronously
npx unsouped map https://example.com --limit 100 --json-envelope
npx unsouped search "EU AI Act Article 53" --limit 10 --json-envelope
npx unsouped parse ./report.pdf --json-envelope
npx unsouped crawl https://docs.example.com --limit 50 --wait --json-envelope
```

### Option C — SDKs
- **TypeScript:** `npm install @unsouped/sdk` (or `@unsouped/ai-sdk` for Vercel AI SDK, `@unsouped/langchain` for LangChain TS).
- **Python:** `pip install unsouped` (or `langchain-unsouped`, `llama-index-unsouped`).

## 2. Billing, Credit Caps & `0 cr` Guarantees

- **Scrape:** `1 cr` for Tier 0–2 (cache / TLS HTTP / EU static-ISP browser); `4 cr` for Tier 3 (residential stealth unblocking).
- **Add-ons:** `+1 cr` for `screenshot` (`viewport`) or `+2 cr` (`fullPage`); `+4 cr` for `json` extraction up to `16,000` input tokens (`+2 cr` per extra `16,000` tokens up to `64,000`).
- **Map:** `1 cr` (`sitemap`), `+2 cr` for `hybrid` (cap 10 SERP URLs).
- **Search:** `2 cr` per 10 results (`standard`) or `6 cr` per 10 results (`serpTier: "eu_dpa"`, paid plans) (+ scrape cost if `scrapeResults: true`).
- **Parse:** `max(ceil(pages / 5), ceil(sizeMb / 5))` cr for PDF/PPTX, `ceil(sizeMb / 5)` cr for DOCX/XLSX in `fast` mode (`<= 25 MB`, `0 cr` on scanned PDFs); `3 cr / page` for `mode: "enhanced"` (`<= 20 pages / 15 MB`) or `auto` fallback.
- **Guaranteed `0 cr` outcomes:**
  - HTTP `424 Failed Dependency`: `TARGET_BLOCKED`, `LOGIN_WALL`, `GEO_BLOCKED`, `TARGET_NOT_FOUND`, `TARGET_SERVER_ERROR`, `TARGET_TIMEOUT`.
  - HTTP `422 Unprocessable Entity`: `BUDGET_EXCEEDED`, `TDM_OPT_OUT_BLOCKED`, `PRIVACY_BOUNDARY_VIOLATION`, `SCANNED_PDF_NO_OCR`, `GEO_UNAVAILABLE`, `PAYLOAD_TOO_LARGE`.
- **Disputes (`0 cr`):** If a billed `200` response looks like an undetected soft-block, submit `POST /v1/disputes` (or `unsouped dispute <req_id> "<reason>"`) within 24 hours for deterministic verification and automatic credit refund.

## 3. Privacy, Sovereignty Boundaries & EU Compliance Flags

Respect the caller's privacy requirements explicitly:
- `zdr: true` (**Zero Data Retention**, `Pro+`): RAM-only sync execution, `cache: false`, zero payload logging, and hard-locks external search (Zone B) unless `allowExternalSearch: true`.
- `strictEuOnly: true` (**Zone A Data Residency**): keeps processing inside EEA/adequacy jurisdictions and blocks Zone B SERP queries unless `allowExternalSearch: true`.
- `complianceMode: "strict-eu"` (**EU AI Act Art. 53(1)(c)**): aborts at `0 cr` (`422 TDM_OPT_OUT_BLOCKED`) whenever explicit AI/TDM opt-outs are detected (`TDM-Reservation`, `Content-Usage`, `Content-Signal`, HTTP `402`, or `UnsoupedBot` `robots.txt` AI disallow).

## 4. Telemetry Headers & Sandbox Testing

Always inspect `X-Unsouped-*` telemetry on responses:
- `X-Unsouped-Request-Id` (`req_*`) — needed for debugging and `/v1/disputes`.
- `X-Unsouped-Tier` (`T0`–`T3b`), `X-Unsouped-Cache` (`HIT`/`MISS`/`BYPASS`), `X-Unsouped-Credits-Charged`, `X-Unsouped-Credits-Remaining`.
- `X-Unsouped-Region` (`eu-de-fsn1`), `X-Unsouped-Retention` (`tenant-cache-24h` | `artifact-7d` | `zero-retention`), `X-Unsouped-Boundary` (`eu-strict` | `external-serp-query`).
- `X-Unsouped-Reject-Code` — closed enum on `0 cr` rejects.

For automated testing without spending credits, use any `usp_test_*` key against deterministic sandbox URLs:
`https://test.unsouped.local/ok`, `/blocked`, `/404`, `/login-wall`, `/t3`, `/scanned-pdf`.
