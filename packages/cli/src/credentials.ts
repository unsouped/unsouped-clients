import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_BASE_URL, UnsoupedAuthError } from "@unsouped/sdk";
import { refreshOAuthToken } from "./oauth.js";

export interface StoredCredentials {
  readonly authType: "api_key" | "oauth2";
  readonly token: string;
  readonly refreshToken?: string;
  readonly expiresAt?: string;
  readonly baseUrl?: string;
  readonly updatedAt: string;
}

export type AuthSource = "flag" | "env" | "credentials_file" | "none";

export interface ResolvedAuthConfig {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly source: AuthSource;
  readonly authType: "api_key" | "oauth2" | null;
}

const TOKEN_REFRESH_BUFFER_MS = 60_000;

function normalizeNonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function originsMatch(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
  }
}

function isTokenExpiringSoon(expiresAt: string | undefined, nowMs = Date.now()): boolean {
  if (!expiresAt) {
    return false;
  }
  const expMs = Date.parse(expiresAt);
  if (!Number.isFinite(expMs)) {
    return false;
  }
  return expMs <= nowMs + TOKEN_REFRESH_BUFFER_MS;
}

function isTokenExpired(expiresAt: string | undefined, nowMs = Date.now()): boolean {
  if (!expiresAt) {
    return false;
  }
  const expMs = Date.parse(expiresAt);
  if (!Number.isFinite(expMs)) {
    return false;
  }
  return expMs <= nowMs;
}

/**
 * Resolves `~/.config/unsouped/credentials.json` (respecting `UNSOUPED_CONFIG_DIR` or `XDG_CONFIG_HOME`).
 */
export function getCredentialsPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.UNSOUPED_CONFIG_DIR && env.UNSOUPED_CONFIG_DIR.trim() !== "") {
    return join(env.UNSOUPED_CONFIG_DIR.trim(), "credentials.json");
  }
  const configBase =
    env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== ""
      ? env.XDG_CONFIG_HOME.trim()
      : join(homedir(), ".config");
  return join(configBase, "unsouped", "credentials.json");
}

export async function loadCredentials(
  env: NodeJS.ProcessEnv = process.env,
): Promise<StoredCredentials | null> {
  const filePath = getCredentialsPath(env);
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredCredentials>;
    if (typeof parsed.token !== "string" || parsed.token.trim() === "") {
      return null;
    }
    return {
      authType: parsed.authType === "oauth2" ? "oauth2" : "api_key",
      token: parsed.token,
      ...(typeof parsed.refreshToken === "string" ? { refreshToken: parsed.refreshToken } : {}),
      ...(typeof parsed.expiresAt === "string" ? { expiresAt: parsed.expiresAt } : {}),
      ...(typeof parsed.baseUrl === "string" ? { baseUrl: parsed.baseUrl } : {}),
      updatedAt:
        typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Persists credentials safely to `~/.config/unsouped/credentials.json` with strict `0700` dir
 * and `0600` file permissions (tightening existing directories as well).
 */
export async function saveCredentials(
  creds: Omit<StoredCredentials, "updatedAt">,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const filePath = getCredentialsPath(env);
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const payload: StoredCredentials = {
    ...creds,
    updatedAt: new Date().toISOString(),
  };
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(filePath, 0o600);
  return filePath;
}

export async function clearCredentials(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const filePath = getCredentialsPath(env);
  try {
    await rm(filePath, { force: false });
    return true;
  } catch {
    return false;
  }
}

export async function resolveAuthConfig(
  overrides: {
    readonly apiKey?: string;
    readonly baseUrl?: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly autoRefresh?: boolean;
  },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedAuthConfig> {
  const stored = await loadCredentials(env);
  const flagApiKey = normalizeNonEmpty(overrides.apiKey);
  const envApiKey = normalizeNonEmpty(env.UNSOUPED_API_KEY);
  const explicitBaseUrl = normalizeNonEmpty(overrides.baseUrl) ?? normalizeNonEmpty(env.UNSOUPED_BASE_URL);
  const resolvedBaseUrl = explicitBaseUrl ?? normalizeNonEmpty(stored?.baseUrl);

  if (flagApiKey) {
    return {
      apiKey: flagApiKey,
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      source: "flag",
      authType: "api_key",
    };
  }

  if (envApiKey) {
    return {
      apiKey: envApiKey,
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      source: "env",
      authType: "api_key",
    };
  }

  if (stored) {
    const storedOriginBase = normalizeNonEmpty(stored.baseUrl) ?? DEFAULT_BASE_URL;
    const effectiveBase = explicitBaseUrl ?? storedOriginBase;

    // Never transmit a stored credential to a different API origin overridden via --base-url / env.
    if (explicitBaseUrl && !originsMatch(storedOriginBase, explicitBaseUrl)) {
      return {
        ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
        source: "none",
        authType: null,
      };
    }

    let token = stored.token;
    if (
      overrides.autoRefresh !== false &&
      stored.authType === "oauth2" &&
      stored.refreshToken &&
      isTokenExpiringSoon(stored.expiresAt)
    ) {
      try {
        const refreshed = await refreshOAuthToken({
          baseUrl: effectiveBase,
          refreshToken: stored.refreshToken,
          fetch: overrides.fetch,
        });
        token = refreshed.accessToken;
        const nextExpiresAt = refreshed.expiresIn
          ? new Date(Date.now() + refreshed.expiresIn * 1000).toISOString()
          : stored.expiresAt;
        await saveCredentials(
          {
            authType: "oauth2",
            token,
            refreshToken: refreshed.refreshToken ?? stored.refreshToken,
            expiresAt: nextExpiresAt,
            baseUrl: stored.baseUrl ?? effectiveBase,
          },
          env,
        );
      } catch (err) {
        // If the existing access token is still valid, keep using it rather than failing early.
        if (isTokenExpired(stored.expiresAt)) {
          const reason = err instanceof Error ? err.message : String(err);
          throw new UnsoupedAuthError({
            message: `${reason}. Run \`unsouped login\` to re-authenticate.`,
            status: 401,
            code: "OAUTH_REFRESH_FAILED",
            retryable: false,
            telemetry: { creditsCharged: 0 },
          });
        }
      }
    }

    return {
      apiKey: token,
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      source: "credentials_file",
      authType: stored.authType,
    };
  }

  return {
    ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
    source: "none",
    authType: null,
  };
}
