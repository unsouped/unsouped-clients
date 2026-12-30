import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly bodyText: string;
  readonly idempotencyKey?: string;
}

export interface MockV1ServerHandle {
  readonly baseUrl: string;
  readonly requests: RecordedRequest[];
  /** Configure next N requests to a path to fail with a given status + headers before succeeding. */
  enqueueFailure(
    path: string,
    spec: {
      readonly status: number;
      readonly code: string;
      readonly message: string;
      readonly failedBy?: "target" | "caller" | "platform";
      readonly retryable?: boolean;
      readonly retryAfter?: number;
      readonly rejectCode?: string;
    },
  ): void;
  /** Mark a specific Idempotency-Key as currently in-flight (returns 409 IDEMPOTENCY_IN_FLIGHT). */
  setInFlightIdempotencyKey(key: string): void;
  /** Configure OAuth discovery to return 404 at root /.well-known so /api/auth/.well-known fallback is tested. */
  setOAuthDiscoveryPrefixOnly(enabled: boolean): void;
  /** Reset recorded requests & transient queues. */
  reset(): void;
  close(): Promise<void>;
}

interface StoredJob {
  readonly kind: "crawl" | "batch";
  readonly jobId: string;
  readonly seedUrl: string;
  readonly urls: string[];
  readonly zdr: boolean;
  readonly createdAt: string;
  status:
    | "queued"
    | "running"
    | "paused_insufficient_credits"
    | "completed"
    | "partial"
    | "failed"
    | "cancelled";
  pollCount: number;
  pauseOnPoll?: number;
  resumed: boolean;
}

function readRawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function writeJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(body)),
    "X-Unsouped-Region": "eu-de-fsn1",
    ...extraHeaders,
  });
  res.end(body);
}

function makeErrorBody(params: {
  readonly id: string;
  readonly code: string;
  readonly failedBy: "target" | "caller" | "platform";
  readonly message: string;
  readonly retryable: boolean;
  readonly creditsRemaining?: number;
  readonly retryAfterSeconds?: number;
  readonly targetStatus?: number;
  readonly details?: Record<string, unknown>;
}) {
  return {
    id: params.id,
    status: "failed" as const,
    retryable: params.retryable,
    billing: {
      creditsCharged: 0 as const,
      ...(params.creditsRemaining !== undefined
        ? { creditsRemaining: params.creditsRemaining }
        : {}),
    },
    failure: {
      code: params.code,
      failedBy: params.failedBy,
      message: params.message,
      retryable: params.retryable,
      ...(params.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: params.retryAfterSeconds }
        : {}),
      ...(params.targetStatus !== undefined ? { targetStatus: params.targetStatus } : {}),
      ...(params.details ? { details: params.details } : {}),
    },
  };
}

/**
 * Starts a local HTTP server implementing the exact frozen Unsouped v1 OpenAPI 3.1 contract
 * (all 9 endpoint families, `usp_test_` sandbox fixtures, `Idempotency-Key` enforcement,
 * pause/resume async jobs, and OAuth 2.1 PKCE discovery/token endpoints).
 */
export async function startMockV1Server(): Promise<MockV1ServerHandle> {
  const requests: RecordedRequest[] = [];
  const failureQueues = new Map<
    string,
    Array<{
      status: number;
      code: string;
      message: string;
      failedBy?: "target" | "caller" | "platform";
      retryable?: boolean;
      retryAfter?: number;
      rejectCode?: string;
    }>
  >();
  const idempotencyStore = new Map<
    string,
    {
      payloadHash: string;
      status: number;
      body: unknown;
      headers: Record<string, string>;
      zdr: boolean;
    }
  >();
  const inFlightKeys = new Set<string>();
  const jobs = new Map<string, StoredJob>();
  const disputes = new Set<string>();
  let oauthDiscoveryPrefixOnly = false;
  let seq = 1;

  const nextReqId = () => `req_mock_${String(seq++).padStart(4, "0")}`;

  const server: Server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const fullUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = fullUrl.pathname;
    const rawBuf = await readRawBody(req);
    const bodyText = rawBuf.toString("utf8");
    const idempotencyKey =
      typeof req.headers["idempotency-key"] === "string"
        ? req.headers["idempotency-key"]
        : undefined;

    requests.push({
      method,
      path: pathname,
      query: fullUrl.search,
      headers: { ...req.headers },
      bodyText,
      idempotencyKey,
    });

    // OAuth 2.1 Discovery (root + Better Auth /api/auth fallback) & Token exchange
    if (
      method === "GET" &&
      (pathname === "/.well-known/oauth-authorization-server" ||
        pathname === "/api/auth/.well-known/oauth-authorization-server")
    ) {
      if (oauthDiscoveryPrefixOnly && pathname === "/.well-known/oauth-authorization-server") {
        writeJson(res, 404, { error: "not_found" });
        return;
      }
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const issuer = `http://127.0.0.1:${port}`;
      writeJson(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/api/auth/oauth2/authorize`,
        token_endpoint: `${issuer}/api/auth/oauth2/token`,
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        client_id_metadata_document_supported: true,
      });
      return;
    }

    if (method === "POST" && pathname === "/api/auth/oauth2/token") {
      const form = new URLSearchParams(bodyText);
      const grantType = form.get("grant_type") ?? "authorization_code";
      if (grantType === "refresh_token") {
        const refreshToken = form.get("refresh_token");
        if (!refreshToken) {
          writeJson(res, 400, {
            error: "invalid_request",
            error_description: "Missing refresh_token",
          });
          return;
        }
        writeJson(res, 200, {
          access_token: `usp_oauth_refreshed_${refreshToken}`,
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: `${refreshToken}_rot1`,
          scope: "openid profile email offline_access scrape:read search:read parse:read crawl:write",
        });
        return;
      }
      const code = form.get("code");
      const codeVerifier = form.get("code_verifier");
      if (!code || !codeVerifier) {
        writeJson(res, 400, {
          error: "invalid_request",
          error_description: "Missing code or PKCE verifier",
        });
        return;
      }
      const expectedChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
      writeJson(res, 200, {
        access_token: `usp_oauth_tok_${code}_${expectedChallenge.slice(0, 8)}`,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: "usp_oauth_ref_mock",
        scope: "openid profile email offline_access scrape:read search:read parse:read crawl:write",
      });
      return;
    }

    // Queued transient failures (for retry + Idempotency-Key preservation tests)
    const queue = failureQueues.get(pathname);
    if (queue && queue.length > 0) {
      const failure = queue.shift()!;
      const reqId = nextReqId();
      const hdrs: Record<string, string> = {
        "X-Unsouped-Request-Id": reqId,
        "X-Unsouped-Credits-Charged": "0",
        "X-Unsouped-Boundary": "eu-strict",
        "X-Unsouped-Retention": "tenant-cache-24h",
      };
      if (failure.retryAfter !== undefined) {
        hdrs["Retry-After"] = String(failure.retryAfter);
      }
      if (failure.rejectCode) {
        hdrs["X-Unsouped-Reject-Code"] = failure.rejectCode;
      }
      writeJson(
        res,
        failure.status,
        makeErrorBody({
          id: reqId,
          code: failure.code,
          failedBy: failure.failedBy ?? (failure.status >= 500 ? "platform" : "caller"),
          message: failure.message,
          retryable: failure.retryable ?? (failure.status === 429 || failure.status >= 500),
          retryAfterSeconds: failure.retryAfter,
        }),
        hdrs,
      );
      return;
    }

    // Public unauthenticated endpoint: GET /v1/prices
    if (method === "GET" && pathname === "/v1/prices") {
      writeJson(
        res,
        200,
        {
          currency: "EUR",
          region: "eu-de-fsn1",
          payOnlyForUnlocked: true,
          operations: {
            scrapeT0ToT2Credits: 1,
            scrapeT3Credits: 3,
            blockedOrErrorCredits: 0,
            screenshotAddonCredits: 1,
            jsonBaseAddonCredits: 2,
            jsonBaseInputTokens: 8000,
            jsonExtraInputTokensStep: 8000,
            jsonExtraStepAddonCredits: 1,
            jsonMaxInputTokens: 64000,
            mapSitemapCredits: 1,
            mapHybridAddonCredits: 1,
            searchPer10ResultsCredits: 2,
            parsePagesPerCredit: 25,
            parseMbPerCredit: 5,
            parseMaxBytes: 26214400,
          },
          plans: [
            {
              tier: "free",
              displayName: "Free",
              billingType: "free",
              priceEurCents: 0,
              annualDiscountPercent: 0,
              includedCredits: 1000,
              apiConcurrency: 2,
              dailyZeroCreditFailureCap: 100,
              maxCrawlPages: 50,
              rolloverRatio: 0,
              rolloverMaxMultiplier: 1,
              includesZdr: false,
              includesStrictEuCompliance: false,
              founding30EligibleMonthly: false,
            },
            {
              tier: "pro",
              displayName: "Pro",
              billingType: "subscription",
              priceEurCents: 8900,
              annualDiscountPercent: 20,
              includedCredits: 100000,
              apiConcurrency: 25,
              dailyZeroCreditFailureCap: 4000,
              maxCrawlPages: 2500,
              rolloverRatio: 0.25,
              rolloverMaxMultiplier: 1.25,
              includesZdr: true,
              includesStrictEuCompliance: true,
              founding30EligibleMonthly: true,
            },
          ],
          keyless: {
            requestsPerHourPerSubnet: 15,
            requestsPerDayPerSubnet: 50,
            dailyZeroCreditFailureCap: 25,
            allowedTiers: ["T0", "T1", "T2"],
          },
          freeTierLifetimeCaps: {
            credits: 1000,
            tier3aUnlocks: 50,
            jsonExtractions: 50,
            tier3bEnabled: false,
          },
          foundingPromo: {
            code: "FOUNDING30",
            discountPercent: 30,
            durationMonths: 12,
            maxRedemptions: 50,
            eligiblePlansMonthlyOnly: ["builder", "pro"],
          },
        },
        {
          "X-Unsouped-Request-Id": nextReqId(),
          "X-Unsouped-Proxy-Country": "none",
          "X-Unsouped-Boundary": "eu-strict",
          "X-Unsouped-Retention": "zero-retention",
          "X-Unsouped-Cache": "BYPASS",
          "X-Unsouped-Credits-Charged": "0",
        },
      );
      return;
    }

    // Auth check for all other /v1/* endpoints
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      const reqId = nextReqId();
      writeJson(
        res,
        401,
        makeErrorBody({
          id: reqId,
          code: "UNAUTHORIZED",
          failedBy: "caller",
          message: "Missing Bearer API key",
          retryable: false,
        }),
        { "X-Unsouped-Request-Id": reqId, "X-Unsouped-Credits-Charged": "0" },
      );
      return;
    }
    const token = authHeader.slice("Bearer ".length).trim();
    if (token === "invalid_key") {
      const reqId = nextReqId();
      writeJson(
        res,
        401,
        makeErrorBody({
          id: reqId,
          code: "UNAUTHORIZED",
          failedBy: "caller",
          message: "Invalid API key",
          retryable: false,
        }),
        { "X-Unsouped-Request-Id": reqId, "X-Unsouped-Credits-Charged": "0" },
      );
      return;
    }
    if (token === "usp_live_empty_wallet") {
      const reqId = nextReqId();
      writeJson(
        res,
        402,
        makeErrorBody({
          id: reqId,
          code: "INSUFFICIENT_CREDITS",
          failedBy: "caller",
          message: "Wallet balance is insufficient for this request",
          retryable: false,
          creditsRemaining: 0,
        }),
        {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Credits-Charged": "0",
          "X-Unsouped-Credits-Remaining": "0",
        },
      );
      return;
    }

    const isSandbox = token.startsWith("usp_test_");
    const isMultipart = (req.headers["content-type"] ?? "").includes("multipart/form-data");
    const payload =
      !isMultipart && bodyText.trim() !== ""
        ? (JSON.parse(bodyText) as Record<string, unknown>)
        : {};

    // Idempotency-Key enforcement for mutating endpoints
    if (idempotencyKey && (method === "POST" || method === "DELETE")) {
      if (inFlightKeys.has(idempotencyKey)) {
        const reqId = nextReqId();
        writeJson(
          res,
          409,
          makeErrorBody({
            id: reqId,
            code: "IDEMPOTENCY_IN_FLIGHT",
            failedBy: "caller",
            message: "An identical request with this Idempotency-Key is still in flight",
            retryable: true,
            retryAfterSeconds: 0,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Credits-Charged": "0",
            "Retry-After": "0",
          },
        );
        return;
      }

      const payloadHash = createHash("sha256")
        .update(`${method}:${pathname}:${bodyText}`)
        .digest("hex");
      const existing = idempotencyStore.get(idempotencyKey);
      if (existing) {
        if (existing.payloadHash !== payloadHash) {
          const reqId = nextReqId();
          writeJson(
            res,
            422,
            makeErrorBody({
              id: reqId,
              code: "IDEMPOTENCY_PAYLOAD_MISMATCH",
              failedBy: "caller",
              message: "Idempotency-Key was previously used with a different request payload",
              retryable: false,
            }),
            { "X-Unsouped-Request-Id": reqId, "X-Unsouped-Credits-Charged": "0" },
          );
          return;
        }
        if (existing.zdr) {
          const reqId = nextReqId();
          writeJson(
            res,
            409,
            makeErrorBody({
              id: reqId,
              code: "IDEMPOTENCY_ZDR_NO_REPLAY",
              failedBy: "caller",
              message: "Response body cannot be replayed under Zero Data Retention (ZDR)",
              retryable: false,
            }),
            {
              "X-Unsouped-Request-Id": reqId,
              "X-Unsouped-Retention": "zero-retention",
              "X-Unsouped-Credits-Charged": "0",
            },
          );
          return;
        }
        writeJson(res, existing.status, existing.body, existing.headers);
        return;
      }
    }

    const storeAndRespond = (
      status: number,
      body: unknown,
      headers: Record<string, string>,
      zdr = false,
    ) => {
      if (
        idempotencyKey &&
        (method === "POST" || method === "DELETE") &&
        status < 500 &&
        status !== 429
      ) {
        const payloadHash = createHash("sha256")
          .update(`${method}:${pathname}:${bodyText}`)
          .digest("hex");
        idempotencyStore.set(idempotencyKey, { payloadHash, status, body, headers, zdr });
      }
      writeJson(res, status, body, headers);
    };

    // POST /v1/scrape
    if (method === "POST" && pathname === "/v1/scrape") {
      const targetUrl = String(payload.url ?? "");
      const formats = (Array.isArray(payload.formats) ? payload.formats : ["markdown"]) as string[];
      const maxCredits = typeof payload.maxCredits === "number" ? payload.maxCredits : 3;
      const zdr = payload.zdr === true;
      const strictEuOnly = payload.strictEuOnly === true;
      const complianceMode = (
        payload.complianceMode === "strict-eu" ? "strict-eu" : "standard"
      ) as "standard" | "strict-eu";
      const country = typeof payload.country === "string" ? payload.country : "DE";
      const reqId = nextReqId();

      if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
        storeAndRespond(
          422,
          makeErrorBody({
            id: reqId,
            code: "INVALID_URL_SCHEME",
            failedBy: "caller",
            message: "Only http:// and https:// URLs are allowed",
            retryable: false,
            creditsRemaining: 1000,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Credits-Charged": "0",
            "X-Unsouped-Boundary": "eu-strict",
          },
          zdr,
        );
        return;
      }

      if (targetUrl.includes("/tdm-opt-out") && complianceMode === "strict-eu") {
        storeAndRespond(
          422,
          makeErrorBody({
            id: reqId,
            code: "TDM_OPT_OUT_BLOCKED",
            failedBy: "caller",
            message: "Target declares TDM-Reservation: 1 under strict-eu compliance mode",
            retryable: false,
            creditsRemaining: 995,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Reject-Code": "TDM_OPT_OUT_BLOCKED",
            "X-Unsouped-Credits-Charged": "0",
            "X-Unsouped-Credits-Remaining": "995",
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Retention": zdr ? "zero-retention" : "tenant-cache-24h",
          },
          zdr,
        );
        return;
      }

      if (targetUrl === "https://test.unsouped.local/blocked" || targetUrl.includes("/blocked")) {
        storeAndRespond(
          424,
          makeErrorBody({
            id: reqId,
            code: "TARGET_BLOCKED",
            failedBy: "target",
            message: "Anti-bot challenge could not be bypassed; 0 credits charged",
            retryable: true,
            targetStatus: 403,
            creditsRemaining: isSandbox ? 1000 : 995,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Tier": "T3a",
            "X-Unsouped-Cache": "MISS",
            "X-Unsouped-Reject-Code": "TARGET_BLOCKED",
            "X-Unsouped-Credits-Charged": "0",
            "X-Unsouped-Credits-Remaining": isSandbox ? "1000" : "995",
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Retention": zdr ? "zero-retention" : "tenant-cache-24h",
            "X-Unsouped-Proxy-Country": country,
          },
          zdr,
        );
        return;
      }

      if (targetUrl === "https://test.unsouped.local/login-wall") {
        storeAndRespond(
          424,
          makeErrorBody({
            id: reqId,
            code: "LOGIN_WALL",
            failedBy: "target",
            message: "Target requires authentication; 0 credits charged",
            retryable: false,
            targetStatus: 401,
            creditsRemaining: 1000,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Tier": "T2",
            "X-Unsouped-Cache": "MISS",
            "X-Unsouped-Reject-Code": "LOGIN_WALL",
            "X-Unsouped-Credits-Charged": "0",
            "X-Unsouped-Credits-Remaining": "1000",
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Retention": "tenant-cache-24h",
          },
          zdr,
        );
        return;
      }

      if (targetUrl === "https://test.unsouped.local/404") {
        storeAndRespond(
          424,
          makeErrorBody({
            id: reqId,
            code: "TARGET_NOT_FOUND",
            failedBy: "target",
            message: "Target returned HTTP 404; 0 credits charged",
            retryable: false,
            targetStatus: 404,
            creditsRemaining: 1000,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Tier": "T1",
            "X-Unsouped-Cache": "MISS",
            "X-Unsouped-Reject-Code": "TARGET_NOT_FOUND",
            "X-Unsouped-Credits-Charged": "0",
            "X-Unsouped-Credits-Remaining": "1000",
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Retention": "tenant-cache-24h",
          },
          zdr,
        );
        return;
      }

      const needsT3 = targetUrl === "https://test.unsouped.local/t3" || targetUrl.includes("/t3");
      const screenshotCost = formats.includes("screenshot") ? 1 : 0;
      const jsonCost = formats.includes("json") ? 2 : 0;
      const baseCost = needsT3 ? 3 : 1;
      const totalCost = baseCost + screenshotCost + jsonCost;

      if (maxCredits < totalCost) {
        storeAndRespond(
          422,
          makeErrorBody({
            id: reqId,
            code: "BUDGET_EXCEEDED",
            failedBy: "caller",
            message: `Request requires ${totalCost} credits but maxCredits is ${maxCredits}`,
            retryable: false,
            creditsRemaining: 995,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Tier": needsT3 ? "T2" : "T1",
            "X-Unsouped-Reject-Code": "BUDGET_EXCEEDED",
            "X-Unsouped-Credits-Charged": "0",
            "X-Unsouped-Credits-Remaining": "995",
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Retention": zdr ? "zero-retention" : "tenant-cache-24h",
          },
          zdr,
        );
        return;
      }

      const retainLinks = (payload.markdown as { retainLinks?: string } | undefined)?.retainLinks;
      const md =
        retainLinks === "citations"
          ? `# Example Page\n\nClean content with citations [1].\n\n[1]: ${targetUrl}`
          : `# Example Page\n\nClean extracted Markdown from ${targetUrl}.`;

      const data: Record<string, unknown> = {
        url: targetUrl,
        finalUrl: targetUrl,
        targetStatus: 200,
        title: isSandbox ? "Unsouped Sandbox Fixture" : "Example Page",
      };
      if (formats.includes("markdown")) data.markdown = md;
      if (formats.includes("html")) data.html = `<h1>Example Page</h1><p>${targetUrl}</p>`;
      if (formats.includes("rawHtml")) {
        data.rawHtml = `<!doctype html><html><body><h1>Example Page</h1></body></html>`;
      }
      if (formats.includes("links")) data.links = [`${targetUrl}/docs`, `${targetUrl}/pricing`];
      if (formats.includes("screenshot")) {
        data.screenshot =
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        data.screenshotFormat = "png";
      }
      if (formats.includes("json")) {
        data.json = { title: "Example Page", url: targetUrl, extracted: true };
      }

      const charged = isSandbox ? 0 : totalCost;
      const tier = needsT3 ? "T3a" : "T1";
      const retention = zdr ? "zero-retention" : "tenant-cache-24h";
      const cacheStatus = zdr ? "BYPASS" : "MISS";

      storeAndRespond(
        200,
        {
          id: reqId,
          status: "unlocked",
          data,
          metadata: {
            partial: false,
            timedOutFormats: [],
            sandbox: isSandbox,
            ...(formats.includes("json")
              ? {
                  llm: {
                    provider: isSandbox ? "sandbox" : "openrouter-eu",
                    model: "mistralai/mistral-small-3.2-24b-instruct",
                    region: "eu-de-fsn1",
                    endpointHost: "eu.openrouter.ai",
                    zdrEnforced: true,
                    disableCache: true,
                    maxInputTokens: 16000,
                    inputTokens: 512,
                    outputTokens: 64,
                    preSlicedBytes: 2048,
                    truncated: false,
                    latencyMs: 42,
                  },
                }
              : {}),
            tdmSignals: {
              robotsAllowed: true,
              robotsAiOptOut: false,
              crawlDelaySeconds: null,
              tdmReservation: false,
              tdmPolicyUrl: null,
              contentUsageAi: "unspecified",
              contentUsageTdm: "unspecified",
              contentSignalAiTrain: "unspecified",
              contentSignalSearch: "unspecified",
              http402PayPerCrawl: false,
            },
          },
          billing: {
            creditsCharged: charged,
            creditsRemaining: 1000 - charged,
            breakdown: {
              scrape: isSandbox ? 0 : baseCost,
              screenshot: isSandbox ? 0 : screenshotCost,
              json: isSandbox ? 0 : jsonCost,
            },
          },
          execution: {
            tier,
            region: "eu-de-fsn1",
            proxyCountry: country,
            retention,
            boundary: "eu-strict",
            cache: cacheStatus,
            complianceMode,
            zdr,
            strictEuOnly,
            latencyMs: 12,
            tiersAttempted: needsT3 ? ["T1", "T2", "T3a"] : ["T1"],
          },
        },
        {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Region": "eu-de-fsn1",
          "X-Unsouped-Proxy-Country": country,
          "X-Unsouped-Retention": retention,
          "X-Unsouped-Boundary": "eu-strict",
          "X-Unsouped-Tier": tier,
          "X-Unsouped-Cache": cacheStatus,
          "X-Unsouped-Credits-Charged": String(charged),
          "X-Unsouped-Credits-Remaining": String(1000 - charged),
        },
        zdr,
      );
      return;
    }

    // POST /v1/estimate
    if (method === "POST" && pathname === "/v1/estimate") {
      const targetUrl = String(payload.url ?? "https://example.com");
      const domain = new URL(targetUrl).hostname;
      const needsT3 = targetUrl.includes("/t3");
      const formats = Array.isArray(payload.formats) ? (payload.formats as string[]) : ["markdown"];
      const addons =
        (formats.includes("screenshot") ? 1 : 0) + (formats.includes("json") ? 2 : 0);
      const min = needsT3 ? 3 : 1;
      const max = 3;
      const reqId = nextReqId();

      writeJson(
        res,
        200,
        {
          id: reqId,
          domain,
          pathBucket: "root",
          tierHint: needsT3 ? "T3a" : "T1",
          wafFamily: needsT3 ? "cloudflare" : "none",
          confidenceBand: "high",
          chronicallyBlocked: false,
          creditRange: {
            min,
            max,
            addons,
            totalMin: min + addons,
            totalMax: max + addons,
          },
        },
        {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Proxy-Country": "none",
          "X-Unsouped-Boundary": "eu-strict",
          "X-Unsouped-Retention": "zero-retention",
          "X-Unsouped-Cache": "BYPASS",
          "X-Unsouped-Credits-Charged": "0",
          "X-Unsouped-Credits-Remaining": "1000",
        },
      );
      return;
    }

    // POST /v1/map
    if (method === "POST" && pathname === "/v1/map") {
      const targetUrl = String(payload.url ?? "https://example.com");
      const discovery = (payload.discovery === "hybrid" ? "hybrid" : "sitemap") as
        | "sitemap"
        | "hybrid";
      const zdr = payload.zdr === true;
      const strictEuOnly = payload.strictEuOnly === true;
      const allowExternal = payload.allowExternalSearch === true;
      const reqId = nextReqId();

      if (discovery === "hybrid" && (zdr || strictEuOnly) && !allowExternal) {
        storeAndRespond(
          422,
          makeErrorBody({
            id: reqId,
            code: "PRIVACY_BOUNDARY_VIOLATION",
            failedBy: "caller",
            message:
              "Hybrid map uses Zone B external search; pass allowExternalSearch: true to opt in",
            retryable: false,
            creditsRemaining: 1000,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Reject-Code": "PRIVACY_BOUNDARY_VIOLATION",
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Credits-Charged": "0",
          },
          zdr,
        );
        return;
      }

      const charged = isSandbox ? 0 : discovery === "hybrid" ? 2 : 1;
      const urls = [targetUrl, `${targetUrl}/docs`, `${targetUrl}/pricing`];
      const boundary = discovery === "hybrid" ? "external-serp-query" : "eu-strict";

      storeAndRespond(
        200,
        {
          id: reqId,
          status: "completed",
          data: {
            url: targetUrl,
            discovery,
            urls,
            totalUrls: urls.length,
          },
          metadata: {
            sandbox: isSandbox,
            boundary,
            serpUsed: discovery === "hybrid",
            warnings: [],
          },
          billing: {
            creditsCharged: charged,
            creditsRemaining: 1000 - charged,
          },
        },
        {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Boundary": boundary,
          "X-Unsouped-Retention": zdr ? "zero-retention" : "tenant-cache-24h",
          "X-Unsouped-Credits-Charged": String(charged),
          "X-Unsouped-Credits-Remaining": String(1000 - charged),
        },
        zdr,
      );
      return;
    }

    // POST /v1/search
    if (method === "POST" && pathname === "/v1/search") {
      const query = String(payload.query ?? "");
      const zdr = payload.zdr === true;
      const strictEuOnly = payload.strictEuOnly === true;
      const allowExternal = payload.allowExternalSearch === true;
      const scrapeResults = payload.scrapeResults === true;
      const reqId = nextReqId();

      if ((zdr || strictEuOnly) && !allowExternal) {
        storeAndRespond(
          422,
          makeErrorBody({
            id: reqId,
            code: "PRIVACY_BOUNDARY_VIOLATION",
            failedBy: "caller",
            message:
              "Search crosses Zone B; set allowExternalSearch: true to permit external SERP query",
            retryable: false,
            creditsRemaining: 1000,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Reject-Code": "PRIVACY_BOUNDARY_VIOLATION",
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Credits-Charged": "0",
          },
          zdr,
        );
        return;
      }

      const searchCost = isSandbox ? 0 : 2;
      const scrapeCost = scrapeResults && !isSandbox ? 1 : 0;
      const totalCharged = searchCost + scrapeCost;

      storeAndRespond(
        200,
        {
          id: reqId,
          status: "completed",
          data: {
            query,
            results: [
              {
                position: 1,
                title: `Result for ${query}`,
                url: "https://example.eu/guide",
                snippet: `Authoritative EU guide for ${query}.`,
                ...(scrapeResults
                  ? {
                      scraped: {
                        unlocked: true,
                        tier: "T1",
                        markdown: `# Scraped result for ${query}\n\n${"x".repeat(8000)}`,
                        creditsCharged: scrapeCost,
                      },
                    }
                  : {}),
              },
            ],
            totalResults: 1,
          },
          metadata: {
            sandbox: isSandbox,
            boundary: "external-serp-query",
            serpTier: payload.serpTier === "eu_dpa" ? "eu_dpa" : "standard",
            provider: isSandbox ? "sandbox" : "serper",
            failoverTriggered: false,
            warnings: [],
          },
          billing: {
            creditsCharged: totalCharged,
            creditsRemaining: 1000 - totalCharged,
            breakdown: {
              search: searchCost,
              scrapeResults: scrapeCost,
            },
          },
        },
        {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Boundary": "external-serp-query",
          "X-Unsouped-Retention": zdr ? "zero-retention" : "tenant-cache-24h",
          "X-Unsouped-Credits-Charged": String(totalCharged),
          "X-Unsouped-Credits-Remaining": String(1000 - totalCharged),
        },
        zdr,
      );
      return;
    }

    // POST /v1/parse (JSON URL or multipart file)
    if (method === "POST" && pathname === "/v1/parse") {
      const reqId = nextReqId();
      if (isMultipart) {
        const scanned = bodyText.includes("SCANNED_EMPTY_PDF");
        if (scanned) {
          storeAndRespond(
            422,
            makeErrorBody({
              id: reqId,
              code: "SCANNED_PDF_NO_OCR",
              failedBy: "caller",
              message: "Uploaded PDF contains no embedded text layer; 0 credits charged",
              retryable: false,
              creditsRemaining: 1000,
            }),
            {
              "X-Unsouped-Request-Id": reqId,
              "X-Unsouped-Reject-Code": "SCANNED_PDF_NO_OCR",
              "X-Unsouped-Boundary": "eu-strict",
              "X-Unsouped-Credits-Charged": "0",
            },
          );
          return;
        }
        const md = "# Parsed Multipart Document\n\nExtracted text from uploaded file.";
        const charged = isSandbox ? 0 : 1;
        storeAndRespond(
          200,
          {
            id: reqId,
            status: "parsed",
            data: {
              kind: "pdf",
              pageCount: 2,
              sizeBytes: rawBuf.length,
              markdown: md,
              text: md,
            },
            metadata: {
              sandbox: isSandbox,
              zdr: false,
              retention: "tenant-cache-24h",
              responseSha256: createHash("sha256").update(md).digest("hex"),
            },
            billing: {
              creditsCharged: charged,
              creditsRemaining: 1000 - charged,
            },
          },
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Retention": "tenant-cache-24h",
            "X-Unsouped-Credits-Charged": String(charged),
            "X-Unsouped-Credits-Remaining": String(1000 - charged),
          },
        );
        return;
      }

      const targetUrl = String(payload.url ?? "");
      const zdr = payload.zdr === true;
      if (targetUrl === "https://test.unsouped.local/scanned-pdf") {
        storeAndRespond(
          422,
          makeErrorBody({
            id: reqId,
            code: "SCANNED_PDF_NO_OCR",
            failedBy: "caller",
            message: "PDF has no embedded text layer; OCR is disabled in v1 (0 cr)",
            retryable: false,
            creditsRemaining: 1000,
          }),
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Reject-Code": "SCANNED_PDF_NO_OCR",
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Credits-Charged": "0",
          },
        );
        return;
      }

      const md = `# Parsed Document\n\nSource: ${targetUrl}`;
      const charged = isSandbox ? 0 : 1;
      const retention = zdr ? "zero-retention" : "tenant-cache-24h";
      storeAndRespond(
        200,
        {
          id: reqId,
          status: "parsed",
          data: {
            kind: "pdf",
            pageCount: 12,
            sizeBytes: 24576,
            markdown: md,
            text: md,
          },
          metadata: {
            sandbox: isSandbox,
            zdr,
            retention,
            responseSha256: createHash("sha256").update(md).digest("hex"),
          },
          billing: {
            creditsCharged: charged,
            creditsRemaining: 1000 - charged,
          },
        },
        {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Boundary": "eu-strict",
          "X-Unsouped-Retention": retention,
          "X-Unsouped-Credits-Charged": String(charged),
          "X-Unsouped-Credits-Remaining": String(1000 - charged),
        },
        zdr,
      );
      return;
    }

    // POST /v1/disputes
    if (method === "POST" && pathname === "/v1/disputes") {
      const requestId = String(payload.requestId ?? "");
      const reqId = nextReqId();
      if (disputes.has(requestId)) {
        writeJson(
          res,
          409,
          makeErrorBody({
            id: reqId,
            code: "DISPUTE_ALREADY_EXISTS",
            failedBy: "caller",
            message: `A dispute for ${requestId} has already been submitted`,
            retryable: false,
            creditsRemaining: 1001,
          }),
          { "X-Unsouped-Request-Id": reqId, "X-Unsouped-Credits-Charged": "0" },
        );
        return;
      }
      disputes.add(requestId);
      storeAndRespond(
        200,
        {
          id: `dsp_${seq++}`,
          requestId,
          status: "auto_refunded",
          creditsRefunded: 1,
          bucketId: "bkt_mock_1",
          refundedToOriginalBucket: true,
          resolutionNote: "Deterministic re-classification confirmed soft-block; 1 credit refunded",
          verdict: "SOFT_BLOCK",
          billing: {
            creditsCharged: 0,
            creditsRemaining: 1001,
          },
        },
        {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Boundary": "eu-strict",
          "X-Unsouped-Credits-Charged": "0",
          "X-Unsouped-Credits-Remaining": "1001",
        },
      );
      return;
    }

    // POST /v1/crawl
    if (method === "POST" && pathname === "/v1/crawl") {
      const targetUrl = String(payload.url ?? "https://example.com");
      const reqId = nextReqId();
      const jobId = `job_crawl_${seq++}`;
      const zdr = payload.zdr === true;
      const retention = zdr ? "zero-retention" : "artifact-7d";
      const createdAt = new Date().toISOString();
      const shouldPause = targetUrl.includes("pause-me");
      jobs.set(jobId, {
        kind: "crawl",
        jobId,
        seedUrl: targetUrl,
        urls: [targetUrl, `${targetUrl}/page-2`],
        zdr,
        createdAt,
        status: "queued",
        pollCount: 0,
        pauseOnPoll: shouldPause ? 1 : undefined,
        resumed: false,
      });
      storeAndRespond(
        202,
        {
          id: reqId,
          jobId,
          status: "queued",
          seedUrl: targetUrl,
          zdr,
          retention,
          createdAt,
          billing: {
            creditsCharged: 0,
            creditsRemaining: 1000,
          },
        },
        {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Boundary": "eu-strict",
          "X-Unsouped-Retention": retention,
          "X-Unsouped-Credits-Charged": "0",
          "X-Unsouped-Credits-Remaining": "1000",
        },
        zdr,
      );
      return;
    }

    // POST /v1/batch
    if (method === "POST" && pathname === "/v1/batch") {
      const urls = Array.isArray(payload.urls) ? (payload.urls as string[]) : [];
      const reqId = nextReqId();
      const jobId = `job_batch_${seq++}`;
      const zdr = payload.zdr === true;
      const retention = zdr ? "zero-retention" : "artifact-7d";
      const createdAt = new Date().toISOString();
      const shouldPause = urls.some((u) => u.includes("pause-me"));
      jobs.set(jobId, {
        kind: "batch",
        jobId,
        seedUrl: urls[0] ?? "https://example.com",
        urls,
        zdr,
        createdAt,
        status: "queued",
        pollCount: 0,
        pauseOnPoll: shouldPause ? 1 : undefined,
        resumed: false,
      });
      storeAndRespond(
        202,
        {
          id: reqId,
          jobId,
          status: "queued",
          totalItems: urls.length,
          zdr,
          retention,
          createdAt,
          billing: {
            creditsCharged: 0,
            creditsRemaining: 1000,
          },
        },
        {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Boundary": "eu-strict",
          "X-Unsouped-Retention": retention,
          "X-Unsouped-Credits-Charged": "0",
          "X-Unsouped-Credits-Remaining": "1000",
        },
        zdr,
      );
      return;
    }

    // Async job GET / DELETE / POST .../resume / GET .../results
    const jobMatch = pathname.match(/^\/v1\/(crawl|batch)\/([^/]+)(\/resume|\/results)?$/);
    if (jobMatch) {
      const kind = jobMatch[1] as "crawl" | "batch";
      const jobId = decodeURIComponent(jobMatch[2]!);
      const isResume = jobMatch[3] === "/resume";
      const isResults = jobMatch[3] === "/results";
      const job = jobs.get(jobId);
      const reqId = nextReqId();

      if (!job || job.kind !== kind) {
        writeJson(
          res,
          404,
          makeErrorBody({
            id: reqId,
            code: "NOT_FOUND",
            failedBy: "caller",
            message: `Job ${jobId} not found`,
            retryable: false,
            creditsRemaining: 1000,
          }),
          { "X-Unsouped-Request-Id": reqId, "X-Unsouped-Credits-Charged": "0" },
        );
        return;
      }

      const retention = job.zdr ? "zero-retention" : "artifact-7d";

      if (method === "GET" && isResults) {
        if (isSandbox) {
          writeJson(
            res,
            403,
            makeErrorBody({
              id: reqId,
              code: "FORBIDDEN",
              failedBy: "caller",
              message: "Sandbox API keys cannot download live job results.",
              retryable: false,
              creditsRemaining: 1000,
            }),
            { "X-Unsouped-Request-Id": reqId, "X-Unsouped-Credits-Charged": "0" },
          );
          return;
        }
        if (job.zdr) {
          writeJson(
            res,
            403,
            makeErrorBody({
              id: reqId,
              code: "ZDR_ARTIFACTS_UNAVAILABLE",
              failedBy: "caller",
              message:
                "Results are not stored when No data stored is enabled. Deliveries were sent to your webhook only.",
              retryable: false,
              creditsRemaining: 1000,
            }),
            {
              "X-Unsouped-Request-Id": reqId,
              "X-Unsouped-Retention": "zero-retention",
              "X-Unsouped-Credits-Charged": "0",
            },
          );
          return;
        }
        const limitParam = Number.parseInt(fullUrl.searchParams.get("limit") ?? "200", 10);
        const offsetParam = Number.parseInt(fullUrl.searchParams.get("offset") ?? "0", 10);
        const allResults = job.urls.map((u, idx) => ({
          kind,
          jobId: job.jobId,
          pageId: `${kind === "crawl" ? "page" : "item"}_${idx + 1}`,
          url: u,
          finalUrl: u,
          ...(kind === "crawl" ? { depth: idx === 0 ? 0 : 1 } : { itemIndex: idx }),
          tier: "T1",
          statusCode: 200,
          creditsCharged: 1,
          markdown: `# Example Page\n\nArtifact Markdown for ${u}.`,
          fetchedAt: job.createdAt,
        }));
        const slice = allResults.slice(offsetParam, offsetParam + limitParam);
        const hasMore = offsetParam + slice.length < allResults.length;
        const nextOffset = hasMore ? offsetParam + slice.length : null;

        writeJson(
          res,
          200,
          {
            id: reqId,
            jobId: job.jobId,
            kind,
            totalAvailable: allResults.length,
            returnedCount: slice.length,
            skippedCount: 0,
            skippedItems: [],
            hasMore,
            nextOffset,
            truncated: hasMore,
            truncatedReason: hasMore ? "page_limit" : null,
            results: slice,
          },
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Retention": "artifact-7d",
            "X-Unsouped-Credits-Charged": "0",
            "X-Unsouped-Results-Truncated": hasMore ? "true" : "false",
          },
        );
        return;
      }

      if (method === "DELETE" && !isResume) {
        job.status = "cancelled";
        writeJson(
          res,
          200,
          {
            id: reqId,
            jobId: job.jobId,
            status: "cancelled",
            cancelled: true,
          },
          {
            "X-Unsouped-Request-Id": reqId,
            "X-Unsouped-Boundary": "eu-strict",
            "X-Unsouped-Retention": retention,
            "X-Unsouped-Credits-Charged": "0",
          },
        );
        return;
      }

      if (method === "POST" && isResume) {
        job.resumed = true;
        job.status = "queued";
        const body =
          kind === "crawl"
            ? {
                id: reqId,
                jobId: job.jobId,
                status: "queued",
                seedUrl: job.seedUrl,
                zdr: job.zdr,
                retention,
                createdAt: job.createdAt,
                billing: { creditsCharged: 0, creditsRemaining: 1000 },
              }
            : {
                id: reqId,
                jobId: job.jobId,
                status: "queued",
                totalItems: job.urls.length,
                zdr: job.zdr,
                retention,
                createdAt: job.createdAt,
                billing: { creditsCharged: 0, creditsRemaining: 1000 },
              };
        writeJson(res, 202, body, {
          "X-Unsouped-Request-Id": reqId,
          "X-Unsouped-Boundary": "eu-strict",
          "X-Unsouped-Retention": retention,
          "X-Unsouped-Credits-Charged": "0",
          "X-Unsouped-Credits-Remaining": "1000",
        });
        return;
      }

      if (method === "GET" && !isResume) {
        job.pollCount += 1;
        if (job.status !== "cancelled" && job.status !== "completed") {
          if (job.pauseOnPoll && !job.resumed && job.pollCount >= job.pauseOnPoll) {
            job.status = "paused_insufficient_credits";
          } else if (job.pollCount >= 2) {
            job.status = "completed";
          } else {
            job.status = "running";
          }
        }
      }

      const completedCount =
        job.status === "completed"
          ? job.urls.length
          : job.status === "paused_insufficient_credits"
            ? 1
            : 0;
      const nowIso = new Date().toISOString();
      const limitParam = Number.parseInt(fullUrl.searchParams.get("limit") ?? "100", 10);
      const offsetParam = Number.parseInt(fullUrl.searchParams.get("offset") ?? "0", 10);
      const sliceUrls = job.urls.slice(0, completedCount).slice(offsetParam, offsetParam + limitParam);

      const body =
        kind === "crawl"
          ? {
              id: reqId,
              jobId: job.jobId,
              status: job.status,
              seedUrl: job.seedUrl,
              zdr: job.zdr,
              retention,
              pagesDiscovered: job.urls.length,
              pagesCompleted: completedCount,
              pagesFailed: 0,
              creditsSpent: completedCount,
              pausedAt: job.status === "paused_insufficient_credits" ? nowIso : null,
              resumeDeadlineAt: job.status === "paused_insufficient_credits" ? nowIso : null,
              createdAt: job.createdAt,
              updatedAt: nowIso,
              completedAt: job.status === "completed" ? nowIso : null,
              zdrMetadataOnly: job.zdr,
              ...(job.zdr ? { note: "Zero Data Retention (ZDR) is active: metadata only." } : {}),
              pages: sliceUrls.map((u, idx) => ({
                id: `page_${offsetParam + idx + 1}`,
                url: u,
                depth: idx === 0 ? 0 : 1,
                status: "unlocked",
                tier: "T1",
                statusCode: 200,
                rejectCode: null,
                creditsCharged: 1,
                ...(!job.zdr
                  ? {
                      artifactKey: `crawl/org/${job.jobId}/page_${offsetParam + idx + 1}.zst`,
                      artifactExpiresAt: nowIso,
                    }
                  : {}),
              })),
            }
          : {
              id: reqId,
              jobId: job.jobId,
              status: job.status,
              zdr: job.zdr,
              retention,
              totalItems: job.urls.length,
              completedItems: completedCount,
              failedItems: 0,
              creditsSpent: completedCount,
              pausedAt: job.status === "paused_insufficient_credits" ? nowIso : null,
              resumeDeadlineAt: job.status === "paused_insufficient_credits" ? nowIso : null,
              createdAt: job.createdAt,
              updatedAt: nowIso,
              completedAt: job.status === "completed" ? nowIso : null,
              zdrMetadataOnly: job.zdr,
              ...(job.zdr ? { note: "Zero Data Retention (ZDR) is active: metadata only." } : {}),
              items: sliceUrls.map((u, idx) => ({
                id: `item_${offsetParam + idx + 1}`,
                itemIndex: offsetParam + idx,
                url: u,
                status: "unlocked",
                tier: "T1",
                statusCode: 200,
                rejectCode: null,
                creditsCharged: 1,
                ...(!job.zdr
                  ? {
                      artifactKey: `batch/org/${job.jobId}/item_${offsetParam + idx + 1}.zst`,
                      artifactExpiresAt: nowIso,
                    }
                  : {}),
              })),
            };

      writeJson(res, 200, body, {
        "X-Unsouped-Request-Id": reqId,
        "X-Unsouped-Boundary": "eu-strict",
        "X-Unsouped-Retention": retention,
        "X-Unsouped-Credits-Charged": "0",
      });
      return;
    }

    const reqId = nextReqId();
    writeJson(
      res,
      404,
      makeErrorBody({
        id: reqId,
        code: "NOT_FOUND",
        failedBy: "caller",
        message: `Unknown route ${method} ${pathname}`,
        retryable: false,
      }),
    );
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to bind mock server");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    enqueueFailure(path, spec) {
      const existing = failureQueues.get(path) ?? [];
      existing.push(spec);
      failureQueues.set(path, existing);
    },
    setInFlightIdempotencyKey(key) {
      inFlightKeys.add(key);
    },
    setOAuthDiscoveryPrefixOnly(enabled) {
      oauthDiscoveryPrefixOnly = enabled;
    },
    reset() {
      requests.length = 0;
      failureQueues.clear();
      idempotencyStore.clear();
      inFlightKeys.clear();
      jobs.clear();
      disputes.clear();
      oauthDiscoveryPrefixOnly = false;
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
