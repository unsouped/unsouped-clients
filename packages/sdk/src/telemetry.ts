import {
  CACHE_STATUSES,
  type CacheStatus,
  ESCALATION_TIERS,
  type EscalationTier,
  UNSOUPED_HEADERS,
  type RejectCode,
  RETENTION_MODES,
  type RetentionMode,
  SOVEREIGNTY_BOUNDARIES,
  type SovereigntyBoundary,
} from "./constants.js";
import type { UnsoupedTelemetry } from "./types.js";

function parseFiniteInt(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") {
    return undefined;
  }
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : undefined;
}

function parseEnum<T extends string>(raw: string | null, allowed: readonly T[]): T | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  return (allowed as readonly string[]).includes(trimmed) ? (trimmed as T) : undefined;
}

/**
 * Parses `Retry-After` HTTP header (delta-seconds or HTTP-date) into non-negative seconds.
 */
export function parseRetryAfterHeader(raw: string | null, nowMs = Date.now()): number | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, Math.ceil((parsedDate - nowMs) / 1000));
  }
  return undefined;
}

/**
 * Parses all canonical `X-Unsouped-*` and rate-limit response headers into typed telemetry.
 */
export function parseTelemetryHeaders(headers: Headers): UnsoupedTelemetry {
  const requestId = headers.get(UNSOUPED_HEADERS.REQUEST_ID) ?? undefined;
  const region = headers.get(UNSOUPED_HEADERS.REGION) ?? undefined;
  const proxyCountry = headers.get(UNSOUPED_HEADERS.PROXY_COUNTRY) ?? undefined;
  const retention = parseEnum<RetentionMode>(
    headers.get(UNSOUPED_HEADERS.RETENTION),
    RETENTION_MODES,
  );
  const boundary = parseEnum<SovereigntyBoundary>(
    headers.get(UNSOUPED_HEADERS.BOUNDARY),
    SOVEREIGNTY_BOUNDARIES,
  );
  const tier = parseEnum<EscalationTier>(headers.get(UNSOUPED_HEADERS.TIER), ESCALATION_TIERS);
  const cache = parseEnum<CacheStatus>(headers.get(UNSOUPED_HEADERS.CACHE), CACHE_STATUSES);
  const latencyMs = parseFiniteInt(headers.get(UNSOUPED_HEADERS.LATENCY_MS));
  const creditsCharged = parseFiniteInt(headers.get(UNSOUPED_HEADERS.CREDITS_CHARGED));
  const creditsRemaining = parseFiniteInt(headers.get(UNSOUPED_HEADERS.CREDITS_REMAINING));
  const rawRejectCode = headers.get(UNSOUPED_HEADERS.REJECT_CODE)?.trim();
  const rejectCode = (rawRejectCode || undefined) as RejectCode | (string & {}) | undefined;
  const rateLimitLimit = parseFiniteInt(headers.get("RateLimit-Limit"));
  const rateLimitRemaining = parseFiniteInt(headers.get("RateLimit-Remaining"));
  const rateLimitReset = parseFiniteInt(headers.get("RateLimit-Reset"));
  const retryAfterSeconds = parseRetryAfterHeader(headers.get("Retry-After"));

  return {
    ...(requestId !== undefined ? { requestId } : {}),
    ...(region !== undefined ? { region } : {}),
    ...(proxyCountry !== undefined ? { proxyCountry } : {}),
    ...(retention !== undefined ? { retention } : {}),
    ...(boundary !== undefined ? { boundary } : {}),
    ...(tier !== undefined ? { tier } : {}),
    ...(cache !== undefined ? { cache } : {}),
    ...(latencyMs !== undefined ? { latencyMs } : {}),
    ...(creditsCharged !== undefined ? { creditsCharged } : {}),
    ...(creditsRemaining !== undefined ? { creditsRemaining } : {}),
    ...(rejectCode !== undefined ? { rejectCode } : {}),
    ...(rateLimitLimit !== undefined ? { rateLimitLimit } : {}),
    ...(rateLimitRemaining !== undefined ? { rateLimitRemaining } : {}),
    ...(rateLimitReset !== undefined ? { rateLimitReset } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}
