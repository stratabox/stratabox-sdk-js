import { fileURLToPath } from "node:url";

import type { RequestTelemetry } from "../models.js";

/** Internal request options passed from `Sandbox` to `StrataBoxClient`. */
export interface InternalRequestOptions {
  query?: Record<string, string>;
  body?: unknown;
  headers?: Record<string, string>;
  baseUrl?: string;
  timeoutMs?: number;
  addTimeoutGrace?: boolean;
  defaultEdgeId?: string;
  maxRetries?: number;
  signal?: AbortSignal;
}

/** Internal streaming upload options passed from `Sandbox` to `StrataBoxClient`. */
export interface InternalStreamUploadOptions {
  bodyFactory: () => ReadableStream<Uint8Array> | Uint8Array;
  useDuplex: boolean;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  baseUrl?: string;
  timeoutMs?: number;
  addTimeoutGrace?: boolean;
  maxRetries?: number;
  signal?: AbortSignal;
  defaultEdgeId?: string;
}

/** Internal raw binary stream download options passed from `Sandbox` to `StrataBoxClient`. */
export interface InternalRawStreamOptions {
  query?: Record<string, string>;
  headers?: Record<string, string>;
  baseUrl?: string;
  timeoutMs?: number;
  addTimeoutGrace?: boolean;
  maxRetries?: number;
  signal?: AbortSignal;
  defaultEdgeId?: string;
}

/** Internal JSON response envelope pairing decoded JSON with request/header telemetry. */
export interface InternalJsonResponse {
  readonly data: unknown;
  readonly telemetry: RequestTelemetry;
}

/** Internal raw binary stream response pairing `ReadableStream` with status & telemetry. */
export interface InternalRawStreamResponse {
  readonly stream: ReadableStream<Uint8Array>;
  readonly statusCode: number;
  readonly contentType: string;
  readonly telemetry: RequestTelemetry;
}

/** Internal transport contract implemented by `StrataBoxClient`. */
export interface InternalTransport {
  readonly endpoint?: string;
  readonly token?: string;
  readonly previewDomain?: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  requestJson(
    method: string,
    path: string,
    options?: InternalRequestOptions,
  ): Promise<unknown>;
  requestJsonWithMeta?(
    method: string,
    path: string,
    options?: InternalRequestOptions,
  ): Promise<InternalJsonResponse>;
  requestStreamJsonWithMeta?(
    method: string,
    path: string,
    options: InternalStreamUploadOptions,
  ): Promise<InternalJsonResponse>;
  requestRawStream?(
    method: string,
    path: string,
    options?: InternalRawStreamOptions,
  ): Promise<InternalRawStreamResponse>;
}

export interface SandboxDataOpContext {
  readonly id: string;
  readonly edgeId: string;
  readonly transport: InternalTransport;
  requestJsonWithMeta(
    method: string,
    path: string,
    options?: InternalRequestOptions,
  ): Promise<InternalJsonResponse>;
  noteActiveDataOp(): void;
  noteDataOpTelemetry(telemetry?: RequestTelemetry): void;
}

export function fmtSandboxRoute(
  template: string,
  sandboxId: string,
  extra?: Record<string, string>,
): string {
  let out = template.replace("{id}", encodeURIComponent(sandboxId));
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      out = out.replace(`{${k}}`, encodeURIComponent(v));
    }
  }
  return out;
}

export function toFsPath(value: string | URL): string {
  return value instanceof URL ? fileURLToPath(value) : value;
}

/** Sleep for `ms` milliseconds, rejecting immediately if `signal` aborts. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException("The operation was aborted.", "AbortError"),
    );
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Bounded-concurrency ordered async map helper. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const limit = Math.max(1, Math.floor(concurrency));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const idx = nextIndex;
      if (idx >= items.length) {
        return;
      }
      nextIndex += 1;
      results[idx] = await worker(items[idx]!, idx);
    }
  }

  const workerCount = Math.min(limit, items.length);
  const runners: Promise<void>[] = [];
  for (let i = 0; i < workerCount; i += 1) {
    runners.push(runWorker());
  }
  await Promise.all(runners);
  return results;
}

export async function mapWithConcurrencyIsolated<T, R>(
  items: readonly T[],
  concurrency: number,
  returnExceptions: boolean,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<R | unknown>> {
  if (!returnExceptions) {
    return mapWithConcurrency(items, concurrency, worker);
  }
  return mapWithConcurrency(items, concurrency, async (item, index) => {
    try {
      return await worker(item, index);
    } catch (err) {
      return err;
    }
  });
}
