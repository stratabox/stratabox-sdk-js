import { createHash, randomBytes } from "node:crypto";
import type net from "node:net";

import { MAX_RPC_FRAME_BYTES } from "../constants.js";
import {
  InvalidArgumentError,
  TimeoutError,
  TransportError,
  TransportTimeoutError,
} from "../errors.js";
import type { PtyConnectOptions } from "../models.js";

export interface PtyReadOptions {
  /** Optional read timeout in milliseconds. */
  timeoutMs?: number;
  /** Optional `AbortSignal` to cancel this wait. */
  signal?: AbortSignal;
}

export type PtyOutputEvent = {
  readonly type: "output";
  readonly data: Uint8Array;
  readonly text: string;
};

export type PtyExitEvent = {
  readonly type: "exit";
  readonly exitCode: number;
  readonly exit_code: number;
};

export type PtyEvent = PtyOutputEvent | PtyExitEvent;

export function resolvePtyConnectOptions(
  cmdOrOptions?: string | PtyConnectOptions,
  extraOptions?: PtyConnectOptions,
): PtyConnectOptions {
  if (typeof cmdOrOptions === "string") {
    return { ...(extraOptions ?? {}), cmd: cmdOrOptions };
  }
  if (cmdOrOptions !== undefined && typeof cmdOrOptions === "object" && cmdOrOptions !== null) {
    return { ...cmdOrOptions, ...(extraOptions ?? {}) };
  }
  if (cmdOrOptions !== undefined) {
    throw new InvalidArgumentError(
      `cmdOrOptions must be a command string or PtyConnectOptions, got ${typeof cmdOrOptions}`,
    );
  }
  return extraOptions ?? {};
}

export function parseAutoResumedHeader(value?: string): boolean | undefined {
  if (value === undefined) return undefined;
  const norm = value.trim().toLowerCase();
  if (norm === "true" || norm === "1" || norm === "yes") return true;
  if (norm === "false" || norm === "0" || norm === "no") return false;
  return undefined;
}

export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const MAX_HANDSHAKE_BYTES = 65_536;

export const OP_CONTINUATION = 0x0;
export const OP_TEXT = 0x1;
export const OP_BINARY = 0x2;
export const OP_CLOSE = 0x8;
export const OP_PING = 0x9;
export const OP_PONG = 0xa;

export class EofReachedError extends Error {
  constructor() {
    super("WebSocket EOF");
    this.name = "EofReachedError";
  }
}

export function computeWsAccept(secKey: string): string {
  return createHash("sha1")
    .update(`${secKey}${WS_GUID}`, "ascii")
    .digest("base64");
}

export function encodeMaskedClientFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.byteLength;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) {
    headerLen = 4;
  } else if (len > 65535) {
    headerLen = 10;
  }

  const out = Buffer.allocUnsafe(headerLen + 4 + len);
  out[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    out[1] = 0x80 | len;
  } else if (len <= 65535) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }

  const mask = randomBytes(4);
  mask.copy(out, headerLen);
  const payloadOffset = headerLen + 4;
  for (let i = 0; i < len; i += 1) {
    out[payloadOffset + i] = payload[i]! ^ mask[i & 3]!;
  }
  return out;
}

export function unmaskFramePayload(payload: Buffer, mask: Buffer): Buffer {
  if (payload.length === 0) {
    return payload;
  }
  const out = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i += 1) {
    out[i] = payload[i]! ^ mask[i & 3]!;
  }
  return out;
}

/**
 * Continuous buffered reader over a Node `net.Socket` / `tls.TLSSocket` that never drops
 * coalesced bytes between the HTTP `101 Switching Protocols` header and WebSocket frames.
 */
export class SocketByteReader {
  private readonly _chunks: Buffer[] = [];
  private _totalBytes = 0;
  private _eof = false;
  private _error: unknown = undefined;
  private _waiter: (() => void) | undefined;

  constructor(readonly socket: net.Socket) {
    socket.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (buf.length > 0) {
        this._chunks.push(buf);
        this._totalBytes += buf.length;
        this._notify();
      }
    });
    socket.on("end", () => {
      this._eof = true;
      this._notify();
    });
    socket.on("close", () => {
      this._eof = true;
      this._notify();
    });
    socket.on("error", (err) => {
      if (this._error === undefined) {
        this._error = err;
      }
      this._eof = true;
      this._notify();
    });
  }

  get bufferedBytes(): number {
    return this._totalBytes;
  }

  get isEof(): boolean {
    return this._eof;
  }

  get socketError(): unknown {
    return this._error;
  }

  peekBuffer(): Buffer {
    if (this._chunks.length === 0) {
      return Buffer.alloc(0);
    }
    if (this._chunks.length === 1) {
      return this._chunks[0]!;
    }
    return Buffer.concat(this._chunks, this._totalBytes);
  }

  consumeExact(n: number): Buffer {
    if (n === 0) {
      return Buffer.alloc(0);
    }
    if (this._chunks.length === 1 && this._chunks[0]!.length === n) {
      const single = this._chunks.shift()!;
      this._totalBytes = 0;
      return single;
    }
    const out = Buffer.allocUnsafe(n);
    let copied = 0;
    while (copied < n) {
      const head = this._chunks[0]!;
      const take = Math.min(head.length, n - copied);
      head.copy(out, copied, 0, take);
      copied += take;
      if (take === head.length) {
        this._chunks.shift();
      } else {
        this._chunks[0] = head.subarray(take);
      }
    }
    this._totalBytes -= n;
    return out;
  }

  private _notify(): void {
    const fn = this._waiter;
    if (fn) {
      this._waiter = undefined;
      fn();
    }
  }

  waitNextEvent(
    timeoutMs?: number,
    signal?: AbortSignal,
    timeoutAsTransport = false,
    edgeId?: string,
  ): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(
        signal.reason ?? new DOMException("The operation was aborted.", "AbortError"),
      );
    }
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (this._waiter === onWake) {
          this._waiter = undefined;
        }
      };
      const onWake = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
      };

      this._waiter = onWake;
      signal?.addEventListener("abort", onAbort, { once: true });
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
          cleanup();
          if (timeoutAsTransport) {
            reject(
              new TransportTimeoutError(`WebSocket handshake timed out after ${timeoutMs}ms`, {
                statusCode: 504,
                edgeId,
              }),
            );
          } else {
            reject(
              new TimeoutError(`PTY read timed out after ${timeoutMs}ms`, {
                statusCode: 504,
                edgeId,
              }),
            );
          }
        }, timeoutMs);
      }
    });
  }

  async ensureBuffered(
    n: number,
    options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      allowCleanZeroEof?: boolean;
      edgeId?: string;
    },
  ): Promise<void> {
    if (n <= 0) return;
    while (this._totalBytes < n) {
      if (this._error !== undefined) {
        const err = this._error;
        throw new TransportError(
          `WebSocket PTY read failed: ${err instanceof Error ? err.message : String(err)}`,
          { statusCode: 503, edgeId: options?.edgeId, cause: err },
        );
      }
      if (this._eof) {
        if (options?.allowCleanZeroEof && this._totalBytes === 0) {
          throw new EofReachedError();
        }
        throw new TransportError("WebSocket PTY stream closed unexpectedly", {
          statusCode: 503,
          edgeId: options?.edgeId,
        });
      }
      await this.waitNextEvent(options?.timeoutMs, options?.signal, false, options?.edgeId);
    }
  }

  peekExact(n: number): Buffer {
    if (n === 0) return Buffer.alloc(0);
    if (this._chunks[0]!.length >= n) {
      return this._chunks[0]!.subarray(0, n);
    }
    const out = Buffer.allocUnsafe(n);
    let copied = 0;
    for (const chunk of this._chunks) {
      const take = Math.min(chunk.length, n - copied);
      chunk.copy(out, copied, 0, take);
      copied += take;
      if (copied >= n) break;
    }
    return out;
  }

  async readRawWsFrame(options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    allowCleanZeroEof?: boolean;
    edgeId?: string;
  }): Promise<{ fin: boolean; opcode: number; payload: Buffer } | null> {
    try {
      await this.ensureBuffered(2, options);
    } catch (err) {
      if (err instanceof EofReachedError) return null;
      throw err;
    }

    const hdr2 = this.peekExact(2);
    const b0 = hdr2[0]!;
    const b1 = hdr2[1]!;
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    const lenCode = b1 & 0x7f;
    const extBytes = lenCode === 126 ? 2 : lenCode === 127 ? 8 : 0;
    const maskBytes = masked ? 4 : 0;
    const hdrTotal = 2 + extBytes + maskBytes;

    const subOpts = {
      timeoutMs: options?.timeoutMs,
      signal: options?.signal,
      edgeId: options?.edgeId,
    };
    await this.ensureBuffered(hdrTotal, subOpts);
    const fullHdr = this.peekExact(hdrTotal);

    let length = lenCode;
    if (lenCode === 126) {
      length = fullHdr.readUInt16BE(2);
    } else if (lenCode === 127) {
      const raw64 = fullHdr.readBigUInt64BE(2);
      if (raw64 > BigInt(MAX_RPC_FRAME_BYTES)) {
        throw new TransportError(
          `WebSocket PTY frame length ${raw64.toString()} exceeds ${MAX_RPC_FRAME_BYTES} byte limit`,
          { statusCode: 502, edgeId: options?.edgeId },
        );
      }
      length = Number(raw64);
    }
    if (length > MAX_RPC_FRAME_BYTES) {
      throw new TransportError(
        `WebSocket PTY frame length ${length} exceeds ${MAX_RPC_FRAME_BYTES} byte limit`,
        { statusCode: 502, edgeId: options?.edgeId },
      );
    }

    await this.ensureBuffered(hdrTotal + length, subOpts);
    const frameBuf = this.consumeExact(hdrTotal + length);
    let payload = frameBuf.subarray(hdrTotal);
    if (masked) {
      const mask = frameBuf.subarray(2 + extBytes, hdrTotal);
      payload = unmaskFramePayload(payload, mask);
    }
    return { fin, opcode, payload };
  }
}
