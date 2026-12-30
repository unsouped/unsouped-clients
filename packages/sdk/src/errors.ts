import { type ApiErrorCode, REJECT_CODES, type RejectCode } from "./constants.js";
import type { UnsoupedTelemetry, UpgradeCta } from "./types.js";

const REJECT_CODE_SET: ReadonlySet<string> = new Set(REJECT_CODES);

export function isBlockRejectCode(code: string | undefined): code is RejectCode {
  return typeof code === "string" && REJECT_CODE_SET.has(code);
}

export interface UnsoupedErrorInit {
  readonly message: string;
  readonly status: number;
  readonly code: ApiErrorCode | string;
  readonly retryable: boolean;
  readonly telemetry: UnsoupedTelemetry;
  readonly requestId?: string;
  readonly failedBy?: "target" | "caller" | "platform";
  readonly targetStatus?: number;
  readonly upgradeCta?: UpgradeCta;
  readonly details?: unknown;
  readonly rawBody?: unknown;
  readonly cause?: unknown;
}

/**
 * Base error thrown for all non-2xx Unsouped API responses and transport failures.
 */
export class UnsoupedError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | string;
  readonly retryable: boolean;
  readonly telemetry: UnsoupedTelemetry;
  readonly requestId: string | undefined;
  readonly creditsCharged: number;
  readonly rejectCode: RejectCode | (string & {}) | undefined;
  readonly failedBy: "target" | "caller" | "platform" | undefined;
  readonly targetStatus: number | undefined;
  readonly retryAfter: number | undefined;
  readonly upgradeCta: UpgradeCta | undefined;
  readonly details: unknown;
  readonly rawBody: unknown;

  constructor(init: UnsoupedErrorInit & { readonly retryAfter?: number }) {
    super(init.message, init.cause !== undefined ? { cause: init.cause } : undefined);
    this.name = "UnsoupedError";
    this.status = init.status;
    this.code = init.code;
    this.retryable = init.retryable;
    this.telemetry = init.telemetry;
    this.requestId = init.requestId ?? init.telemetry.requestId;
    this.creditsCharged = init.telemetry.creditsCharged ?? 0;
    this.rejectCode = init.telemetry.rejectCode;
    this.failedBy = init.failedBy;
    this.targetStatus = init.targetStatus;
    this.retryAfter = init.retryAfter ?? init.telemetry.retryAfterSeconds;
    this.upgradeCta = init.upgradeCta;
    this.details = init.details;
    this.rawBody = init.rawBody;
  }
}

/**
 * HTTP 424 Failed Dependency — guaranteed `0 cr` charged.
 * Raised on `TARGET_BLOCKED`, `LOGIN_WALL`, `GEO_BLOCKED`, `TARGET_NOT_FOUND`,
 * `TARGET_SERVER_ERROR`, and `TARGET_TIMEOUT`.
 */
export class UnsoupedBlockedError extends UnsoupedError {
  constructor(init: UnsoupedErrorInit) {
    super({
      ...init,
      status: init.status || 424,
      telemetry: {
        ...init.telemetry,
        creditsCharged: init.telemetry.creditsCharged ?? 0,
      },
    });
    this.name = "UnsoupedBlockedError";
  }
}

/**
 * HTTP 422 Unprocessable Entity — guaranteed `0 cr` charged.
 * Raised on `BUDGET_EXCEEDED`, `TDM_OPT_OUT_BLOCKED`, `PRIVACY_BOUNDARY_VIOLATION`,
 * `SCANNED_PDF_NO_OCR`, `GEO_UNAVAILABLE`, `INVALID_URL_SCHEME`,
 * `IDEMPOTENCY_PAYLOAD_MISMATCH`, `PAYLOAD_TOO_LARGE`, or schema validation errors.
 */
export class UnsoupedValidationError extends UnsoupedError {
  constructor(init: UnsoupedErrorInit) {
    super({
      ...init,
      status: init.status || 422,
      retryable: false,
      telemetry: {
        ...init.telemetry,
        creditsCharged: init.telemetry.creditsCharged ?? 0,
      },
    });
    this.name = "UnsoupedValidationError";
  }
}

/**
 * HTTP 402 Payment Required — guaranteed `0 cr` charged.
 * Raised on `INSUFFICIENT_CREDITS`, `SPEND_LIMIT_EXCEEDED`, or `BILLING_FROZEN`.
 */
export class UnsoupedPaymentRequiredError extends UnsoupedError {
  constructor(init: UnsoupedErrorInit) {
    super({
      ...init,
      status: init.status || 402,
      retryable: false,
      telemetry: {
        ...init.telemetry,
        creditsCharged: init.telemetry.creditsCharged ?? 0,
      },
    });
    this.name = "UnsoupedPaymentRequiredError";
  }
}

/**
 * HTTP 409 Conflict — guaranteed `0 cr` charged.
 * Raised on `IDEMPOTENCY_IN_FLIGHT`, `IDEMPOTENCY_ZDR_NO_REPLAY`, `DISPUTE_ALREADY_EXISTS`, or `JOB_NOT_PAUSED`.
 */
export class UnsoupedConflictError extends UnsoupedError {
  constructor(init: UnsoupedErrorInit & { readonly retryAfter?: number }) {
    super({
      ...init,
      status: init.status || 409,
      telemetry: {
        ...init.telemetry,
        creditsCharged: init.telemetry.creditsCharged ?? 0,
      },
    });
    this.name = "UnsoupedConflictError";
  }
}

/**
 * HTTP 429 Too Many Requests — concurrency/rate limit or daily 0-credit failure cap reached.
 */
export class UnsoupedRateLimitError extends UnsoupedError {
  constructor(init: UnsoupedErrorInit & { readonly retryAfter?: number }) {
    super({
      ...init,
      status: init.status || 429,
      retryable: init.retryable,
    });
    this.name = "UnsoupedRateLimitError";
  }
}

/**
 * HTTP 401 Unauthorized / 403 Forbidden.
 */
export class UnsoupedAuthError extends UnsoupedError {
  constructor(init: UnsoupedErrorInit) {
    super({
      ...init,
      retryable: false,
    });
    this.name = "UnsoupedAuthError";
  }
}

/**
 * HTTP 500 / 502 / 503 / 504 server or upstream worker failure (0 cr).
 */
export class UnsoupedServerError extends UnsoupedError {
  constructor(init: UnsoupedErrorInit & { readonly retryAfter?: number }) {
    super({
      ...init,
      retryable: init.retryable,
    });
    this.name = "UnsoupedServerError";
  }
}

/**
 * Client-side request or polling timeout error.
 */
export class UnsoupedTimeoutError extends UnsoupedError {
  constructor(message: string, cause?: unknown) {
    super({
      message,
      status: 0,
      code: "CLIENT_TIMEOUT",
      retryable: true,
      telemetry: {},
      cause,
    });
    this.name = "UnsoupedTimeoutError";
  }
}

interface ParsedApiErrorPayload {
  id?: string;
  code?: string;
  message?: string;
  retryable?: boolean;
  failedBy?: "target" | "caller" | "platform";
  targetStatus?: number;
  details?: unknown;
  retryAfter?: number;
  upgradeCta?: UpgradeCta;
}

function extractErrorPayload(body: unknown): ParsedApiErrorPayload {
  if (!body || typeof body !== "object") {
    return {};
  }
  const obj = body as Record<string, unknown>;
  const nested =
    (obj.failure && typeof obj.failure === "object"
      ? (obj.failure as Record<string, unknown>)
      : undefined) ??
    (obj.error && typeof obj.error === "object"
      ? (obj.error as Record<string, unknown>)
      : undefined);

  const id = typeof obj.id === "string" ? obj.id : undefined;

  const code =
    (typeof nested?.code === "string" ? nested.code : undefined) ??
    (typeof obj.code === "string" ? obj.code : undefined);

  const message =
    (typeof nested?.message === "string" ? nested.message : undefined) ??
    (typeof obj.message === "string" ? obj.message : undefined) ??
    (typeof obj.error === "string" ? obj.error : undefined);

  const retryable =
    typeof nested?.retryable === "boolean"
      ? nested.retryable
      : typeof obj.retryable === "boolean"
        ? obj.retryable
        : undefined;

  const failedBy =
    nested?.failedBy === "target" ||
    nested?.failedBy === "caller" ||
    nested?.failedBy === "platform"
      ? nested.failedBy
      : undefined;

  const targetStatus = typeof nested?.targetStatus === "number" ? nested.targetStatus : undefined;
  const details = nested?.details ?? obj.details;

  const retryAfter =
    typeof nested?.retryAfterSeconds === "number"
      ? nested.retryAfterSeconds
      : typeof nested?.retryAfter === "number"
        ? nested.retryAfter
        : typeof obj.retryAfterSeconds === "number"
          ? obj.retryAfterSeconds
          : typeof obj.retryAfter === "number"
            ? obj.retryAfter
            : undefined;

  const rawCta = obj.upgradeCta;
  const upgradeCta =
    rawCta &&
    typeof rawCta === "object" &&
    typeof (rawCta as Record<string, unknown>).message === "string" &&
    typeof (rawCta as Record<string, unknown>).signupUrl === "string" &&
    typeof (rawCta as Record<string, unknown>).freeCredits === "number"
      ? (rawCta as UpgradeCta)
      : undefined;

  return { id, code, message, retryable, failedBy, targetStatus, details, retryAfter, upgradeCta };
}

export function createErrorFromResponse(
  status: number,
  body: unknown,
  telemetry: UnsoupedTelemetry,
): UnsoupedError {
  const parsed = extractErrorPayload(body);
  const fallbackCode = defaultCodeForStatus(status);
  const code = parsed.code ?? telemetry.rejectCode ?? fallbackCode;
  const message =
    parsed.message ?? `Unsouped API request failed with HTTP ${status} (${code})`;

  const baseInit: UnsoupedErrorInit & { readonly retryAfter?: number } = {
    message,
    status,
    code,
    retryable:
      parsed.retryable ??
      (isRetryableStatus(status) || (status === 409 && code === "IDEMPOTENCY_IN_FLIGHT")),
    telemetry,
    requestId: telemetry.requestId ?? parsed.id,
    failedBy: parsed.failedBy,
    targetStatus: parsed.targetStatus,
    retryAfter: parsed.retryAfter ?? telemetry.retryAfterSeconds,
    upgradeCta: parsed.upgradeCta,
    details: parsed.details,
    rawBody: body,
  };

  if (status === 424) {
    return new UnsoupedBlockedError(baseInit);
  }
  if (status === 422 || status === 400) {
    return new UnsoupedValidationError(baseInit);
  }
  if (status === 402) {
    return new UnsoupedPaymentRequiredError(baseInit);
  }
  if (status === 409) {
    return new UnsoupedConflictError(baseInit);
  }
  if (status === 429) {
    return new UnsoupedRateLimitError(baseInit);
  }
  if (status === 401 || status === 403) {
    return new UnsoupedAuthError(baseInit);
  }
  if (status >= 500) {
    return new UnsoupedServerError(baseInit);
  }
  return new UnsoupedError(baseInit);
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export function isRetryableError(status: number, error: UnsoupedError): boolean {
  if (!error.retryable) {
    return false;
  }
  return isRetryableStatus(status) || (status === 409 && error.code === "IDEMPOTENCY_IN_FLIGHT");
}

function defaultCodeForStatus(status: number): ApiErrorCode {
  switch (status) {
    case 401:
      return "UNAUTHORIZED";
    case 402:
      return "INSUFFICIENT_CREDITS";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "IDEMPOTENCY_IN_FLIGHT";
    case 422:
      return "VALIDATION_ERROR";
    case 424:
      return "TARGET_BLOCKED";
    case 429:
      return "RATE_LIMIT_EXCEEDED";
    case 503:
      return "SERVICE_UNAVAILABLE";
    default:
      return "INTERNAL_ERROR";
  }
}
