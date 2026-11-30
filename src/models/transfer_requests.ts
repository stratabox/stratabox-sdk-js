import type {
  SnapshotRestoreModeInput,
  TransferTicketScopeInput,
} from "./enums.js";
import type { RequestOptions } from "./requests.js";
import type { TransferTicketResult } from "./transfer_responses.js";

export interface ForkSandboxOptions extends RequestOptions {
  /** Number of parallel clones to fork (`1 <= count <= 128`, default: `1`). */
  count?: number;
  restoreMode?: SnapshotRestoreModeInput;
  restore_mode?: SnapshotRestoreModeInput;
  ttlSecs?: number;
  ttl_secs?: number;
  autoPauseIdleSecs?: number;
  auto_pause_idle_secs?: number;
  labels?: Readonly<Record<string, string>>;
}

export interface PtyConnectOptions {
  /** Command to run inside the PTY (defaults to `"/bin/sh"`; pass `null` to omit `cmd`). */
  cmd?: string | null;
  /** Terminal width in columns (`1..=65535`, default: `80`). */
  cols?: number;
  /** Terminal height in rows (`1..=65535`, default: `24`). */
  rows?: number;
  /** Initial working directory inside the sandbox. */
  cwd?: string;
  /** Allocate a pseudo-terminal (`true`, default) or raw stdio pipes (`false`). */
  pty?: boolean;
  /** Optional execution user inside the sandbox. */
  user?: string;
  /** Optional environment variables injected into the spawned PTY process (`env_b64`). */
  env?: Readonly<Record<string, string>>;
  /** TCP + WebSocket `101 Switching Protocols` handshake timeout in milliseconds. */
  timeoutMs?: number;
  /** Optional `AbortSignal` to cancel the WebSocket handshake. */
  signal?: AbortSignal;
}

export type PtyRequest = PtyConnectOptions;

export interface PreviewUrlOptions {
  /** Explicit wildcard preview domain (e.g. `"sandbox.yourdomain.com"`). */
  domain?: string;
  /** Explicit URL scheme override (`"http"` or `"https"`). */
  scheme?: string;
}

export interface CreateTransferTicketOptions extends RequestOptions {
  ttlSecs?: number;
  ttl_secs?: number;
  scope?: TransferTicketScopeInput;
}

export type RawUploadSource =
  | ReadableStream<Uint8Array>
  | AsyncIterable<Uint8Array | string>
  | Iterable<Uint8Array | string>
  | Uint8Array
  | ArrayBuffer
  | string
  | URL;

export interface UploadFileStreamOptions extends RequestOptions {
  mode?: number;
  createParents?: boolean;
  create_parents?: boolean;
  createDirs?: boolean;
  create_dirs?: boolean;
  append?: boolean;
  directEdge?: boolean;
  direct_edge?: boolean;
  transferTicket?: TransferTicketResult;
  transfer_ticket?: TransferTicketResult;
}

export interface DownloadFileStreamOptions extends RequestOptions {
  offset?: number;
  maxBytes?: number;
  max_bytes?: number;
  directEdge?: boolean;
  direct_edge?: boolean;
  transferTicket?: TransferTicketResult;
  transfer_ticket?: TransferTicketResult;
}

export interface DownloadTarStreamOptions extends RequestOptions {
  directEdge?: boolean;
  direct_edge?: boolean;
  transferTicket?: TransferTicketResult;
  transfer_ticket?: TransferTicketResult;
}
