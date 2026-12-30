# Unsouped Plugin for Antigravity

Official Antigravity plugin bundling the hosted **Unsouped Remote MCP server** and the **`unsouped` agent skill** for EU-first web scraping, unblocking, parallel batch extraction, web search, site mapping/crawling, and PDF/Office parsing (`0 cr` on blocks, `404`s, login walls, and scanned PDFs).

## Contents

```text
plugins/antigravity/
├── plugin.json               # Antigravity plugin manifest
├── mcp_config.json           # Streamable HTTP MCP config (/mcp/oauth + timeoutSeconds: 300)
├── assets/logo.svg           # Square monochrome Unsouped plugin icon
├── skills/unsouped/SKILL.md   # Agent skill covering all 10 Unsouped MCP tools
└── README.md                 # Install & auth guide
```

## Install

### Antigravity CLI (`agy`)

Install directly from a local clone of `unsouped-clients` (or copy this directory into `~/.gemini/config/plugins/unsouped/`):

```bash
agy plugin install ./plugins/antigravity
agy plugin validate ./plugins/antigravity --strict
```

Manage enablement at any time:

```bash
agy plugin enable unsouped
agy plugin disable unsouped
```

### Antigravity App & IDE

1. Copy this directory (`plugins/antigravity/`) to your global Antigravity plugins folder as `unsouped`:
   - **macOS / Linux:** `~/.gemini/config/plugins/unsouped/`
   - **Windows:** `%USERPROFILE%\.gemini\config\plugins\unsouped\`
   *(Or reference it from a workspace `.agents/plugins.json` entry.)*
2. Open **Customizations > Plugins > Unsouped** in the Antigravity App or IDE (refresh or restart if the desktop UI cache has not picked up the new directory yet).
3. Click **Authenticate** to sign in via OAuth 2.1 (PKCE `S256`, CIMD + DCR) and unlock all 10 tools (Free accounts include 1,000 lifetime credits).

### Standalone MCP only (without the skill)

```bash
agy mcp add --type http unsouped https://mcp.unsouped.com/mcp/oauth
```

Then set `"timeoutSeconds": 300` on the `unsouped` entry in `~/.gemini/config/mcp_config.json` (see below).

## Authentication Modes & Endpoints

Unsouped exposes two Streamable HTTP endpoints:

| Mode | Endpoint | Auth Header | Capabilities |
|---|---|---|---|
| **1-click OAuth 2.1 (default)** | `https://mcp.unsouped.com/mcp` (or `/mcp/oauth`) | Managed by Antigravity | All 10 tools, Tier 3 stealth unblocking, `json`/`screenshot`, PDF auto-routing, compliance flags |
| **API key (headless / CI)** | `https://mcp.unsouped.com/mcp` | `Authorization: Bearer usp_live_...` | Full account capabilities (or `usp_test_...` for zero-credit deterministic sandbox fixtures) |

- **OAuth 2.1 on both `/mcp` and `/mcp/oauth`:** Both endpoints require authentication and challenge unauthenticated requests with `401 Unauthorized` + RFC 9728 `WWW-Authenticate` metadata so 1-click OAuth works out of the box (`/mcp/oauth` is retained as a backwards-compatible alias). Free accounts include 1,000 lifetime credits.
- **Why `"timeoutSeconds": 300`:** Antigravity defaults to `180 s` per MCP tool call, while Tier 3 stealth scrapes and 20-URL `unsouped_batch_scrape` runs can run up to `240 s`.

### API Key Configuration Override

To authenticate with a static API key instead of OAuth, edit your installed `~/.gemini/config/plugins/unsouped/mcp_config.json`:

```json
{
  "mcpServers": {
    "unsouped": {
      "serverUrl": "https://mcp.unsouped.com/mcp",
      "headers": {
        "Authorization": "Bearer usp_live_your_key_here"
      },
      "timeoutSeconds": 300
    }
  }
}
```
