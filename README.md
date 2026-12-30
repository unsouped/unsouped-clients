# Unsouped Clients

Official open-source **MIT** SDKs, CLI, AI framework adapters, and coding-agent discovery bundle for [**Unsouped**](https://unsouped.com) — European web data and Markdown API for AI. Pay only for usable pages (`0` credits on blocks, login walls, `404`s, or target failures).

---

## Packages

| Package | Registry | Path | Description |
|---|---|---|---|
| [`@unsouped/sdk`](packages/sdk) | npm | `packages/sdk` | Zero-dependency TypeScript/JavaScript client (ESM + CJS) for Unsouped API v1 |
| [`unsouped`](packages/cli) | npm | `packages/cli` | Agent-friendly CLI (`npx unsouped` / `usp`) with OAuth 2.1 loopback PKCE login |
| [`@unsouped/ai-sdk`](packages/ai-sdk) | npm | `packages/ai-sdk` | Vercel AI SDK tools (`scrape`, `search`, `map`, `parse`, `estimate`) |
| [`@unsouped/langchain`](packages/langchain-ts) | npm | `packages/langchain-ts` | TypeScript LangChain tools & document loader |
| [`unsouped`](python/unsouped) | PyPI | `python/unsouped` | Sync (`Unsouped`) & async (`AsyncUnsouped`) Python client with Pydantic v2 models |
| [`langchain-unsouped`](python/langchain-unsouped) | PyPI | `python/langchain-unsouped` | Standalone LangChain Python loader & tools |
| [`llama-index-unsouped`](python/llama-index-unsouped) | PyPI | `python/llama-index-unsouped` | Standalone LlamaIndex Python reader & tool spec |
| [`SKILL.md`](SKILL.md) & [`agent-bundle/`](agent-bundle) | `skills.sh` / MCP | `SKILL.md`, `agent-bundle/` | Agent Skill (`npx skills add unsouped/unsouped-clients`), `plugin.json`, `mcp.json` |
| [`plugins/antigravity/`](plugins/antigravity) | Antigravity | `plugins/antigravity` | Official Antigravity plugin (`plugin.json`, `mcp_config.json` with `/mcp/oauth` & `timeoutSeconds: 300`, `skills/unsouped/SKILL.md`) |

---

## Why Unsouped

- **Pay only for usable pages (`0 cr` on failures):** You are only charged when Unsouped returns verified, usable content. Empty or unavailable pages, `LOGIN_WALL`, `GEO_BLOCKED`, `TARGET_NOT_FOUND` (`404`/`410`), target `5xx`, timeouts (`424`), pre-flight budget caps (`422 BUDGET_EXCEEDED`), and scanned PDFs without OCR (`422 SCANNED_PDF_NO_OCR`) all charge **0 credits**.
- **EU-First & Sovereignty Boundaries:** Default processing stays in **Zone A (`eu-strict`, `eu-de-fsn1`)**, with **Zero Data Retention (`zdr: true`)**, **Strict-EU data residency (`strictEuOnly: true`)**, and **EU AI Act Art. 53(1)(c) TDM compliance (`complianceMode: "strict-eu"`)** built into every SDK and CLI flag.
- **Glass-Box Telemetry:** Every response exposes typed `X-Unsouped-*` telemetry (`requestId`, `region`, `proxyCountry`, `retention`, `boundary`, `tier`, `cache`, `creditsCharged`, `creditsRemaining`, `rejectCode`).
- **Deterministic Sandbox:** Keys prefixed with `usp_test_` hit deterministic sandbox fixtures (`https://test.unsouped.local/ok`, `/blocked`, `/404`, `/login-wall`, `/t3`, `/scanned-pdf`) with **0 credits** and zero external egress.

---

## Quickstarts

### TypeScript (`@unsouped/sdk`)

```bash
npm install @unsouped/sdk
```

```ts
import { Unsouped, UnsoupedBlockedError } from "@unsouped/sdk";

const client = new Unsouped({ apiKey: process.env.UNSOUPED_API_KEY });

try {
  const res = await client.scrape({
    url: "https://example.com",
    formats: ["markdown"],
    maxCredits: 4,
    country: "DE",
  });

  console.log(res.data.markdown);
  console.log("Tier:", res.telemetry.tier, "Credits:", res.telemetry.creditsCharged);
} catch (err) {
  if (err instanceof UnsoupedBlockedError) {
    // HTTP 424 — guaranteed 0 credits charged
    console.log("Blocked at 0 cr:", err.code, err.telemetry.requestId);
  }
}
```

### CLI (`npx unsouped` / `usp`)

```bash
# Authenticate via OAuth 2.1 browser PKCE or API key
npx unsouped login
npx unsouped login --api-key "$UNSOUPED_API_KEY"

# Scrape clean Markdown with citation links and strict-EU TDM compliance
npx unsouped scrape https://example.com --format citations --max-credits 4 --compliance-mode strict-eu

# Pre-flight estimate (0 cr)
npx unsouped estimate https://example.com

# Crawl a docs site, wait for completion, and download stored results at 0 cr
npx unsouped crawl https://docs.example.com --limit 50 --wait --json-envelope
npx unsouped crawl results <jobId> --all --json-envelope
```

### Python (`unsouped`)

```bash
pip install unsouped
```

```python
from unsouped import Unsouped, UnsoupedBlockedError

with Unsouped(api_key="usp_live_...") as client:
    try:
        res = client.scrape(
            url="https://example.com",
            formats=["markdown"],
            max_credits=4,
            country="DE",
        )
        print(res.data.markdown)
        print(res.telemetry.tier, res.telemetry.credits_charged)
    except UnsoupedBlockedError as err:
        # HTTP 424 — guaranteed 0 credits charged
        print(f"Blocked ({err.code}), credits charged: {err.credits_charged}")
```

### Vercel AI SDK (`@unsouped/ai-sdk`)

```ts
import { createUnsoupedTools } from "@unsouped/ai-sdk";

const tools = createUnsoupedTools({ apiKey: process.env.UNSOUPED_API_KEY });
// Pass `tools` directly to `generateText({ model, tools, prompt })`
```

### Coding Agents (`SKILL.md` & Hosted Remote MCP)

Install the public Agent Skill across 75+ coding agents:

```bash
npx skills add unsouped/unsouped-clients
```

Or connect directly to the hosted Remote MCP server (`https://mcp.unsouped.com/mcp` or `/mcp/oauth` — authentication required; Free accounts include 1,000 lifetime credits):
1. **1-click OAuth 2.1 (`https://mcp.unsouped.com/mcp` or `/mcp/oauth`):** Challenges unauthenticated requests with `401` + `WWW-Authenticate` `resource_metadata` (PKCE `S256`, CIMD & DCR) for 1-click browser sign-in in Antigravity, Claude, ChatGPT, Codex, Cursor, and VS Code.
2. **API Key (`https://mcp.unsouped.com/mcp`):** Pass `Authorization: Bearer usp_live_...` (or `usp_test_...` for zero-credit deterministic sandbox fixtures) for headless CI and autonomous agents.

See [`plugins/antigravity/`](plugins/antigravity) for the official Antigravity plugin bundle (`plugin.json`, `mcp_config.json` with `"timeoutSeconds": 300`, and `skills/unsouped/SKILL.md`), and [`agent-bundle/`](agent-bundle) for portable `agent-plugins.org` manifests.

---

## Development

### TypeScript workspace

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

### Python packages (using `uv`)

```bash
uv run --with-editable ./python/unsouped --with pytest --with pytest-asyncio pytest python/unsouped/tests
uv run --with-editable ./python/unsouped --with-editable ./python/langchain-unsouped --with pytest --with pytest-asyncio pytest python/langchain-unsouped/tests
uv run --with-editable ./python/unsouped --with-editable ./python/llama-index-unsouped --with pytest --with pytest-asyncio pytest python/llama-index-unsouped/tests
```

## License

MIT — see [LICENSE](LICENSE).
