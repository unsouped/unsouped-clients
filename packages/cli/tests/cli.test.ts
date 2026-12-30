import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type MockV1ServerHandle, startMockV1Server } from "../../sdk/tests/mock-v1-server.js";
import { EXIT_CODES, getCredentialsPath, runCli } from "../src/index.js";

function createCaptureIo(env: NodeJS.ProcessEnv, openBrowser?: (url: string) => Promise<void>) {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: (chunk: string) => {
        stdout += chunk;
      },
      stderr: (chunk: string) => {
        stderr += chunk;
      },
      env,
      openBrowser,
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

describe("unsouped CLI", () => {
  let server: MockV1ServerHandle;
  let tempDir: string;

  beforeAll(async () => {
    server = await startMockV1Server();
    tempDir = await mkdtemp(join(tmpdir(), "unsouped-cli-test-"));
  });

  afterAll(async () => {
    await server.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    server.reset();
  });

  it("authenticates via --api-key fallback, tightens existing dir to 0700, and writes credentials.json 0600", async () => {
    const configDir = join(tempDir, "cfg-apikey");
    await mkdir(configDir, { recursive: true, mode: 0o755 });
    const env = { ...process.env, UNSOUPED_CONFIG_DIR: configDir };
    const cap = createCaptureIo(env);

    const code = await runCli(
      ["login", "--api-key", "usp_test_cli_key", "--base-url", server.baseUrl, "--json-envelope"],
      cap.io,
    );
    expect(code).toBe(EXIT_CODES.OK);
    const out = JSON.parse(cap.getStdout()) as {
      ok: boolean;
      data: { authenticated: boolean; sandbox: boolean; credentialsPath: string };
    };
    expect(out.ok).toBe(true);
    expect(out.data.sandbox).toBe(true);

    const dirStat = await stat(configDir);
    expect(dirStat.mode & 0o777).toBe(0o700);

    const credPath = getCredentialsPath(env);
    const fileStat = await stat(credPath);
    expect(fileStat.mode & 0o777).toBe(0o600);

    // Subsequent commands automatically reuse stored credentials + baseUrl
    const cap2 = createCaptureIo(env);
    const scrapeCode = await runCli(
      ["scrape", "https://test.unsouped.local/ok", "--json-envelope"],
      cap2.io,
    );
    expect(scrapeCode).toBe(EXIT_CODES.OK);
    const scrapeJson = JSON.parse(cap2.getStdout()) as {
      ok: boolean;
      telemetry: { creditsCharged: number };
    };
    expect(scrapeJson.ok).toBe(true);
    expect(scrapeJson.telemetry.creditsCharged).toBe(0);
  });

  it("executes OAuth 2.1 loopback PKCE (S256) with /api/auth discovery fallback, state guard, and no XSS", async () => {
    server.setOAuthDiscoveryPrefixOnly(true);
    const configDir = join(tempDir, "cfg-oauth");
    const env = { ...process.env, UNSOUPED_CONFIG_DIR: configDir };

    let capturedChallenge = "";
    let capturedMethod = "";
    let capturedResource = "";

    const cap = createCaptureIo(env, async (authorizeUrl) => {
      const parsed = new URL(authorizeUrl);
      capturedChallenge = parsed.searchParams.get("code_challenge") ?? "";
      capturedMethod = parsed.searchParams.get("code_challenge_method") ?? "";
      capturedResource = parsed.searchParams.get("resource") ?? "";
      const redirectUri = parsed.searchParams.get("redirect_uri")!;
      const state = parsed.searchParams.get("state")!;
      expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
      expect(capturedResource).toBe(server.baseUrl);

      // Rogue local request with wrong state & XSS payload MUST NOT abort login or reflect script
      const rogue = new URL(redirectUri);
      rogue.searchParams.set("error", "<script>alert(1)</script>");
      rogue.searchParams.set("state", "wrong_state");
      const rogueRes = await fetch(rogue.toString());
      expect(rogueRes.status).toBe(400);
      const rogueText = await rogueRes.text();
      expect(rogueText).not.toContain("<script>");

      // Legitimate callback with matching state succeeds cleanly
      const cb = new URL(redirectUri);
      cb.searchParams.set("code", "auth_code_pkce_42");
      cb.searchParams.set("state", state);
      const res = await fetch(cb.toString());
      expect(res.status).toBe(200);
    });

    const code = await runCli(["login", "--base-url", server.baseUrl, "--json-envelope"], cap.io);
    expect(code).toBe(EXIT_CODES.OK);
    expect(capturedMethod).toBe("S256");
    expect(capturedChallenge.length).toBeGreaterThan(20);

    // Verified fallback hit /api/auth/.well-known/oauth-authorization-server after 404 on root
    expect(server.requests.some((r) => r.path === "/.well-known/oauth-authorization-server")).toBe(true);
    expect(
      server.requests.some((r) => r.path === "/api/auth/.well-known/oauth-authorization-server"),
    ).toBe(true);

    const parsedOut = JSON.parse(cap.getStdout()) as {
      ok: boolean;
      data: { authType: string; credentialsPath: string };
    };
    expect(parsedOut.ok).toBe(true);
    expect(parsedOut.data.authType).toBe("oauth2");

    const fileStat = await stat(parsedOut.data.credentialsPath);
    expect(fileStat.mode & 0o777).toBe(0o600);

    const storedRaw = JSON.parse(await readFile(parsedOut.data.credentialsPath, "utf8")) as {
      token: string;
      refreshToken: string;
    };
    expect(storedRaw.token).toContain("usp_oauth_tok_auth_code_pkce_42_");
    expect(storedRaw.token).toContain(capturedChallenge.slice(0, 8));
    expect(storedRaw.refreshToken).toBe("usp_oauth_ref_mock");
  });

  it("supports scrape formats (md, citations, json + --schema, screenshot + --output) and compliance flags", async () => {
    const env = {
      ...process.env,
      UNSOUPED_API_KEY: "usp_live_cli_demo",
      UNSOUPED_BASE_URL: server.baseUrl,
    };

    // citations + strict-eu + zdr + country + max-credits
    const citCap = createCaptureIo(env);
    expect(
      await runCli(
        [
          "scrape",
          "https://example.com",
          "--format",
          "citations",
          "--max-credits",
          "3",
          "--country",
          "FR",
          "--zdr",
          "--strict-eu",
          "--compliance-mode",
          "standard",
        ],
        citCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    expect(citCap.getStdout()).toContain("[1]: https://example.com");
    expect(citCap.getStderr()).toContain("retention=zero-retention");

    // json with inline --schema
    const jsonCap = createCaptureIo(env);
    expect(
      await runCli(
        [
          "scrape",
          "https://example.com",
          "--format",
          "json",
          "--schema",
          '{"type":"object","properties":{"title":{"type":"string"}}}',
          "--max-credits",
          "5",
        ],
        jsonCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    expect(JSON.parse(jsonCap.getStdout())).toMatchObject({ title: "Example Page", extracted: true });

    // screenshot written as binary PNG via --output
    const pngPath = join(tempDir, "shot.png");
    const shotCap = createCaptureIo(env);
    expect(
      await runCli(
        ["scrape", "https://example.com", "--format", "screenshot", "--output", pngPath],
        shotCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    const pngBytes = await readFile(pngPath);
    expect(pngBytes[0]).toBe(0x89);
    expect(pngBytes[1]).toBe(0x50);
    expect(pngBytes[2]).toBe(0x4e);
    expect(pngBytes[3]).toBe(0x47);

    // Blocked 424 -> semantic exit code 5 + 0 cr envelope
    const blkCap = createCaptureIo(env);
    const blkCode = await runCli(
      ["scrape", "https://test.unsouped.local/blocked", "--json-envelope"],
      blkCap.io,
    );
    expect(blkCode).toBe(EXIT_CODES.BLOCKED_ZERO_CREDITS);
    const blkJson = JSON.parse(blkCap.getStdout()) as {
      ok: boolean;
      error: { status: number; code: string; creditsCharged: number };
    };
    expect(blkJson.ok).toBe(false);
    expect(blkJson.error.status).toBe(424);
    expect(blkJson.error.code).toBe("TARGET_BLOCKED");
    expect(blkJson.error.creditsCharged).toBe(0);
  });

  it("supports estimate, map, search, parse (local file), crawl --wait, dispute, and prices", async () => {
    const env = {
      ...process.env,
      UNSOUPED_API_KEY: "usp_live_cli_demo",
      UNSOUPED_BASE_URL: server.baseUrl,
    };

    // prices (no auth needed)
    const pricesCap = createCaptureIo({ UNSOUPED_BASE_URL: server.baseUrl });
    expect(await runCli(["prices", "--json-envelope"], pricesCap.io)).toBe(EXIT_CODES.OK);
    const pricesOut = JSON.parse(pricesCap.getStdout()) as {
      data: { currency: string; plans: Array<{ tier: string }> };
    };
    expect(pricesOut.data.currency).toBe("EUR");
    expect(Array.isArray(pricesOut.data.plans)).toBe(true);

    // estimate
    const estCap = createCaptureIo(env);
    expect(await runCli(["estimate", "https://example.com/t3"], estCap.io)).toBe(EXIT_CODES.OK);
    expect(estCap.getStdout()).toContain("tier=T3a");
    expect(estCap.getStdout()).toContain("confidence=high");

    // map
    const mapCap = createCaptureIo(env);
    expect(await runCli(["map", "https://example.com", "--limit", "10"], mapCap.io)).toBe(
      EXIT_CODES.OK,
    );
    expect(mapCap.getStdout()).toContain("https://example.com/docs");

    // search
    const searchCap = createCaptureIo(env);
    expect(
      await runCli(
        ["search", "GDPR web scraping", "--strict-eu", "--allow-external-search"],
        searchCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    expect(searchCap.getStdout()).toContain("https://example.eu/guide");

    // parse local file
    const samplePdf = join(tempDir, "sample.pdf");
    await writeFile(samplePdf, "%PDF-1.7 sample text");
    const parseCap = createCaptureIo(env);
    expect(await runCli(["parse", samplePdf], parseCap.io)).toBe(EXIT_CODES.OK);
    expect(parseCap.getStdout()).toContain("Parsed Multipart Document");

    // crawl --wait on paused_insufficient_credits returns PAYMENT_REQUIRED (4) and ok: false, then resume completes with OK (0)
    const crawlCap = createCaptureIo(env);
    expect(
      await runCli(
        [
          "crawl",
          "https://example.com/pause-me",
          "--wait",
          "--poll-interval",
          "5",
          "--json-envelope",
        ],
        crawlCap.io,
      ),
    ).toBe(EXIT_CODES.PAYMENT_REQUIRED);
    const crawlPaused = JSON.parse(crawlCap.getStdout()) as {
      ok: boolean;
      data: { jobId: string; status: string };
    };
    expect(crawlPaused.ok).toBe(false);
    expect(crawlPaused.data.status).toBe("paused_insufficient_credits");

    const resumeCap = createCaptureIo(env);
    expect(
      await runCli(
        [
          "crawl",
          "resume",
          crawlPaused.data.jobId,
          "--wait",
          "--poll-interval",
          "5",
          "--json-envelope",
        ],
        resumeCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    expect(JSON.parse(resumeCap.getStdout()).data.status).toBe("completed");

    // crawl results --all downloads unlocked payloads at 0 cr
    const resultsCap = createCaptureIo(env);
    expect(
      await runCli(
        ["crawl", "results", crawlPaused.data.jobId, "--all", "--limit", "1", "--json-envelope"],
        resultsCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    const resultsOut = JSON.parse(resultsCap.getStdout()) as {
      ok: boolean;
      data: { returnedCount: number; results: Array<{ markdown: string }> };
    };
    expect(resultsOut.ok).toBe(true);
    expect(resultsOut.data.returnedCount).toBe(2);
    expect(resultsOut.data.results[0]?.markdown).toContain("Artifact Markdown");

    // dispute
    const dispCap = createCaptureIo(env);
    expect(
      await runCli(["dispute", "req_mock_0001", "Captcha page slipped through"], dispCap.io),
    ).toBe(EXIT_CODES.OK);
    expect(dispCap.getStdout()).toContain("auto_refunded");
    expect(dispCap.getStdout()).toContain("creditsRefunded=1");
  });

  it("parses --flag=true/false, rejects unknown flags (exit 2), wires --respect-robots, refreshes expired OAuth tokens, and protects credentials across origins", async () => {
    const env = {
      ...process.env,
      UNSOUPED_API_KEY: "usp_live_cli_demo",
      UNSOUPED_BASE_URL: server.baseUrl,
    };

    // --help shows usp (never ixc)
    const helpCap = createCaptureIo(env);
    expect(await runCli(["--help"], helpCap.io)).toBe(EXIT_CODES.OK);
    expect(helpCap.getStdout()).toContain("usp <command>");
    expect(helpCap.getStdout()).not.toContain("ixc <command>");

    // --zdr=true, --strict-eu=true, --no-respect-robots are sent to API
    const boolCap = createCaptureIo(env);
    expect(
      await runCli(
        [
          "scrape",
          "https://example.com",
          "--zdr=true",
          "--strict-eu=true",
          "--no-respect-robots",
          "--json-envelope",
        ],
        boolCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    const scrapeReq = server.requests.filter((r) => r.path === "/v1/scrape").at(-1);
    const scrapeBody = JSON.parse(scrapeReq!.bodyText) as Record<string, unknown>;
    expect(scrapeBody.zdr).toBe(true);
    expect(scrapeBody.strictEuOnly).toBe(true);
    expect(scrapeBody.respectRobots).toBe(false);

    // Unknown flag exits 2 and makes ZERO HTTP requests
    const reqCountBefore = server.requests.length;
    const unknownCap = createCaptureIo(env);
    expect(
      await runCli(["scrape", "https://example.com", "--max-credit", "4"], unknownCap.io),
    ).toBe(EXIT_CODES.USAGE_OR_VALIDATION);
    expect(unknownCap.getStderr()).toContain("Unknown flag --max-credit");
    expect(server.requests.length).toBe(reqCountBefore);

    // Invalid --discovery exits 2
    const badDiscCap = createCaptureIo(env);
    expect(
      await runCli(["map", "https://example.com", "--discovery", "invalid"], badDiscCap.io),
    ).toBe(EXIT_CODES.USAGE_OR_VALIDATION);

    // Expired OAuth2 credentials auto-refresh via refresh_token, whoami reports winning authType,
    // empty UNSOUPED_API_KEY="" does not mask stored creds, and foreign --base-url does not leak stored token.
    const cfgDir = join(tempDir, "cfg-refresh");
    await mkdir(cfgDir, { recursive: true, mode: 0o700 });
    await writeFile(
      join(cfgDir, "credentials.json"),
      JSON.stringify({
        authType: "oauth2",
        token: "usp_oauth_expired",
        refreshToken: "ref_tok_99",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        baseUrl: server.baseUrl,
        updatedAt: new Date().toISOString(),
      }),
      { mode: 0o600 },
    );

    const refreshEnv = {
      ...process.env,
      UNSOUPED_CONFIG_DIR: cfgDir,
      UNSOUPED_API_KEY: "",
    };
    const refreshedCap = createCaptureIo(refreshEnv);
    expect(await runCli(["scrape", "https://example.com"], refreshedCap.io)).toBe(EXIT_CODES.OK);
    const refreshedScrape = server.requests.filter((r) => r.path === "/v1/scrape").at(-1);
    expect(refreshedScrape?.headers.authorization).toBe("Bearer usp_oauth_refreshed_ref_tok_99");

    // Env API key overrides stored oauth2 -> whoami reports authType: "api_key"
    const overrideCap = createCaptureIo({
      ...refreshEnv,
      UNSOUPED_API_KEY: "usp_live_override",
    });
    expect(await runCli(["whoami", "--json-envelope"], overrideCap.io)).toBe(EXIT_CODES.OK);
    expect(JSON.parse(overrideCap.getStdout()).data).toMatchObject({
      source: "env",
      authType: "api_key",
    });

    // Foreign --base-url does NOT attach stored token
    const foreignCap = createCaptureIo(refreshEnv);
    expect(
      await runCli(
        ["whoami", "--base-url", "https://foreign.example.invalid", "--json-envelope"],
        foreignCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    expect(JSON.parse(foreignCap.getStdout()).data).toMatchObject({
      authenticated: false,
      source: "none",
    });

    // --no-respect-robots=false resolves respectRobots: true, and multipart parse forwards complianceMode + respectRobots
    const negateCap = createCaptureIo(env);
    expect(
      await runCli(
        ["scrape", "https://example.com", "--no-respect-robots=false", "--json-envelope"],
        negateCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    const negateReq = server.requests.filter((r) => r.path === "/v1/scrape").at(-1);
    expect(JSON.parse(negateReq!.bodyText).respectRobots).toBe(true);

    const samplePdf = join(tempDir, "compliance.pdf");
    await writeFile(samplePdf, "%PDF-1.7 compliance test", "utf8");
    const parseFileCap = createCaptureIo(env);
    expect(
      await runCli(
        [
          "parse",
          samplePdf,
          "--mode",
          "auto",
          "--country",
          "DE",
          "--compliance-mode",
          "strict-eu",
          "--respect-robots",
          "--json-envelope",
        ],
        parseFileCap.io,
      ),
    ).toBe(EXIT_CODES.OK);
    const parseFileReq = server.requests.filter((r) => r.path === "/v1/parse").at(-1);
    expect(parseFileReq?.bodyText).toContain('name="complianceMode"');
    expect(parseFileReq?.bodyText).toContain("strict-eu");
    expect(parseFileReq?.bodyText).toContain('name="respectRobots"');
    expect(parseFileReq?.bodyText).toContain("true");

    // OAuth refresh failure: if token still has >0s left, keep using it; if expired, exit AUTH (3) with login hint
    const cfgStillValid = join(tempDir, "cfg-still-valid");
    await mkdir(cfgStillValid, { recursive: true, mode: 0o700 });
    await writeFile(
      join(cfgStillValid, "credentials.json"),
      JSON.stringify({
        authType: "oauth2",
        token: "usp_live_still_valid_30s",
        refreshToken: "ref_fail",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        baseUrl: server.baseUrl,
        updatedAt: new Date().toISOString(),
      }),
      { mode: 0o600 },
    );
    const failingRefreshFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/token")) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      return globalThis.fetch(input, init);
    };
    const stillValidCap = createCaptureIo({
      ...process.env,
      UNSOUPED_CONFIG_DIR: cfgStillValid,
      UNSOUPED_API_KEY: "",
    });
    expect(
      await runCli(["scrape", "https://example.com"], {
        ...stillValidCap.io,
        fetch: failingRefreshFetch,
      }),
    ).toBe(EXIT_CODES.OK);

    const cfgExpired = join(tempDir, "cfg-expired-fail");
    await mkdir(cfgExpired, { recursive: true, mode: 0o700 });
    await writeFile(
      join(cfgExpired, "credentials.json"),
      JSON.stringify({
        authType: "oauth2",
        token: "usp_oauth_dead",
        refreshToken: "ref_fail",
        expiresAt: new Date(Date.now() - 5_000).toISOString(),
        baseUrl: server.baseUrl,
        updatedAt: new Date().toISOString(),
      }),
      { mode: 0o600 },
    );
    const expiredFailCap = createCaptureIo({
      ...process.env,
      UNSOUPED_CONFIG_DIR: cfgExpired,
      UNSOUPED_API_KEY: "",
    });
    expect(
      await runCli(["scrape", "https://example.com"], {
        ...expiredFailCap.io,
        fetch: failingRefreshFetch,
      }),
    ).toBe(EXIT_CODES.AUTH);
    expect(expiredFailCap.getStderr()).toContain("unsouped login");
  });
});
