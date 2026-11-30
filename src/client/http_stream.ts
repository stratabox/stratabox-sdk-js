import { DEFAULT_TIMEOUT_GRACE_MS } from "../constants.js";
import {
  InternalError,
  TransportError,
  TransportTimeoutError,
  errorFromWire,
} from "../errors.js";
import { validateNonNegativeInt } from "../models.js";
import {
  abortableSleep,
  type InternalJsonResponse,
  type InternalRawStreamOptions,
  type InternalRawStreamResponse,
  type InternalStreamUploadOptions,
} from "../sandbox/transport.js";
import { extractTelemetryFromHeaders, isAbortError } from "./http_helpers.js";

type FetchInitWithDuplex = RequestInit & { duplex?: "half" };

export interface StreamTransportDriver {
  readonly endpoint: string;
  readonly token: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryStatusSet: ReadonlySet<number>;
  readonly extraHeaders: Readonly<Record<string, string>>;
  readonly fetchImpl: typeof globalThis.fetch;
  setLastRetryCount(count: number): void;
  computeBackoffDelayMs(attempt: number, retryAfterHeader: string | null): number;
}

function buildTargetUrl(baseUrl: string, path: string, query?: Record<string, string>): string {
  const base = baseUrl.replace(/\/+$/, "");
  let url = `${base}${path}`;
  if (query) {
    const qs = new URLSearchParams(query).toString();
    if (qs.length > 0) {
      url += `?${qs}`;
    }
  }
  return url;
}

function resolveEffectiveTimeoutMs(
  driverTimeoutMs: number,
  timeoutMs?: number,
  addGrace?: boolean,
): number {
  const baseTimeoutMs = timeoutMs ?? driverTimeoutMs;
  if (baseTimeoutMs <= 0) {
    return 0;
  }
  return addGrace ? baseTimeoutMs + DEFAULT_TIMEOUT_GRACE_MS : baseTimeoutMs;
}

export async function executeStreamJsonWithMeta(
  driver: StreamTransportDriver,
  method: string,
  path: string,
  options: InternalStreamUploadOptions,
): Promise<InternalJsonResponse> {
  const upperMethod = method.toUpperCase();
  const url = buildTargetUrl(options.baseUrl ?? driver.endpoint, path, options.query);
  const effectiveTimeoutMs = resolveEffectiveTimeoutMs(
    driver.timeoutMs,
    options.timeoutMs,
    options.addTimeoutGrace,
  );
  const effectiveMaxRetries =
    options.maxRetries !== undefined
      ? validateNonNegativeInt(options.maxRetries, "maxRetries")
      : driver.maxRetries;

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...driver.extraHeaders,
    ...(options.headers ?? {}),
  };
  if (driver.token.length > 0 && headers["Authorization"] === undefined) {
    headers["Authorization"] = `Bearer ${driver.token}`;
  }

  for (let attempt = 0; attempt <= effectiveMaxRetries; attempt += 1) {
    if (options.signal?.aborted) {
      driver.setLastRetryCount(attempt);
      throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }

    const attemptController = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onCallerAbort = () => attemptController.abort(options.signal?.reason);
    if (options.signal) {
      options.signal.addEventListener("abort", onCallerAbort, { once: true });
    }
    if (effectiveTimeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, effectiveTimeoutMs);
    }

    const body = options.bodyFactory();
    const fetchInit: FetchInitWithDuplex = {
      method: upperMethod,
      headers,
      body: body as RequestInit["body"],
      signal: attemptController.signal,
      ...(options.useDuplex ? { duplex: "half" } : {}),
    };

    let resp: Response;
    try {
      resp = await driver.fetchImpl(url, fetchInit);
    } catch (err) {
      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onCallerAbort);
      driver.setLastRetryCount(attempt);
      if (timedOut) {
        throw new TransportTimeoutError(
          `${upperMethod} ${path} timed out after ${effectiveTimeoutMs}ms`,
          { statusCode: 504, edgeId: options.defaultEdgeId, cause: err },
        );
      }
      if (options.signal?.aborted || isAbortError(err)) {
        throw err;
      }
      throw new TransportError(
        `${upperMethod} ${path} transport error: ${err instanceof Error ? err.message : String(err)}`,
        { statusCode: 503, edgeId: options.defaultEdgeId, cause: err },
      );
    }

    if (driver.retryStatusSet.has(resp.status) && attempt < effectiveMaxRetries) {
      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onCallerAbort);
      const retryAfter = resp.headers.get("retry-after");
      try {
        await resp.body?.cancel();
      } catch {
        // Ignore stream cancel errors on retryable responses.
      }
      await abortableSleep(driver.computeBackoffDelayMs(attempt, retryAfter), options.signal);
      continue;
    }

    let rawText = "";
    try {
      rawText = await resp.text();
    } catch (err) {
      driver.setLastRetryCount(attempt);
      if (timedOut) {
        throw new TransportTimeoutError(`${upperMethod} ${path} timed out reading response body`, {
          statusCode: 504,
          edgeId: options.defaultEdgeId,
          cause: err,
        });
      }
      if (options.signal?.aborted || isAbortError(err)) {
        throw err;
      }
      throw new TransportError(
        `${upperMethod} ${path} failed reading response body: ${err instanceof Error ? err.message : String(err)}`,
        { statusCode: 503, edgeId: options.defaultEdgeId, cause: err },
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onCallerAbort);
    }

    let parsedJson: unknown = undefined;
    let hasJson = false;
    if (rawText.length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
        hasJson = true;
      } catch {
        hasJson = false;
      }
    }

    driver.setLastRetryCount(attempt);
    if (resp.status >= 400) {
      throw errorFromWire(
        resp.status,
        hasJson ? parsedJson : undefined,
        rawText,
        options.defaultEdgeId,
      );
    }

    return {
      data: hasJson ? parsedJson : {},
      telemetry: extractTelemetryFromHeaders(resp.headers, attempt),
    };
  }

  throw new InternalError(`${upperMethod} ${path} exhausted retry loop unexpectedly`);
}

export async function executeRawDownloadStream(
  driver: StreamTransportDriver,
  method: string,
  path: string,
  options: InternalRawStreamOptions = {},
): Promise<InternalRawStreamResponse> {
  const upperMethod = method.toUpperCase();
  const url = buildTargetUrl(options.baseUrl ?? driver.endpoint, path, options.query);
  const effectiveTimeoutMs = resolveEffectiveTimeoutMs(
    driver.timeoutMs,
    options.timeoutMs,
    options.addTimeoutGrace,
  );
  const effectiveMaxRetries =
    options.maxRetries !== undefined
      ? validateNonNegativeInt(options.maxRetries, "maxRetries")
      : driver.maxRetries;

  const headers: Record<string, string> = {
    ...driver.extraHeaders,
    ...(options.headers ?? {}),
  };
  if (driver.token.length > 0 && headers["Authorization"] === undefined) {
    headers["Authorization"] = `Bearer ${driver.token}`;
  }

  for (let attempt = 0; attempt <= effectiveMaxRetries; attempt += 1) {
    if (options.signal?.aborted) {
      driver.setLastRetryCount(attempt);
      throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }

    const attemptController = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onCallerAbort = () => attemptController.abort(options.signal?.reason);
    const cleanupTimers = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.signal?.removeEventListener("abort", onCallerAbort);
    };

    if (options.signal) {
      options.signal.addEventListener("abort", onCallerAbort, { once: true });
    }
    if (effectiveTimeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, effectiveTimeoutMs);
    }

    let resp: Response;
    try {
      resp = await driver.fetchImpl(url, {
        method: upperMethod,
        headers,
        signal: attemptController.signal,
      });
    } catch (err) {
      cleanupTimers();
      if (timedOut) {
        driver.setLastRetryCount(attempt);
        throw new TransportTimeoutError(
          `${upperMethod} ${path} timed out after ${effectiveTimeoutMs}ms`,
          { statusCode: 504, edgeId: options.defaultEdgeId, cause: err },
        );
      }
      if (options.signal?.aborted || isAbortError(err)) {
        driver.setLastRetryCount(attempt);
        throw err;
      }
      if (attempt < effectiveMaxRetries) {
        await abortableSleep(driver.computeBackoffDelayMs(attempt, null), options.signal);
        continue;
      }
      driver.setLastRetryCount(attempt);
      throw new TransportError(
        `${upperMethod} ${path} transport error: ${err instanceof Error ? err.message : String(err)}`,
        { statusCode: 503, edgeId: options.defaultEdgeId, cause: err },
      );
    }

    if (driver.retryStatusSet.has(resp.status) && attempt < effectiveMaxRetries) {
      cleanupTimers();
      const retryAfter = resp.headers.get("retry-after");
      try {
        await resp.body?.cancel();
      } catch {
        // Ignore stream cancel errors on retryable responses.
      }
      await abortableSleep(driver.computeBackoffDelayMs(attempt, retryAfter), options.signal);
      continue;
    }

    driver.setLastRetryCount(attempt);
    if (resp.status >= 400) {
      let rawText = "";
      try {
        rawText = await resp.text();
      } catch {
        rawText = "";
      } finally {
        cleanupTimers();
      }
      let parsedJson: unknown = undefined;
      if (rawText.length > 0) {
        try {
          parsedJson = JSON.parse(rawText);
        } catch {
          parsedJson = undefined;
        }
      }
      throw errorFromWire(resp.status, parsedJson, rawText, options.defaultEdgeId);
    }

    const telemetry = extractTelemetryFromHeaders(resp.headers, attempt);
    const contentType = resp.headers.get("content-type") ?? "application/octet-stream";
    const bodyStream = resp.body;
    if (!bodyStream) {
      cleanupTimers();
      return {
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        }),
        statusCode: resp.status,
        contentType,
        telemetry,
      };
    }

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const wrappedStream = new ReadableStream<Uint8Array>({
      start() {
        reader = bodyStream.getReader();
      },
      async pull(controller) {
        if (!reader) {
          cleanupTimers();
          controller.close();
          return;
        }
        try {
          const { done, value } = await reader.read();
          if (done) {
            cleanupTimers();
            controller.close();
            return;
          }
          if (value && value.byteLength > 0) {
            controller.enqueue(value);
          }
        } catch (err) {
          cleanupTimers();
          if (timedOut) {
            throw new TransportTimeoutError(
              `${upperMethod} ${path} timed out while streaming body`,
              { statusCode: 504, edgeId: options.defaultEdgeId, cause: err },
            );
          }
          if (options.signal?.aborted || isAbortError(err)) {
            throw err;
          }
          throw new TransportError(
            `${upperMethod} ${path} transport error while streaming body: ${err instanceof Error ? err.message : String(err)}`,
            { statusCode: 503, edgeId: options.defaultEdgeId, cause: err },
          );
        }
      },
      async cancel(reason) {
        cleanupTimers();
        if (reader) {
          try {
            await reader.cancel(reason);
          } catch {
            // Ignore cancel errors.
          }
        }
      },
    });

    return {
      stream: wrappedStream,
      statusCode: resp.status,
      contentType,
      telemetry,
    };
  }

  throw new InternalError(`${upperMethod} ${path} exhausted retry loop unexpectedly`);
}
