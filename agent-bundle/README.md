# Unsouped Agent Discovery Bundle

Portable, vendor-neutral discovery bundle for coding agents and MCP clients pointing at **`https://mcp.unsouped.com/mcp`**.

## Files

- [`plugin.json`](plugin.json) — Agent Plugin manifest (`agent-plugins.org` standard, compatible with Claude, ChatGPT/Codex Plugins, and Cursor / Grok Build).
- [`mcp.json`](mcp.json) — Remote Streamable HTTP MCP configuration documenting both authentication modes (Free accounts include 1,000 lifetime credits):
  1. **OAuth 2.1** (1-click sign-in via PKCE `S256`, dual-era `2026-07-28` CIMD + `2025-11-25` DCR)
  2. **API Key** (`Authorization: Bearer usp_live_...` or `usp_test_...`)
- [`skills/unsouped/SKILL.md`](skills/unsouped/SKILL.md) — Agent Skill following the `agentskills.io` open specification (also mirrored at repository root `SKILL.md` for `npx skills add unsouped/unsouped-clients`).
- [`server.json`](server.json) — Official MCP Registry manifest (`com.unsouped/mcp`).
- [`glama.json`](glama.json) — Glama directory ownership metadata.

## Quick Install

```bash
# Install the skill into Claude Code, Codex, Cursor, Antigravity, OpenCode, etc.
npx skills add unsouped/unsouped-clients
```
