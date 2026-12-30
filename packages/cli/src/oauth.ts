import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";

export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
}

export interface OAuthMetadata {
  readonly issuer?: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
}

export interface OAuthLoginOptions {
  readonly baseUrl: string;
  readonly resource?: string;
  readonly clientId?: string;
  readonly scopes?: readonly string[];
  readonly timeoutMs?: number;
  readonly openBrowser?: (url: string) => void | Promise<void>;
  readonly onAuthorizeUrl?: (url: string) => void;
  readonly fetch?: typeof globalThis.fetch;
}

export interface OAuthTokenResult {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly expiresIn?: number;
  readonly scope?: string;
  readonly tokenType: string;
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Discovers OAuth 2.1 Authorization Server Metadata at root `/.well-known/oauth-authorization-server`,
 * falling back to `/api/auth/.well-known/oauth-authorization-server` before defaulting to standard
 * Unsouped Better Auth OAuth 2.1 paths.
 */
export async function discoverOAuthMetadata(
  baseUrl: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<OAuthMetadata> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const wellKnownPaths = [
    `${cleanBase}/.well-known/oauth-authorization-server`,
    `${cleanBase}/api/auth/.well-known/oauth-authorization-server`,
  ];

  for (const endpoint of wellKnownPaths) {
    try {
      const res = await fetchImpl(endpoint, {
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const json = (await res.json()) as Record<string, unknown>;
        if (
          typeof json.authorization_endpoint === "string" &&
          typeof json.token_endpoint === "string"
        ) {
          return {
            ...(typeof json.issuer === "string" ? { issuer: json.issuer } : {}),
            authorizationEndpoint: json.authorization_endpoint,
            tokenEndpoint: json.token_endpoint,
          };
        }
      }
    } catch {
      // Try next well-known endpoint or fallback
    }
  }

  return {
    issuer: cleanBase,
    authorizationEndpoint: `${cleanBase}/api/auth/oauth2/authorize`,
    tokenEndpoint: `${cleanBase}/api/auth/oauth2/token`,
  };
}

/**
 * Safely launches a verified `http://` or `https://` URL in the user's browser without invoking
 * a command shell (avoids Windows `cmd /c start` `&` injection) and catches spawn errors cleanly.
 */
export function openUrlInBrowser(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return;
  }
  const safeUrl = parsed.toString();
  const platform = process.platform;
  const cmd = platform === "darwin" ? "open" : platform === "win32" ? "rundll32" : "xdg-open";
  const args =
    platform === "win32" ? ["url.dll,FileProtocolHandler", safeUrl] : [safeUrl];

  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", shell: false });
    child.on("error", () => {
      // Best-effort browser open; the URL is printed to stderr for manual navigation.
    });
    child.unref();
  } catch {
    // Best-effort browser open; URL is always printed for manual open.
  }
}

export const DEFAULT_CLI_CLIENT_ID = "https://unsouped.com/oauth/cli-client-metadata.json";

export interface OAuthRefreshOptions {
  readonly baseUrl: string;
  readonly refreshToken: string;
  readonly clientId?: string;
  readonly resource?: string;
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * Exchanges an OAuth 2.1 `refresh_token` for a fresh access token (and optional rotated refresh token).
 */
export async function refreshOAuthToken(options: OAuthRefreshOptions): Promise<OAuthTokenResult> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const metadata = await discoverOAuthMetadata(options.baseUrl, fetchImpl);
  const clientId = options.clientId ?? DEFAULT_CLI_CLIENT_ID;
  const resource = (options.resource ?? options.baseUrl).trim().replace(/\/+$/, "");

  const tokenBody = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: options.refreshToken,
    client_id: clientId,
    ...(resource ? { resource } : {}),
  });

  const tokenRes = await fetchImpl(metadata.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: tokenBody.toString(),
  });

  const tokenJson = (await tokenRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!tokenRes.ok || typeof tokenJson.access_token !== "string") {
    const desc =
      typeof tokenJson.error_description === "string"
        ? tokenJson.error_description
        : typeof tokenJson.error === "string"
          ? tokenJson.error
          : `HTTP ${tokenRes.status}`;
    throw new Error(`OAuth token refresh failed: ${desc}`);
  }

  return {
    accessToken: tokenJson.access_token,
    ...(typeof tokenJson.refresh_token === "string"
      ? { refreshToken: tokenJson.refresh_token }
      : {}),
    ...(typeof tokenJson.expires_in === "number" ? { expiresIn: tokenJson.expires_in } : {}),
    ...(typeof tokenJson.scope === "string" ? { scope: tokenJson.scope } : {}),
    tokenType: typeof tokenJson.token_type === "string" ? tokenJson.token_type : "Bearer",
  };
}

/**
 * Executes an OAuth 2.1 Authorization Code + PKCE (S256) loopback browser flow on `127.0.0.1`.
 */
export async function runOAuthLoopbackLogin(options: OAuthLoginOptions): Promise<OAuthTokenResult> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const metadata = await discoverOAuthMetadata(options.baseUrl, fetchImpl);
  const pkce = generatePkcePair();
  const state = randomBytes(24).toString("base64url");
  const clientId = options.clientId ?? DEFAULT_CLI_CLIENT_ID;
  const resource = (options.resource ?? options.baseUrl).trim().replace(/\/+$/, "");
  const scope = (
    options.scopes ?? [
      "openid",
      "profile",
      "email",
      "offline_access",
      "scrape:read",
      "search:read",
      "parse:read",
      "crawl:write",
    ]
  ).join(" ");
  const timeoutMs = options.timeoutMs ?? 120_000;

  let settled = false;
  let resolveCallback!: (val: { code: string; state: string }) => void;
  let rejectCallback!: (err: Error) => void;
  const callbackPromise = new Promise<{ code: string; state: string }>((resolve, reject) => {
    resolveCallback = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };
    rejectCallback = (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    };
  });

  const server: Server = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname !== "/callback") {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    // Validate `state` FIRST before honoring `?error=` or `?code=` so an unauthenticated local
    // process cannot abort an in-flight login or trigger CSRF without knowing the random state.
    const returnedState = reqUrl.searchParams.get("state");
    if (!returnedState || returnedState !== state) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Invalid or missing OAuth state parameter.");
      return;
    }

    const error = reqUrl.searchParams.get("error");
    const errorDescription = reqUrl.searchParams.get("error_description");
    if (error) {
      res.writeHead(400, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'",
        Connection: "close",
      });
      res.end(
        "<!doctype html><html><body><h2>Unsouped sign-in failed</h2><p>Authentication was denied or cancelled. You can close this tab and check your terminal.</p></body></html>",
      );
      rejectCallback(new Error(errorDescription ? `${error}: ${errorDescription}` : error));
      return;
    }

    const code = reqUrl.searchParams.get("code");
    if (!code) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
      res.end("Missing authorization code.");
      rejectCallback(new Error("OAuth callback missing code parameter"));
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'",
      Connection: "close",
    });
    res.end(
      "<!doctype html><html><body><h2>Unsouped CLI authenticated</h2><p>You can close this browser tab and return to your terminal.</p></body></html>",
    );
    resolveCallback({ code, state: returnedState });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Failed to bind loopback OAuth callback server");
    }

    const redirectUri = `http://127.0.0.1:${address.port}/callback`;
    const authUrl = new URL(metadata.authorizationEndpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", scope);
    if (resource) {
      authUrl.searchParams.set("resource", resource);
    }
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", pkce.codeChallenge);
    authUrl.searchParams.set("code_challenge_method", pkce.codeChallengeMethod);

    const authUrlString = authUrl.toString();
    options.onAuthorizeUrl?.(authUrlString);

    timer = setTimeout(() => {
      rejectCallback(new Error(`OAuth login timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    if (options.openBrowser) {
      await options.openBrowser(authUrlString);
    } else {
      openUrlInBrowser(authUrlString);
    }

    const callback = await callbackPromise;

    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      code: callback.code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: pkce.codeVerifier,
      ...(resource ? { resource } : {}),
    });

    const tokenRes = await fetchImpl(metadata.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: tokenBody.toString(),
    });

    const tokenJson = (await tokenRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (!tokenRes.ok || typeof tokenJson.access_token !== "string") {
      const desc =
        typeof tokenJson.error_description === "string"
          ? tokenJson.error_description
          : typeof tokenJson.error === "string"
            ? tokenJson.error
            : `HTTP ${tokenRes.status}`;
      throw new Error(`OAuth token exchange failed: ${desc}`);
    }

    return {
      accessToken: tokenJson.access_token,
      ...(typeof tokenJson.refresh_token === "string"
        ? { refreshToken: tokenJson.refresh_token }
        : {}),
      ...(typeof tokenJson.expires_in === "number" ? { expiresIn: tokenJson.expires_in } : {}),
      ...(typeof tokenJson.scope === "string" ? { scope: tokenJson.scope } : {}),
      tokenType: typeof tokenJson.token_type === "string" ? tokenJson.token_type : "Bearer",
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
