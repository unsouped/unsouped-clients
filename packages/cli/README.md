# `unsouped` CLI (`npx unsouped` / `usp`)

Official agent-friendly command-line interface for [Unsouped](https://unsouped.com).

## Usage

```bash
# OAuth 2.1 loopback PKCE login or API key fallback (saved to ~/.config/unsouped/credentials.json mode 0600)
npx unsouped login
npx unsouped login --api-key "$UNSOUPED_API_KEY"

# Scrape clean Markdown, citation-style links, structured JSON, or screenshot
npx unsouped scrape https://example.com --format citations --max-credits 4 --country DE --compliance-mode strict-eu
npx unsouped scrape https://example.com --format json --schema '{"type":"object","properties":{"title":{"type":"string"}}}'
npx unsouped scrape https://example.com --format screenshot --output page.png

# Estimate cost, map site, search, parse PDF/Office docs, crawl + results, dispute, or view prices
npx unsouped estimate https://example.com
npx unsouped map https://example.com --limit 100
npx unsouped search "EU AI Act Article 53" --allow-external-search --json-envelope
npx unsouped parse ./report.pdf --mode auto --zdr
npx unsouped crawl https://docs.example.com --limit 50 --wait --json-envelope
npx unsouped crawl results <jobId> --all --json-envelope
npx unsouped dispute req_12345 "Page returned soft-block overlay"
npx unsouped prices
```

## License

MIT
