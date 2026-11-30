import {
  DEFAULT_CLIENT_TIMEOUT_MS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_BASE_DELAY_MS,
  DEFAULT_RETRY_MAX_DELAY_MS,
  DEFAULT_RETRY_STATUSES,
  DEFAULT_TIMEOUT_GRACE_MS,
  ROUTES,
} from "../constants.js";
import {
  InternalError,
  InvalidArgumentError,
  TransportError,
  TransportTimeoutError,
  errorFromWire,
} from "../errors.js";
import { validateNonNegativeInt, validateTimeoutMs } from "../models.js";
import {
  abortableSleep,
  type InternalJsonResponse,
  type InternalRawStreamOptions,
  type InternalRawStreamResponse,
  type InternalRequestOptions,
  type InternalStreamUploadOptions,
  type InternalTransport,
} from "../sandbox/transport.js";
import {
  IDEMPOTENT_HTTP_METHODS,
  extractTelemetryFromHeaders,
  isAbortError,
  parseRetryAfterMs,
  resolveEndpoint,
  resolvePreviewDomain,
  resolveToken,
  type StrataBoxClientOptions,
  type StreamRequestOptions,
} from "./http_helpers.js";
import {
  executeRawDownloadStream,
  executeStreamJsonWithMeta,
  type StreamTransportDriver,
} from "./http_stream.js";

export {
  asyncIterableToWebStream,
  isAsyncIterable,
  isSyncIterable,
  syncIterableToWebStream,
  type LayerStreamSource,
  type StrataBoxClientOptions,
  type StreamRequestOptions,
} from "./http_helpers.js";

export class HttpTransportCore {
  readonly endpoint: string;
  readonly token: string;
  readonly previewDomain: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryBaseDelayMs: number;
  readonly retryMaxDelayMs: number;
  readonly retryStatuses: readonly number[];
  readonly transport: InternalTransport;

  private readonly _fetch: typeof globalThis.fetch;
  private readonly _extraHeaders: Record<string, string>;
  private readonly _retryStatusSet: Set<number>;
  private readonly _streamDriver: StreamTransportDriver;
  private _lastRetryCount = 0;

  constructor(options: StrataBoxClientOptions = {}) {
    const opts = options ?? {};

    const timeoutMs =
      opts.timeoutMs !== undefined
        ? validateTimeoutMs(opts.timeoutMs, "timeoutMs")
        : DEFAULT_CLIENT_TIMEOUT_MS;
    const maxRetries =
      opts.maxRetries !== undefined
        ? validateNonNegativeInt(opts.maxRetries, "maxRetries")
        : DEFAULT_MAX_RETRIES;
    const retryBaseDelayMs =
      opts.retryBaseDelayMs !== undefined
        ? validateTimeoutMs(opts.retryBaseDelayMs, "retryBaseDelayMs")
        : DEFAULT_RETRY_BASE_DELAY_MS;
    const retryMaxDelayMs =
      opts.retryMaxDelayMs !== undefined
        ? validateTimeoutMs(opts.retryMaxDelayMs, "retryMaxDelayMs")
        : DEFAULT_RETRY_MAX_DELAY_MS;

    const fetchImpl = opts.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw new InvalidArgumentError(
        "global fetch is unavailable; pass a custom fetch implementation or upgrade to Node >= 20",
      );
    }

    this.endpoint = resolveEndpoint(opts.endpoint);
    this.token = resolveToken(opts.token);
    this.previewDomain = resolvePreviewDomain(opts.previewDomain ?? opts.preview_domain);
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.retryBaseDelayMs = retryBaseDelayMs;
    this.retryMaxDelayMs = retryMaxDelayMs;
    this.retryStatuses = [...(opts.retryStatuses ?? DEFAULT_RETRY_STATUSES)];
    this._retryStatusSet = new Set(this.retryStatuses);
    this._fetch = fetchImpl;
    this._extraHeaders = { ...(opts.headers ?? {}) };

    const self = this;
    this._streamDriver = {
      endpoint: this.endpoint,
      token: this.token,
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      retryStatusSet: this._retryStatusSet,
      extraHeaders: this._extraHeaders,
      fetchImpl: this._fetch,
      setLastRetryCount(count: number) {
        self._lastRetryCount = count;
      },
      computeBackoffDelayMs(attempt: number, retryAfterHeader: string | null) {
        return self._computeBackoffDelayMs(attempt, retryAfterHeader);
      },
    };

    this.transport = {
      endpoint: this.endpoint,
      token: this.token,
      previewDomain: this.previewDomain,
      extraHeaders: this._extraHeaders,
      requestJson: (method, path, reqOpts) => this.requestJson(method, path, reqOpts),
      requestJsonWithMeta: (method, path, reqOpts) =>
        this.requestJsonWithMeta(method, path, reqOpts),
      requestStreamJsonWithMeta: (method, path, streamOpts) =>
        this.requestStreamJsonWithMeta(method, path, streamOpts),
      requestRawStream: (method, path, rawOpts) => this.requestRawStream(method, path, rawOpts),
    };
  }

  get lastRetryCount(): number {
    return this._lastRetryCount;
  }

  private _computeBackoffDelayMs(attempt: number, retryAfterHeader: string | null): number {
    const headerMs = parseRetryAfterMs(retryAfterHeader);
    if (headerMs !== undefined) {
      return headerMs;
    }
    const cap = Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * 2 ** attempt);
    return cap * (0.5 + 0.5 * Math.random());
  }

  private _isTransportRetryable(method: string, path: string, body: unknown): boolean {
    const upper = method.toUpperCase();
    if (IDEMPOTENT_HTTP_METHODS.has(upper)) {
      return true;
    }
    if (path === ROUTES.SANDBOXES || path === ROUTES.FNCALL_INVOKE) {
      return true;
    }
    if (path.endsWith("/pause") || path.endsWith("/resume")) {
      return true;
    }
    if (
      typeof body === "object" &&
      body !== null &&
      !Array.isArray(body) &&
      (body as Record<string, unknown>)["idempotency_key"] !== undefined
    ) {
      return true;
    }
    return false;
  }

  async requestJsonWithMeta(
    method: string,
    path: string,
    options: InternalRequestOptions = {},
  ): Promise<InternalJsonResponse> {
    const upperMethod = method.toUpperCase();
    const base = (options.baseUrl ?? this.endpoint).replace(/\/+$/, "");
    let url = `${base}${path}`;
    if (options.query) {
      const qs = new URLSearchParams(options.query).toString();
      if (qs.length > 0) {
        url += `?${qs}`;
      }
    }

    const baseTimeoutMs = options.timeoutMs ?? this.timeoutMs;
    const effectiveTimeoutMs =
      baseTimeoutMs > 0
        ? options.addTimeoutGrace
          ? baseTimeoutMs + DEFAULT_TIMEOUT_GRACE_MS
          : baseTimeoutMs
        : 0;

    const effectiveMaxRetries =
      options.maxRetries !== undefined
        ? validateNonNegativeInt(options.maxRetries, "maxRetries")
        : this.maxRetries;
    const canRetryTransport = this._isTransportRetryable(upperMethod, path, options.body);

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...this._extraHeaders,
      ...(options.headers ?? {}),
    };
    if (this.token.length > 0 && headers["Authorization"] === undefined) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }

    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(options.body);
    }

    for (let attempt = 0; attempt <= effectiveMaxRetries; attempt += 1) {
      if (options.signal?.aborted) {
        this._lastRetryCount = attempt;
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

      let resp: Response;
      try {
        resp = await this._fetch(url, {
          method: upperMethod,
          headers,
          body: serializedBody,
          signal: attemptController.signal,
        });
      } catch (err) {
        if (timer !== undefined) clearTimeout(timer);
        options.signal?.removeEventListener("abort", onCallerAbort);

        if (timedOut) {
          this._lastRetryCount = attempt;
          throw new TransportTimeoutError(
            `${upperMethod} ${path} timed out after ${effectiveTimeoutMs}ms`,
            { statusCode: 504, edgeId: options.defaultEdgeId, cause: err },
          );
        }
        if (options.signal?.aborted || isAbortError(err)) {
          this._lastRetryCount = attempt;
          throw err;
        }
        if (canRetryTransport && attempt < effectiveMaxRetries) {
          await abortableSleep(this._computeBackoffDelayMs(attempt, null), options.signal);
          continue;
        }
        this._lastRetryCount = attempt;
        throw new TransportError(
          `${upperMethod} ${path} transport error: ${err instanceof Error ? err.message : String(err)}`,
          { statusCode: 503, edgeId: options.defaultEdgeId, cause: err },
        );
      }

      if (this._retryStatusSet.has(resp.status) && attempt < effectiveMaxRetries) {
        if (timer !== undefined) clearTimeout(timer);
        options.signal?.removeEventListener("abort", onCallerAbort);
        const retryAfter = resp.headers.get("retry-after");
        try {
          await resp.body?.cancel();
        } catch {
          // Ignore stream cancel errors on retryable responses.
        }
        await abortableSleep(this._computeBackoffDelayMs(attempt, retryAfter), options.signal);
        continue;
      }

      let rawText = "";
      try {
        if (upperMethod !== "HEAD") {
          rawText = await resp.text();
        } else {
          await resp.body?.cancel();
        }
      } catch (err) {
        this._lastRetryCount = attempt;
        if (timedOut) {
          throw new TransportTimeoutError(
            `${upperMethod} ${path} timed out reading response body`,
            { statusCode: 504, edgeId: options.defaultEdgeId, cause: err },
          );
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

      this._lastRetryCount = attempt;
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

  async requestJson(
    method: string,
    path: string,
    options: InternalRequestOptions = {},
  ): Promise<unknown> {
    const { data } = await this.requestJsonWithMeta(method, path, options);
    return data;
  }

  async requestStreamJsonWithMeta(
    method: string,
    path: string,
    options: InternalStreamUploadOptions,
  ): Promise<InternalJsonResponse> {
    return executeStreamJsonWithMeta(this._streamDriver, method, path, options);
  }

  async requestStreamJson(
    method: string,
    path: string,
    options: StreamRequestOptions,
  ): Promise<unknown> {
    const { data } = await this.requestStreamJsonWithMeta(method, path, options);
    return data;
  }

  async requestRawStream(
    method: string,
    path: string,
    options: InternalRawStreamOptions = {},
  ): Promise<InternalRawStreamResponse> {
    return executeRawDownloadStream(this._streamDriver, method, path, options);
  }
}
