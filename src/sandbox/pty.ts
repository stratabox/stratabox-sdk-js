import type net from "node:net";

import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_STRATABOX_ENDPOINT,
  HEADER_AUTO_RESUMED,
  MAX_RPC_FRAME_BYTES,
  ROUTES,
} from "../constants.js";
import { InvalidArgumentError, SandboxFailedError, TransportError } from "../errors.js";
import {
  validateBoundedInt,
  validatePositiveInt,
  validateTimeoutMs,
  type PtyConnectOptions,
  type RequestTelemetry,
} from "../models.js";
import {
  OP_BINARY,
  OP_CLOSE,
  OP_CONTINUATION,
  OP_PING,
  OP_PONG,
  OP_TEXT,
  SocketByteReader,
  encodeMaskedClientFrame,
  parseAutoResumedHeader,
  resolvePtyConnectOptions,
  type PtyEvent,
  type PtyExitEvent,
  type PtyOutputEvent,
  type PtyReadOptions,
} from "./pty_frames.js";
import { openUpgradedSocket } from "./pty_ws.js";
import { fmtSandboxRoute } from "./transport.js";

export {
  resolvePtyConnectOptions,
  type PtyEvent,
  type PtyExitEvent,
  type PtyOutputEvent,
  type PtyReadOptions,
};

/**
 * Full-duplex interactive RFC 6455 WebSocket PTY session (`GET /v1/sandboxes/{id}/pty`).
 */
export class PtySession implements AsyncIterable<PtyEvent>, AsyncDisposable {
  readonly sandboxId: string;
  readonly sandbox_id: string;

  private readonly _socket: net.Socket;
  private readonly _reader: SocketByteReader;
  private readonly _edgeId?: string;
  private _writeChain: Promise<void> = Promise.resolve();
  private _exitCode: number | null = null;
  private _fragOpcode: number | null = null;
  private _fragParts: Buffer[] = [];
  private _fragBytes = 0;
  private _closeSent = false;
  private _closed = false;
  private _done = false;

  private constructor(params: {
    sandboxId: string;
    edgeId?: string;
    socket: net.Socket;
    reader: SocketByteReader;
  }) {
    this.sandboxId = params.sandboxId;
    this.sandbox_id = params.sandboxId;
    this._edgeId = params.edgeId;
    this._socket = params.socket;
    this._reader = params.reader;
  }

  static async connect(params: {
    endpoint?: string;
    token?: string;
    extraHeaders?: Readonly<Record<string, string>>;
    sandboxId: string;
    options?: PtyConnectOptions;
    defaultEdgeId?: string;
    onTelemetry?: (telemetry: RequestTelemetry) => void;
  }): Promise<PtySession> {
    const cleanId = typeof params.sandboxId === "string" ? params.sandboxId.trim() : "";
    if (cleanId.length === 0) {
      throw new InvalidArgumentError("sandboxId must not be empty");
    }

    const opts = params.options ?? {};
    const cols = validateBoundedInt(opts.cols ?? 80, 1, 65535, "cols");
    const rows = validateBoundedInt(opts.rows ?? 24, 1, 65535, "rows");
    const cmd = opts.cmd === undefined ? "/bin/sh" : opts.cmd;
    const rawTimeoutMs = opts.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
    const timeoutMs =
      rawTimeoutMs === 0 ? DEFAULT_EXEC_TIMEOUT_MS : validateTimeoutMs(rawTimeoutMs, "timeoutMs");

    const wsPath = fmtSandboxRoute(ROUTES.SANDBOX_PTY, cleanId);
    const search = new URLSearchParams();
    if (cmd !== null) search.set("cmd", String(cmd));
    search.set("cols", String(cols));
    search.set("rows", String(rows));
    if (opts.cwd !== undefined) search.set("cwd", String(opts.cwd));
    search.set("pty", (opts.pty ?? true) ? "true" : "false");
    if (opts.user !== undefined) search.set("user", String(opts.user));
    if (opts.env && Object.keys(opts.env).length > 0) {
      const envMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(opts.env)) envMap[String(k)] = String(v);
      search.set("env_b64", Buffer.from(JSON.stringify(envMap), "utf8").toString("base64url"));
    }

    const { socket, reader, headers } = await openUpgradedSocket({
      endpoint: params.endpoint ?? DEFAULT_STRATABOX_ENDPOINT,
      wsPathAndQuery: `${wsPath}?${search.toString()}`,
      token: params.token ?? "",
      extraHeaders: params.extraHeaders,
      timeoutMs,
      signal: opts.signal,
      edgeId: params.defaultEdgeId,
    });

    const autoResumed = parseAutoResumedHeader(headers[HEADER_AUTO_RESUMED]);
    params.onTelemetry?.({
      retryCount: 0,
      ...(autoResumed !== undefined ? { autoResumed } : {}),
    });

    return new PtySession({ sandboxId: cleanId, edgeId: params.defaultEdgeId, socket, reader });
  }

  get exitCode(): number | null {
    return this._exitCode;
  }

  get exit_code(): number | null {
    return this._exitCode;
  }

  get closed(): boolean {
    return this._closed;
  }

  get isClosed(): boolean {
    return this._closed;
  }

  private _enqueueFrame(opcode: number, payload: Uint8Array): Promise<void> {
    const encoded = encodeMaskedClientFrame(opcode, payload);
    const run = async (): Promise<void> => {
      if (this._socket.destroyed || !this._socket.writable) {
        throw new TransportError("WebSocket PTY session is already closed", {
          statusCode: 503,
          edgeId: this._edgeId,
        });
      }
      await new Promise<void>((resolve, reject) => {
        this._socket.write(encoded, (err) => {
          if (err) {
            reject(
              new TransportError(`WebSocket PTY write failed: ${err.message}`, {
                statusCode: 503,
                edgeId: this._edgeId,
                cause: err,
              }),
            );
          } else {
            resolve();
          }
        });
      });
    };

    const next = this._writeChain.then(run, run);
    this._writeChain = next.catch(() => {});
    return next;
  }

  async send(data: Uint8Array | string): Promise<void> {
    if (typeof data === "string") {
      await this._enqueueFrame(OP_BINARY, Buffer.from(data, "utf8"));
      return;
    }
    if (data instanceof Uint8Array) {
      await this._enqueueFrame(OP_BINARY, data);
      return;
    }
    throw new InvalidArgumentError(`data must be a Uint8Array or string, got ${typeof data}`);
  }

  async sendStdin(data: Uint8Array | string): Promise<void> {
    return this.send(data);
  }

  async resize(cols: number, rows: number): Promise<void> {
    const validCols = validateBoundedInt(cols, 1, 65535, "cols");
    const validRows = validateBoundedInt(rows, 1, 65535, "rows");
    await this._enqueueFrame(
      OP_TEXT,
      Buffer.from(JSON.stringify({ type: "resize", cols: validCols, rows: validRows }), "utf8"),
    );
  }

  async sendSignal(sig: number): Promise<void> {
    const validSig = validatePositiveInt(sig, "signal");
    await this._enqueueFrame(
      OP_TEXT,
      Buffer.from(JSON.stringify({ type: "signal", signal: validSig }), "utf8"),
    );
  }

  async signal(sig: number): Promise<void> {
    return this.sendSignal(sig);
  }

  async sendEof(): Promise<void> {
    await this._enqueueFrame(OP_TEXT, Buffer.from('{"type":"eof"}', "utf8"));
  }

  async nextEvent(options?: PtyReadOptions): Promise<PtyEvent | null> {
    if (this._done) return null;
    const timeoutMs =
      options?.timeoutMs !== undefined
        ? validateTimeoutMs(options.timeoutMs, "timeoutMs")
        : undefined;

    while (true) {
      const frame = await this._reader.readRawWsFrame({
        timeoutMs,
        signal: options?.signal,
        allowCleanZeroEof: this._fragOpcode === null,
        edgeId: this._edgeId,
      });
      if (frame === null) {
        this._done = true;
        this._closed = true;
        return null;
      }

      if (frame.opcode === OP_PING) {
        try {
          await this._enqueueFrame(OP_PONG, frame.payload);
        } catch {
          // Ignore Pong write errors on closing sockets.
        }
        continue;
      }
      if (frame.opcode === OP_PONG) continue;
      if (frame.opcode === OP_CLOSE) {
        this._done = true;
        await this._bestEffortSendClose();
        this._closed = true;
        this._socket.destroy();
        return null;
      }

      let msgOpcode: number;
      let msgPayload: Buffer;
      if (frame.opcode === OP_BINARY || frame.opcode === OP_TEXT) {
        if (this._fragOpcode !== null) {
          this._done = true;
          throw new TransportError("new data frame started before continuation completed", {
            statusCode: 502,
            edgeId: this._edgeId,
          });
        }
        if (frame.fin) {
          msgOpcode = frame.opcode;
          msgPayload = frame.payload;
        } else {
          this._fragOpcode = frame.opcode;
          this._fragParts = [frame.payload];
          this._fragBytes = frame.payload.length;
          continue;
        }
      } else if (frame.opcode === OP_CONTINUATION) {
        if (this._fragOpcode === null) {
          this._done = true;
          throw new TransportError("unexpected WebSocket continuation frame", {
            statusCode: 502,
            edgeId: this._edgeId,
          });
        }
        if (this._fragBytes + frame.payload.length > MAX_RPC_FRAME_BYTES) {
          this._done = true;
          throw new TransportError(
            `fragmented WebSocket PTY message exceeds ${MAX_RPC_FRAME_BYTES} byte limit`,
            { statusCode: 502, edgeId: this._edgeId },
          );
        }
        this._fragParts.push(frame.payload);
        this._fragBytes += frame.payload.length;
        if (!frame.fin) continue;
        msgOpcode = this._fragOpcode;
        msgPayload = Buffer.concat(this._fragParts, this._fragBytes);
        this._fragOpcode = null;
        this._fragParts = [];
        this._fragBytes = 0;
      } else {
        continue;
      }

      if (msgOpcode === OP_BINARY) {
        if (msgPayload.length > 0) {
          return {
            type: "output",
            data: new Uint8Array(msgPayload.buffer, msgPayload.byteOffset, msgPayload.byteLength),
            text: msgPayload.toString("utf8"),
          };
        }
        continue;
      }

      if (msgOpcode === OP_TEXT) {
        let doc: Record<string, unknown> | undefined;
        try {
          const parsed = JSON.parse(msgPayload.toString("utf8"));
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            doc = parsed as Record<string, unknown>;
          }
        } catch {
          doc = undefined;
        }
        if (!doc) continue;

        if (doc["type"] === "exit") {
          const rawCode = doc["exit_code"];
          const code = typeof rawCode === "number" ? Math.trunc(rawCode) : Number(rawCode ?? 0);
          this._exitCode = Number.isFinite(code) ? code : 0;
          this._done = true;
          await this._bestEffortSendClose();
          this._closed = true;
          return { type: "exit", exitCode: this._exitCode, exit_code: this._exitCode };
        }
        if (doc["type"] === "error") {
          this._done = true;
          const message =
            typeof doc["message"] === "string" ? doc["message"] : "remote PTY error";
          throw new SandboxFailedError(message, { statusCode: 502, edgeId: this._edgeId });
        }
      }
    }
  }

  private async _bestEffortSendClose(): Promise<void> {
    if (!this._closeSent && !this._socket.destroyed && this._socket.writable) {
      this._closeSent = true;
      try {
        await this._enqueueFrame(OP_CLOSE, new Uint8Array(0));
      } catch {
        // Ignore close frame write errors.
      }
    }
  }

  async recv(options?: PtyReadOptions): Promise<Uint8Array> {
    const ev = await this.nextEvent(options);
    if (ev === null || ev.type === "exit") return new Uint8Array(0);
    return ev.data;
  }

  async wait(options?: PtyReadOptions): Promise<number | null> {
    while ((await this.nextEvent(options)) !== null) {
      // Drain until exit or close.
    }
    return this._exitCode;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<PtyEvent, void, void> {
    while (true) {
      const ev = await this.nextEvent();
      if (ev === null) return;
      yield ev;
    }
  }

  async close(): Promise<void> {
    this._done = true;
    await this._bestEffortSendClose();
    this._closed = true;
    if (!this._socket.destroyed) {
      this._socket.end();
      this._socket.destroy();
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}
