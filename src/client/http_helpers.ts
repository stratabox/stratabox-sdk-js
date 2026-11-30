import {
  DEFAULT_PREVIEW_DOMAIN,
  DEFAULT_STRATABOX_ENDPOINT,
  DEFAULT_STRATABOX_TOKEN,
  ENV_STRATABOX_ENDPOINT,
  ENV_STRATABOX_PREVIEW_DOMAIN,
  ENV_STRATABOX_TOKEN,
  TELEMETRY_HEADERS,
} from "../constants.js";
import { InvalidArgumentError } from "../errors.js";
import type { RequestTelemetry } from "../models.js";
import type { InternalStreamUploadOptions } from "../sandbox/transport.js";

export const IDEMPOTENT_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]);

/** Accepted input source for `uploadLayerStream()`. */
export type LayerStreamSource =
  | string
  | URL
  | Uint8Array
  | ArrayBuffer
  | ReadableStream<Uint8Array>
  | AsyncIterable<Uint8Array>
  | Iterable<Uint8Array>;

export interface StrataBoxClientOptions {
  /**
   * Control-plane ingress base URL.
   * Precedence: explicit non-empty `endpoint` > `STRATABOX_ENDPOINT` env > `"http://127.0.0.1:18080"`.
   */
  endpoint?: string;
  /**
   * Bearer authentication token.
   * Precedence: explicit `token` > `STRATABOX_TOKEN` env > `"stratabox-root-token"`.
   * Pass `""` explicitly to disable the `Authorization` header.
   */
  token?: string;
  /**
   * Default wildcard subdomain suffix for `sandbox.previewUrl(port)`.
   * Precedence: explicit non-empty `previewDomain` > `STRATABOX_PREVIEW_DOMAIN` env > `"sandbox.localhost"`.
   */
  previewDomain?: string;
  preview_domain?: string;
  /** Default HTTP request timeout in milliseconds (default: 60,000). */
  timeoutMs?: number;
  /** Maximum retries on retryable HTTP statuses or transient connection errors (default: 4). */
  maxRetries?: number;
  /** Equal-jitter exponential backoff base delay in milliseconds (default: 50). */
  retryBaseDelayMs?: number;
  /** Equal-jitter exponential backoff max delay cap in milliseconds (default: 2,000). */
  retryMaxDelayMs?: number;
  /** HTTP status codes retried automatically (default: `[429, 503]`). */
  retryStatuses?: readonly number[];
  /** Custom `fetch` implementation (defaults to global `fetch`). */
  fetch?: typeof globalThis.fetch;
  /** Optional extra headers merged into every request. */
  headers?: Readonly<Record<string, string>>;
}

export type StreamRequestOptions = InternalStreamUploadOptions;

export function resolveEndpoint(endpoint?: string): string {
  if (endpoint !== undefined) {
    const cleaned = endpoint.trim();
    if (cleaned.length > 0) {
      return cleaned.replace(/\/+$/, "");
    }
  }
  const envVal = (process.env[ENV_STRATABOX_ENDPOINT] ?? "").trim();
  if (envVal.length > 0) {
    return envVal.replace(/\/+$/, "");
  }
  return DEFAULT_STRATABOX_ENDPOINT;
}

export function resolveToken(token?: string): string {
  if (token !== undefined) {
    if (token === "") {
      return "";
    }
    const cleaned = token.trim();
    if (cleaned.length > 0) {
      return cleaned;
    }
  }
  const envVal = (process.env[ENV_STRATABOX_TOKEN] ?? "").trim();
  if (envVal.length > 0) {
    return envVal;
  }
  return DEFAULT_STRATABOX_TOKEN;
}

export function resolvePreviewDomain(previewDomain?: string): string {
  if (previewDomain !== undefined) {
    const cleaned = previewDomain.trim();
    if (cleaned.length > 0) {
      return cleaned;
    }
  }
  const envVal = (process.env[ENV_STRATABOX_PREVIEW_DOMAIN] ?? "").trim();
  if (envVal.length > 0) {
    return envVal;
  }
  return DEFAULT_PREVIEW_DOMAIN;
}

export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

export function parseNonNegativeIntHeader(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (Number.isFinite(parsed) && parsed >= 0) {
    return Math.trunc(parsed);
  }
  return undefined;
}

export function parseBooleanHeader(headerValue: string | null): boolean | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim().toLowerCase();
  if (trimmed === "true" || trimmed === "1" || trimmed === "yes") {
    return true;
  }
  if (trimmed === "false" || trimmed === "0" || trimmed === "no") {
    return false;
  }
  return undefined;
}

export function extractTelemetryFromHeaders(headers: Headers, retryCount: number): RequestTelemetry {
  const placementRetries = parseNonNegativeIntHeader(
    headers.get(TELEMETRY_HEADERS.PLACEMENT_RETRIES),
  );
  const autoResumed = parseBooleanHeader(headers.get(TELEMETRY_HEADERS.AUTO_RESUMED));
  const autoResumeMs = parseNonNegativeIntHeader(headers.get(TELEMETRY_HEADERS.AUTO_RESUME_MS));
  return {
    retryCount,
    ...(placementRetries !== undefined ? { placementRetries } : {}),
    ...(autoResumed !== undefined ? { autoResumed } : {}),
    ...(autoResumeMs !== undefined ? { autoResumeMs } : {}),
  };
}

export function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") {
    return true;
  }
  if (err instanceof Error && err.name === "AbortError") {
    return true;
  }
  return false;
}

export function isAsyncIterable(value: unknown): value is AsyncIterable<Uint8Array | string> {
  return (
    typeof value === "object" &&
    value !== null &&
    Symbol.asyncIterator in value &&
    typeof (value as Record<symbol, unknown>)[Symbol.asyncIterator] === "function"
  );
}

export function isSyncIterable(value: unknown): value is Iterable<Uint8Array | string> {
  return (
    typeof value === "object" &&
    value !== null &&
    Symbol.iterator in value &&
    typeof (value as Record<symbol, unknown>)[Symbol.iterator] === "function"
  );
}

export function toUint8ArrayChunk(chunk: unknown): Uint8Array {
  if (typeof chunk === "string") {
    return new Uint8Array(Buffer.from(chunk, "utf8"));
  }
  if (chunk instanceof Uint8Array) {
    return chunk;
  }
  if (chunk instanceof ArrayBuffer) {
    return new Uint8Array(chunk);
  }
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  throw new InvalidArgumentError(
    `stream chunk must be a Uint8Array / Buffer / ArrayBuffer / string, got ${typeof chunk}`,
  );
}

export function asyncIterableToWebStream(
  iterable: AsyncIterable<Uint8Array | string>,
): ReadableStream<Uint8Array> {
  let iterator: AsyncIterator<Uint8Array | string> | undefined;
  return new ReadableStream<Uint8Array>({
    start() {
      iterator = iterable[Symbol.asyncIterator]();
    },
    async pull(controller) {
      if (!iterator) {
        controller.close();
        return;
      }
      while (true) {
        const next = await iterator.next();
        if (next.done) {
          controller.close();
          return;
        }
        const chunk = toUint8ArrayChunk(next.value);
        if (chunk.byteLength > 0) {
          controller.enqueue(chunk);
          return;
        }
      }
    },
    async cancel() {
      if (iterator?.return) {
        await iterator.return();
      }
    },
  });
}

export function syncIterableToWebStream(
  iterable: Iterable<Uint8Array | string>,
): ReadableStream<Uint8Array> {
  let iterator: Iterator<Uint8Array | string> | undefined;
  return new ReadableStream<Uint8Array>({
    start() {
      iterator = iterable[Symbol.iterator]();
    },
    pull(controller) {
      if (!iterator) {
        controller.close();
        return;
      }
      while (true) {
        const next = iterator.next();
        if (next.done) {
          controller.close();
          return;
        }
        const chunk = toUint8ArrayChunk(next.value);
        if (chunk.byteLength > 0) {
          controller.enqueue(chunk);
          return;
        }
      }
    },
    cancel() {
      if (iterator?.return) {
        iterator.return();
      }
    },
  });
}
