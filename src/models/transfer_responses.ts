import { SnapshotRestoreMode, type SnapshotRestoreModeInput } from "./enums.js";
import { asRecord } from "./helpers.js";
import {
  fromWireSandboxInfo,
  type RequestTelemetry,
  type SandboxInfo,
} from "./sandbox_responses.js";

export interface ForkSandboxResult {
  readonly parentId: string;
  readonly parent_id: string;
  readonly snapshotId: string;
  readonly snapshot_id: string;
  readonly sandboxes: SandboxInfo[];
  readonly durationMs: number;
  readonly duration_ms: number;
}

export function fromWireForkSandboxResult(
  raw: unknown,
  telemetry?: RequestTelemetry,
): ForkSandboxResult {
  const d = asRecord(raw, "ForkSandboxResponse");
  const parentId = String(d["parent_id"] ?? "");
  const snapshotId = String(d["snapshot_id"] ?? "");
  const sandboxes = Array.isArray(d["sandboxes"])
    ? d["sandboxes"].map((item) => fromWireSandboxInfo(item, telemetry))
    : [];
  const durationMs = Number(d["duration_ms"] ?? 0);
  return {
    parentId,
    parent_id: parentId,
    snapshotId,
    snapshot_id: snapshotId,
    sandboxes,
    durationMs,
    duration_ms: durationMs,
  };
}

export interface TransferTicketExpiryOptions {
  /** Override current epoch timestamp in milliseconds (defaults to `Date.now()`). */
  nowMs?: number;
  /** Pre-expiry refresh skew in milliseconds (default: `0`; `directEdge` uses `5000`). */
  skewMs?: number;
}

export interface TransferTicketResult {
  readonly sandboxId: string;
  readonly sandbox_id: string;
  readonly edgeEndpoint: string;
  readonly edge_endpoint: string;
  readonly ticket: string;
  readonly expiresAtMs: number;
  readonly expires_at_ms: number;
  isExpired(options?: TransferTicketExpiryOptions): boolean;
}

export type TransferTicket = TransferTicketResult;

export function createTransferTicketObject(params: {
  sandboxId: string;
  edgeEndpoint: string;
  ticket: string;
  expiresAtMs: number;
}): TransferTicketResult {
  const cleanEdge = params.edgeEndpoint.trim().replace(/\/+$/, "");
  const expiresAtMs = Number(params.expiresAtMs ?? 0);
  return {
    sandboxId: params.sandboxId,
    sandbox_id: params.sandboxId,
    edgeEndpoint: cleanEdge,
    edge_endpoint: cleanEdge,
    ticket: params.ticket,
    expiresAtMs,
    expires_at_ms: expiresAtMs,
    isExpired(options: TransferTicketExpiryOptions = {}): boolean {
      if (expiresAtMs <= 0) {
        return false;
      }
      const nowMs = options.nowMs !== undefined ? options.nowMs : Date.now();
      const skewMs = options.skewMs ?? 0;
      return nowMs + skewMs >= expiresAtMs;
    },
  };
}

export function fromWireTransferTicketResult(raw: unknown): TransferTicketResult {
  const d = asRecord(raw, "TransferTicketResponse");
  return createTransferTicketObject({
    sandboxId: String(d["sandbox_id"] ?? ""),
    edgeEndpoint: String(d["edge_endpoint"] ?? ""),
    ticket: String(d["ticket"] ?? ""),
    expiresAtMs: Number(d["expires_at_ms"] ?? 0),
  });
}

export type ForkCountOrOptions = number | {
  count?: number;
  restoreMode?: SnapshotRestoreModeInput;
  restore_mode?: SnapshotRestoreModeInput;
};

export const DEFAULT_FORK_RESTORE_MODE = SnapshotRestoreMode.AUTO;
