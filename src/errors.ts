/**
 * Typed error hierarchy for StrataBox API and client transport errors.
 */

export const ErrorCode = {
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  ALREADY_EXISTS: "ALREADY_EXISTS",
  QUOTA_EXCEEDED: "QUOTA_EXCEEDED",
  INTERNAL: "INTERNAL",
  SANDBOX_FAILED: "SANDBOX_FAILED",
  RESOURCE_EXHAUSTED: "RESOURCE_EXHAUSTED",
  TIMEOUT: "TIMEOUT",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

const DEFAULT_HTTP_STATUS: Record<ErrorCode, number> = {
  [ErrorCode.INVALID_ARGUMENT]: 400,
  [ErrorCode.UNAUTHORIZED]: 401,
  [ErrorCode.FORBIDDEN]: 403,
  [ErrorCode.NOT_FOUND]: 404,
  [ErrorCode.ALREADY_EXISTS]: 409,
  [ErrorCode.QUOTA_EXCEEDED]: 429,
  [ErrorCode.INTERNAL]: 500,
  [ErrorCode.SANDBOX_FAILED]: 502,
  [ErrorCode.RESOURCE_EXHAUSTED]: 503,
  [ErrorCode.TIMEOUT]: 504,
};

const WIRE_CODE_ALIASES: Record<string, ErrorCode> = {
  INVALID_ARGUMENT: ErrorCode.INVALID_ARGUMENT,
  UNAUTHORIZED: ErrorCode.UNAUTHORIZED,
  FORBIDDEN: ErrorCode.FORBIDDEN,
  NOT_FOUND: ErrorCode.NOT_FOUND,
  ALREADY_EXISTS: ErrorCode.ALREADY_EXISTS,
  CONFLICT: ErrorCode.ALREADY_EXISTS,
  QUOTA_EXCEEDED: ErrorCode.QUOTA_EXCEEDED,
  INTERNAL: ErrorCode.INTERNAL,
  SANDBOX_FAILED: ErrorCode.SANDBOX_FAILED,
  RESOURCE_EXHAUSTED: ErrorCode.RESOURCE_EXHAUSTED,
  TIMEOUT: ErrorCode.TIMEOUT,
};

/** Default HTTP status code associated with a canonical `ErrorCode`. */
export function defaultHttpStatusForErrorCode(code: ErrorCode): number {
  return DEFAULT_HTTP_STATUS[code];
}

/** Fallback mapping from raw HTTP status when an upstream error omits a JSON body. */
export function errorCodeFromHttpStatus(statusCode: number): ErrorCode {
  switch (statusCode) {
    case 400:
    case 422:
      return ErrorCode.INVALID_ARGUMENT;
    case 401:
      return ErrorCode.UNAUTHORIZED;
    case 403:
      return ErrorCode.FORBIDDEN;
    case 404:
      return ErrorCode.NOT_FOUND;
    case 409:
      return ErrorCode.ALREADY_EXISTS;
    case 429:
      return ErrorCode.QUOTA_EXCEEDED;
    case 502:
      return ErrorCode.SANDBOX_FAILED;
    case 503:
      return ErrorCode.RESOURCE_EXHAUSTED;
    case 408:
    case 504:
      return ErrorCode.TIMEOUT;
    default:
      return ErrorCode.INTERNAL;
  }
}

export interface StrataBoxErrorOptions {
  code?: ErrorCode | string;
  statusCode?: number;
  edgeId?: string;
  details?: unknown;
  cause?: unknown;
}

/** Base error for all StrataBox SDK and control/data-plane API errors. */
export class StrataBoxError extends Error {
  static readonly defaultCode: ErrorCode = ErrorCode.INTERNAL;

  readonly code: ErrorCode | string;
  readonly statusCode: number;
  readonly apiMessage: string;
  readonly edgeId?: string;
  readonly details?: unknown;

  constructor(message: string, options: StrataBoxErrorOptions = {}) {
    const ctor = new.target as typeof StrataBoxError;
    const rawCode =
      options.code !== undefined
        ? String(options.code).trim().toUpperCase()
        : ctor.defaultCode;
    const normalizedCode = WIRE_CODE_ALIASES[rawCode] ?? rawCode;
    const defaultStatus =
      normalizedCode in DEFAULT_HTTP_STATUS
        ? DEFAULT_HTTP_STATUS[normalizedCode as ErrorCode]
        : 500;
    const formatted = options.edgeId
      ? `[${normalizedCode} @ ${options.edgeId}] ${message}`
      : `[${normalizedCode}] ${message}`;

    super(formatted, options.cause !== undefined ? { cause: options.cause } : undefined);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = new.target.name;
    this.code = normalizedCode;
    this.statusCode = options.statusCode ?? defaultStatus;
    this.apiMessage = message;
    if (options.edgeId !== undefined) {
      this.edgeId = options.edgeId;
    }
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }

  /** True iff `apiserver` / placement treats this error as node-admission retryable (`RESOURCE_EXHAUSTED`). */
  get isPlacementRetryable(): boolean {
    return this.code === ErrorCode.RESOURCE_EXHAUSTED;
  }
}

/** 400 INVALID_ARGUMENT: Malformed request, unsupported backend, or invalid path. */
export class InvalidArgumentError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.INVALID_ARGUMENT;
}

/** Raised when a sandbox ID string violates `stratabox-<edge_id>-<backend_code>-<uid>`. */
export class InvalidSandboxIdError extends InvalidArgumentError {
  static override readonly defaultCode: ErrorCode = ErrorCode.INVALID_ARGUMENT;
}

/** Raised when a tar archive attempts path traversal, symlink/hardlink escape, or special device creation. */
export class UnsafeArchiveError extends InvalidArgumentError {
  static override readonly defaultCode: ErrorCode = ErrorCode.INVALID_ARGUMENT;
}

/** 401 UNAUTHORIZED: Missing, invalid, or expired bearer token. */
export class UnauthorizedError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.UNAUTHORIZED;
}

/** 403 FORBIDDEN: Authenticated principal lacks required permission or project scope. */
export class ForbiddenError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.FORBIDDEN;
}

/** 404 NOT_FOUND: Unknown sandbox, project, layer, snapshot, session, or file path. */
export class NotFoundError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.NOT_FOUND;
}

/** 409 ALREADY_EXISTS: Resource (such as an immutable layer) already exists. */
export class AlreadyExistsError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.ALREADY_EXISTS;
}

/** 429 QUOTA_EXCEEDED: Tenant or ancestor IAM project quota exceeded. */
export class QuotaExceededError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.QUOTA_EXCEEDED;
}

/** 500 INTERNAL: Unexpected internal system failure. */
export class InternalError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.INTERNAL;
}

/** Client-side HTTP transport or connection failure before receiving a server response. */
export class TransportError extends InternalError {
  static override readonly defaultCode: ErrorCode = ErrorCode.INTERNAL;
}

/**
 * Client-side HTTP transport timeout (connect/headers/body) before receiving a complete server response.
 *
 * Inherits from `TransportError` (`StrataBoxError`) and intentionally does NOT inherit from
 * server-side `TimeoutError`, so callers can cleanly distinguish client HTTP transport timeouts
 * from server-side command/boot timeouts (`504 TIMEOUT`).
 */
export class TransportTimeoutError extends TransportError {
  static override readonly defaultCode: ErrorCode = ErrorCode.TIMEOUT;
}

/** 502 SANDBOX_FAILED: Sandbox crashed or `aether` control channel disconnected. */
export class SandboxFailedError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.SANDBOX_FAILED;
}

/** 503 RESOURCE_EXHAUSTED: Node-local `edge` admission rejected (placement retryable). */
export class ResourceExhaustedError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.RESOURCE_EXHAUSTED;
}

/** 504 TIMEOUT: Server-side command execution, HTTP proxy, or sandbox boot exceeded timeout. */
export class TimeoutError extends StrataBoxError {
  static override readonly defaultCode: ErrorCode = ErrorCode.TIMEOUT;
}

export const ApiError = StrataBoxError;
export type ApiError = StrataBoxError;
export const StrataBoxInvalidArgumentError = InvalidArgumentError;
export type StrataBoxInvalidArgumentError = InvalidArgumentError;
export const StrataBoxUnauthorizedError = UnauthorizedError;
export type StrataBoxUnauthorizedError = UnauthorizedError;
export const StrataBoxForbiddenError = ForbiddenError;
export type StrataBoxForbiddenError = ForbiddenError;
export const StrataBoxNotFoundError = NotFoundError;
export type StrataBoxNotFoundError = NotFoundError;
export const StrataBoxAlreadyExistsError = AlreadyExistsError;
export type StrataBoxAlreadyExistsError = AlreadyExistsError;
export const StrataBoxQuotaExceededError = QuotaExceededError;
export type StrataBoxQuotaExceededError = QuotaExceededError;
export const StrataBoxInternalError = InternalError;
export type StrataBoxInternalError = InternalError;
export const StrataBoxTransportError = TransportError;
export type StrataBoxTransportError = TransportError;
export const StrataBoxTransportTimeoutError = TransportTimeoutError;
export type StrataBoxTransportTimeoutError = TransportTimeoutError;
export const StrataBoxSandboxFailedError = SandboxFailedError;
export type StrataBoxSandboxFailedError = SandboxFailedError;
export const StrataBoxResourceExhaustedError = ResourceExhaustedError;
export type StrataBoxResourceExhaustedError = ResourceExhaustedError;
export const StrataBoxTimeoutError = TimeoutError;
export type StrataBoxTimeoutError = TimeoutError;

type StrataBoxErrorConstructor = new (message: string, options?: StrataBoxErrorOptions) => StrataBoxError;

const ERROR_CLASS_BY_CODE: Record<ErrorCode, StrataBoxErrorConstructor> = {
  [ErrorCode.INVALID_ARGUMENT]: InvalidArgumentError,
  [ErrorCode.UNAUTHORIZED]: UnauthorizedError,
  [ErrorCode.FORBIDDEN]: ForbiddenError,
  [ErrorCode.NOT_FOUND]: NotFoundError,
  [ErrorCode.ALREADY_EXISTS]: AlreadyExistsError,
  [ErrorCode.QUOTA_EXCEEDED]: QuotaExceededError,
  [ErrorCode.INTERNAL]: InternalError,
  [ErrorCode.SANDBOX_FAILED]: SandboxFailedError,
  [ErrorCode.RESOURCE_EXHAUSTED]: ResourceExhaustedError,
  [ErrorCode.TIMEOUT]: TimeoutError,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Construct the exact `StrataBoxError` subclass from an HTTP status code and decoded response body. */
export function errorFromWire(
  statusCode: number,
  payload: unknown,
  fallbackText = "",
  defaultEdgeId?: string,
): StrataBoxError {
  if (isRecord(payload) && "code" in payload) {
    const rawCode = String(payload["code"] ?? "").trim().toUpperCase();
    const mappedCode = WIRE_CODE_ALIASES[rawCode];
    const message =
      typeof payload["message"] === "string" && payload["message"].length > 0
        ? payload["message"]
        : fallbackText.trim() || `HTTP ${statusCode}`;
    const rawEdge = payload["edge_id"];
    const edgeId =
      typeof rawEdge === "string" && rawEdge.length > 0 ? rawEdge : defaultEdgeId;
    const details = payload["details"];
    const ErrorCtor = mappedCode ? ERROR_CLASS_BY_CODE[mappedCode] : StrataBoxError;
    return new ErrorCtor(message, {
      code: mappedCode ?? (rawCode || errorCodeFromHttpStatus(statusCode)),
      statusCode,
      edgeId,
      details,
    });
  }

  const inferredCode = errorCodeFromHttpStatus(statusCode);
  const ErrorCtor = ERROR_CLASS_BY_CODE[inferredCode] ?? InternalError;
  const message =
    isRecord(payload) && typeof payload["message"] === "string" && payload["message"].length > 0
      ? payload["message"]
      : fallbackText.trim() || `HTTP ${statusCode} (${inferredCode})`;

  return new ErrorCtor(message, {
    code: inferredCode,
    statusCode,
    edgeId: defaultEdgeId,
    details: isRecord(payload) ? payload : undefined,
  });
}
