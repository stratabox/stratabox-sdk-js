import { StreamChannel, normalizeStreamChannel } from "./enums.js";
import { asRecord, decodeBase64 } from "./helpers.js";

export interface StreamStartResult {
  readonly streamId: string;
  readonly sessionId: string;
}

export function fromWireStreamStartResult(raw: unknown): StreamStartResult {
  const d = asRecord(raw, "StreamStartResponse");
  return {
    streamId: String(d["stream_id"] ?? ""),
    sessionId: String(d["session_id"] ?? ""),
  };
}

export interface StreamInputResult {
  readonly accepted: boolean;
}

export function fromWireStreamInputResult(raw: unknown): StreamInputResult {
  const d = asRecord(raw, "StreamInputResponse");
  return {
    accepted: Boolean(d["accepted"] ?? false),
  };
}

export interface StreamFrame {
  readonly seq: number;
  readonly channel: StreamChannel;
  readonly dataB64?: string;
  readonly data: Uint8Array;
  readonly text: string;
  readonly exitCode?: number;
  readonly eof: boolean;
}

export function fromWireStreamFrame(raw: unknown): StreamFrame {
  const d = asRecord(raw, "StreamFrame");
  const dataB64 = typeof d["data_b64"] === "string" ? d["data_b64"] : undefined;
  const data = dataB64 !== undefined ? decodeBase64(dataB64) : new Uint8Array(0);
  const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  return {
    seq: Number(d["seq"] ?? 0),
    channel: normalizeStreamChannel(String(d["channel"] ?? StreamChannel.STDOUT)),
    ...(dataB64 !== undefined ? { dataB64 } : {}),
    data,
    text,
    ...(typeof d["exit_code"] === "number" ? { exitCode: d["exit_code"] } : {}),
    eof: Boolean(d["eof"] ?? false),
  };
}

export interface StreamPollResult {
  readonly streamId: string;
  readonly frames: StreamFrame[];
  readonly done: boolean;
  readonly truncated: boolean;
}

export function fromWireStreamPollResult(raw: unknown): StreamPollResult {
  const d = asRecord(raw, "StreamPollResponse");
  const frames = Array.isArray(d["frames"])
    ? d["frames"].map((f) => fromWireStreamFrame(f))
    : [];
  return {
    streamId: String(d["stream_id"] ?? ""),
    frames,
    done: Boolean(d["done"] ?? false),
    truncated: Boolean(d["truncated"] ?? false),
  };
}

export interface StreamKillResult {
  readonly streamId: string;
  readonly killed: boolean;
}

export function fromWireStreamKillResult(raw: unknown): StreamKillResult {
  const d = asRecord(raw, "StreamKillResponse");
  return {
    streamId: String(d["stream_id"] ?? ""),
    killed: Boolean(d["killed"] ?? false),
  };
}

export interface CloseSessionResult {
  readonly sessionId: string;
  readonly closed: boolean;
  readonly killedProcesses: number;
}

export function fromWireCloseSessionResult(raw: unknown): CloseSessionResult {
  const d = asRecord(raw, "CloseSessionResponse");
  return {
    sessionId: String(d["session_id"] ?? ""),
    closed: Boolean(d["closed"] ?? false),
    killedProcesses: Number(d["killed_processes"] ?? 0),
  };
}
