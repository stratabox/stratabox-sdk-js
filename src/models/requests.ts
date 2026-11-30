import type {
  BackendKindInput,
  GpuModeInput,
  LayerKindInput,
  LayerUploadFormatInput,
  QoSClassInput,
  SandboxStateInput,
  SnapshotKindInput,
  SnapshotRestoreModeInput,
} from "./enums.js";

export interface RequestOptions {
  /** Per-request timeout in milliseconds (overrides client default). */
  timeoutMs?: number;
  /** Optional `AbortSignal` to cancel this request or retry sleep. */
  signal?: AbortSignal;
  /** Override maximum retry attempts for this call. */
  maxRetries?: number;
}

export interface RunSandboxOptions extends RequestOptions {
  /** Optional `init_dirs` override for directories created inside the sandbox at startup. */
  initDirs?: readonly string[];
  init_dirs?: readonly string[];
  /** Optional `gpu_mode` override (`"none" | "shared" | "exclusive_mig"`). */
  gpuMode?: GpuModeInput;
  gpu_mode?: GpuModeInput;
  /** Optional `gpu_count` override (`>= 1`). */
  gpuCount?: number;
  gpu_count?: number;
  /** Optional L7 Time-Machine ISO-8601 date/timestamp cutoff (`YYYY-MM-DD` or RFC3339). */
  knowledgeCutoff?: string;
  knowledge_cutoff?: string;
  /** Optional L7 Time-Machine blocked repository patterns. */
  blockedRepos?: readonly string[];
  blocked_repos?: readonly string[];
}

export interface BaseSandboxRunArgs {
  containerImage?: string;
  vmImage?: string;
  baseLayer?: string;
  workspaceLayers?: readonly string[];
  toolkitLayers?: readonly string[];
  memoryLimitMb?: number;
  cpuCoresLimit?: number;
  cpuMillicores?: number;
  qosClass?: QoSClassInput;
  gpuMode?: GpuModeInput;
  gpu_mode?: GpuModeInput;
  gpuCount?: number;
  gpu_count?: number;
  knowledgeCutoff?: string;
  knowledge_cutoff?: string;
  blockedRepos?: readonly string[];
  blocked_repos?: readonly string[];
  ttlRunningStop?: number;
  ttlMaxLifetime?: number;
  idleAutoPauseMs?: number;
  scratchQuotaMb?: number;
  dnsServers?: readonly string[];
  applyOciConfig?: boolean;
  initDirs?: readonly string[];
  init_dirs?: readonly string[];
  fromSnapshotId?: string;
  from_snapshot_id?: string;
  snapshotRestoreMode?: SnapshotRestoreModeInput;
  snapshot_restore_mode?: SnapshotRestoreModeInput;
  networkRules?: Readonly<Record<string, boolean>>;
  customNetworkAllowlist?: readonly string[];
  initUser?: string;
  hardwareTags?: readonly string[];
  projectId?: string;
  taskId?: string;
  env?: Readonly<Record<string, string>>;
  enableDockerDisk?: boolean;
  createTimeoutMs?: number;
}

export interface SandboxRunArgs extends BaseSandboxRunArgs {
  backend?: BackendKindInput;
}

export type CreateSandboxArgs = SandboxRunArgs;
export type ContainerRunArgs = BaseSandboxRunArgs;
export type MicroVmRunArgs = BaseSandboxRunArgs;
export type VmRunArgs = BaseSandboxRunArgs;

export interface SandboxGroupOptions extends RunSandboxOptions {
  /** Number of homogeneous sandboxes to create when `args` is a single object or omitted. */
  count?: number;
  /** Override/default backend for `runSandboxGroup`. */
  backend?: BackendKindInput;
  /** Maximum concurrent create calls (default: 64). */
  concurrency?: number;
  /** Automatically stop already-created sandboxes if any creation in the batch fails (default: `true`). */
  cleanupOnError?: boolean;
}

export interface FnCallArgs {
  language?: string;
  code: string;
  /** Auxiliary files mapped from relative path -> UTF-8 string or raw binary `Uint8Array`. */
  files?: Readonly<Record<string, string | Uint8Array>>;
  /** Explicit base64-encoded binary auxiliary files. */
  filesB64?: Readonly<Record<string, string>>;
  compileCmd?: string;
  runCmd?: string;
  stdin?: string | Uint8Array;
  useWarmPython?: boolean;
  gpuMode?: GpuModeInput;
  gpu_mode?: GpuModeInput;
  timeoutMs?: number;
  maxOutputBytes?: number;
  projectId?: string;
  taskId?: string;
  env?: Readonly<Record<string, string>>;
  /** When `true`, return generated workspace files in `result.outputFilesB64` / `result.outputFiles`. */
  returnWorkspaceFiles?: boolean;
}

export interface ListSandboxesFilter {
  projectId?: string;
  state?: SandboxStateInput;
  backend?: BackendKindInput;
  taskId?: string;
  includeStopped?: boolean;
}

export interface ListLayersFilter {
  kind?: LayerKindInput;
  prefix?: string;
}

export interface UploadLayerOptions extends RequestOptions {
  kind?: LayerKindInput;
  overwrite?: boolean;
}

export interface UploadLayerStreamOptions extends RequestOptions {
  kind?: LayerKindInput;
  format?: LayerUploadFormatInput;
  overwrite?: boolean;
}

export interface ImportOciLayerOptions extends RequestOptions {
  imageRef?: string;
  multiDevice?: boolean;
  overwrite?: boolean;
  pullIfMissing?: boolean;
}

export interface ExecOptions extends RequestOptions {
  sessionId?: string;
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  user?: string;
  maxOutputBytes?: number;
  background?: boolean;
  stdin?: string | Uint8Array;
  rolloutId?: string;
  stepSeq?: number;
  idempotencyKey?: string;
}

export interface StreamStartOptions extends RequestOptions {
  sessionId?: string;
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  user?: string;
  pty?: boolean;
  maxOutputBytes?: number;
}

export interface StreamInputOptions extends RequestOptions {
  eof?: boolean;
}

export interface StreamPollOptions extends RequestOptions {
  afterSeq?: number;
  waitMs?: number;
}

export interface StreamKillOptions extends RequestOptions {
  /** POSIX signal number to send to the stream process group (default: `9` / `SIGKILL`). */
  killSignal?: number;
}

export interface StreamShellOptions extends StreamStartOptions {
  stdin?: string | Uint8Array;
  stdinEof?: boolean;
  waitMs?: number;
  pollIntervalMs?: number;
  /** Best-effort call `streamKill()` if the generator is closed, aborted, or times out early (default: `true`). */
  killOnCancel?: boolean;
}

export interface ReadFileOptions extends RequestOptions {
  offset?: number;
  maxBytes?: number;
  /** Maximum bytes fetched per paginated HTTP request (default: 16 MiB). */
  chunkSize?: number;
}

export type TextEncoding =
  | "utf8"
  | "utf-8"
  | "ascii"
  | "latin1"
  | "base64"
  | "hex"
  | "utf16le"
  | "ucs2";

export interface ReadTextOptions extends ReadFileOptions {
  encoding?: TextEncoding;
}

export interface WriteFileOptions extends RequestOptions {
  mode?: number;
  createDirs?: boolean;
  /** Append to existing file instead of truncating (default: `false`). */
  append?: boolean;
  /** Maximum bytes uploaded per sequential HTTP chunk (default: 16 MiB). */
  chunkSize?: number;
}

export interface UploadFilePathOptions extends RequestOptions {
  mode?: number;
  createDirs?: boolean;
  /** Chunk size for streaming from local disk (default: 16 MiB). */
  chunkSize?: number;
}

export interface DownloadFilePathOptions extends RequestOptions {
  /** Chunk size for streaming to local disk (default: 16 MiB). */
  chunkSize?: number;
}

export interface BatchFileEntry {
  path: string;
  content: string | Uint8Array;
  mode?: number;
  createDirs?: boolean;
  append?: boolean;
}

export type BatchFilesInput =
  | Readonly<Record<string, string | Uint8Array>>
  | ReadonlyMap<string, string | Uint8Array>
  | readonly BatchFileEntry[];

export interface WriteFilesOptions extends RequestOptions {
  mode?: number;
  createDirs?: boolean;
}

export interface UploadTarOptions extends RequestOptions {
  destDir?: string;
}

export interface DownloadTarOptions extends RequestOptions {
  /** If provided, safely extract the downloaded archive into `destDir`. */
  destDir?: string | URL;
}

export type DownloadDirOptions = RequestOptions;

export interface DeleteFileOptions extends RequestOptions {
  recursive?: boolean;
}

export interface HttpProxyRequestOptions extends RequestOptions {
  headers?: Readonly<Record<string, string>>;
  body?: string | Uint8Array;
}

export interface HttpProxyRequest extends HttpProxyRequestOptions {
  method: string;
  url: string;
}

export interface PackDiffOptions extends RequestOptions {
  layerId?: string;
  layerKind?: LayerKindInput;
  scrubPaths?: readonly string[];
  scrubBuilderUid?: number;
}

export interface UpdateNetworkRulesOptions extends RequestOptions {
  customNetworkAllowlist?: readonly string[];
  customAllowlist?: readonly string[];
}

export interface UpdateNetworkRulesInput extends RequestOptions {
  networkRules: Readonly<Record<string, boolean>>;
  customNetworkAllowlist?: readonly string[];
  customAllowlist?: readonly string[];
}

export interface CreateSnapshotOptions extends RequestOptions {
  snapshotId?: string;
  snapshotKind?: SnapshotKindInput;
  keepRunning?: boolean;
  labels?: Readonly<Record<string, string>>;
}

export interface CloneSnapshotOptions extends RequestOptions {
  restoreMode?: SnapshotRestoreModeInput;
  restore_mode?: SnapshotRestoreModeInput;
  projectId?: string;
  taskId?: string;
  ttlRunningStop?: number;
  ttlMaxLifetime?: number;
  networkRules?: Readonly<Record<string, boolean>>;
  customNetworkAllowlist?: readonly string[];
  qosClass?: QoSClassInput;
  idleAutoPauseMs?: number;
  knowledgeCutoff?: string;
  knowledge_cutoff?: string;
  blockedRepos?: readonly string[];
  blocked_repos?: readonly string[];
}

export interface SelectPlacementRequest {
  backend?: BackendKindInput;
  gpuMode?: GpuModeInput;
  gpu_mode?: GpuModeInput;
  gpuCount?: number;
  gpu_count?: number;
  hardwareTags?: readonly string[];
  requiredLayers?: readonly string[];
  requiredSnapshotId?: string;
  required_snapshot_id?: string;
  memoryLimitMb?: number;
  cpuCoresLimit?: number;
  excludeEdges?: readonly string[];
}

export * from "./transfer_requests.js";
export {
  toWireCloneSnapshotRequest,
  toWireCreateSandboxRequest,
  toWireFnCallRequest,
  toWireForkSandboxRequest,
  toWireTransferTicketRequest,
} from "./wire_requests.js";
