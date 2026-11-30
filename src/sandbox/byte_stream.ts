import { mkdir, open } from "node:fs/promises";
import path from "node:path";
import type { StreamPipeOptions } from "node:stream/web";

import type { RequestTelemetry, TextEncoding } from "../models.js";
import { toFsPath } from "./transport.js";

/**
 * Streaming raw binary reader returned by `sandbox.downloadFileStream(...)` and
 * `sandbox.downloadTarStream(...)`.
 *
 * Exposes the underlying Web `ReadableStream<Uint8Array>`, implements `AsyncIterable<Uint8Array>`,
 * provides `collectBytes()`, `nextChunk()`, `text()`, and `writeToPath()`, and surfaces
 * `autoResumed` from `x-stratabox-auto-resumed`.
 */
export class RawByteStream implements AsyncIterable<Uint8Array>, AsyncDisposable {
  readonly stream: ReadableStream<Uint8Array>;
  readonly readable: ReadableStream<Uint8Array>;
  readonly statusCode: number;
  readonly contentType: string;
  readonly autoResumed: boolean;
  readonly autoResumedHeader?: boolean;
  readonly autoResumeMs: number;
  readonly retryCount: number;

  private _reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  constructor(params: {
    stream: ReadableStream<Uint8Array>;
    statusCode: number;
    contentType: string;
    telemetry: RequestTelemetry;
  }) {
    this.stream = params.stream;
    this.readable = params.stream;
    this.statusCode = params.statusCode;
    this.contentType = params.contentType;
    this.autoResumedHeader = params.telemetry.autoResumed;
    this.autoResumed = Boolean(params.telemetry.autoResumed ?? false);
    this.autoResumeMs = params.telemetry.autoResumeMs ?? 0;
    this.retryCount = params.telemetry.retryCount;
  }

  get locked(): boolean {
    return this.stream.locked;
  }

  getReader(): ReadableStreamDefaultReader<Uint8Array> {
    return this.stream.getReader();
  }

  async cancel(reason?: unknown): Promise<void> {
    if (this._reader) {
      const r = this._reader;
      this._reader = undefined;
      await r.cancel(reason);
      return;
    }
    if (!this.stream.locked) {
      await this.stream.cancel(reason);
    }
  }

  tee(): [ReadableStream<Uint8Array>, ReadableStream<Uint8Array>] {
    return this.stream.tee();
  }

  pipeThrough<T>(
    transform: ReadableWritablePair<T, Uint8Array>,
    options?: StreamPipeOptions,
  ): ReadableStream<T> {
    return this.stream.pipeThrough(transform, options);
  }

  pipeTo(destination: WritableStream<Uint8Array>, options?: StreamPipeOptions): Promise<void> {
    return this.stream.pipeTo(destination, options);
  }

  async nextChunk(): Promise<Uint8Array | null> {
    if (!this._reader) {
      this._reader = this.stream.getReader();
    }
    while (true) {
      const { done, value } = await this._reader.read();
      if (done) {
        this._reader.releaseLock();
        this._reader = undefined;
        return null;
      }
      if (value && value.byteLength > 0) {
        return value;
      }
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array, void, void> {
    const reader = this.stream.getReader();
    let finished = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          return;
        }
        if (value && value.byteLength > 0) {
          yield value;
        }
      }
    } finally {
      if (!finished) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel errors on early consumer break.
        }
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore releaseLock errors.
      }
    }
  }

  /** Drain all remaining bytes into a single contiguous `Uint8Array`. */
  async collectBytes(): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of this) {
      chunks.push(chunk);
      total += chunk.byteLength;
    }
    if (chunks.length === 0) {
      return new Uint8Array(0);
    }
    if (chunks.length === 1) {
      return chunks[0]!;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  /** Drain and decode the stream as text (default `"utf8"`). */
  async text(encoding: TextEncoding = "utf8"): Promise<string> {
    const bytes = await this.collectBytes();
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(encoding);
  }

  /** Stream all bytes directly to `localPath` on disk in O(1) memory, returning total bytes written. */
  async writeToPath(localPath: string | URL): Promise<number> {
    const dstPath = toFsPath(localPath);
    await mkdir(path.dirname(path.resolve(dstPath)), { recursive: true });
    const fh = await open(dstPath, "w");
    let total = 0;
    try {
      for await (const chunk of this) {
        await fh.write(chunk, 0, chunk.byteLength);
        total += chunk.byteLength;
      }
    } finally {
      await fh.close();
    }
    return total;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.cancel();
  }
}

export const ByteStream = RawByteStream;
export type ByteStream = RawByteStream;

export type AsyncRawByteStreamPromise = Promise<RawByteStream> & AsyncIterable<Uint8Array>;

export function withAsyncIterableStream(
  promise: Promise<RawByteStream>,
): AsyncRawByteStreamPromise {
  return Object.assign(promise, {
    async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array, void, void> {
      const stream = await promise;
      yield* stream;
    },
  });
}
