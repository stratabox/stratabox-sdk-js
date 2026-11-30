import { DEFAULT_INIT_USER } from "../constants.js";
import {
  BackendKind,
  GpuMode,
  LayerKind,
  QoSClass,
  SandboxState,
  normalizeBackendKind,
  normalizeGpuMode,
  normalizeLayerKind,
  normalizeQoSClass,
  normalizeSandboxState,
} from "./enums.js";
import {
  asBoolRecord,
  asRecord,
  asStringArray,
  asStringRecord,
  decodeBase64,
} from "./helpers.js";

export interface RequestTelemetry {
  readonly retryCount: number;
  readonly placementRetries?: number;
  readonly autoResumed?: boolean;
  readonly autoResumeMs?: number;
}

export interface HealthzResult {
  status: string;
  [key: string]: unknown;
}

export interface SandboxInfo {
  sandboxId: string;
  edgeId: string;
  backend: BackendKind;
  state: SandboxState;
  projectId: string;
  taskId?: string;
  qosClass: QoSClass;
  gpuMode: GpuMode;
  gpu_mode: GpuMode;
  allocatedGpus: string[];
  allocated_gpus: string[];
  knowledgeCutoff?: string;
  knowledge_cutoff?: string;
  blockedRepos: string[];
  blocked_repos: string[];
  memoryLimitMb: number;
  cpuCoresLimit: number;
  ttlRunningStop: number;
  ttlMaxLifetime: number;
  initUser: string;
  baseLayer?: string;
  workspaceLayers: string[];
  toolkitLayers: string[];
  networkRules: Record<string, boolean>;
  customNetworkAllowlist: string[];
  createdAtMs: number;
  lastActiveAtMs: number;
  idleAutoPauseMs?: number;
  pauseCount: number;
  autoPauseCount: number;
  resumeCount: number;
  autoResumeCount: number;
  reclaimedBytes: number;
  totalPausedMs: number;
  restoreMode?: string;
  restore_mode?: string;
  retryCount: number;
  placementRetries: number;
}

export function fromWireSandboxInfo(raw: unknown, telemetry?: RequestTelemetry): SandboxInfo {
  const d = asRecord(raw, "SandboxInfo");
  const gpuMode =
    d["gpu_mode"] !== undefined && d["gpu_mode"] !== null
      ? normalizeGpuMode(String(d["gpu_mode"]))
      : GpuMode.NONE;
  const allocatedGpus = asStringArray(d["allocated_gpus"]);
  const blockedRepos = asStringArray(d["blocked_repos"]);
  const info: SandboxInfo = {
    sandboxId: String(d["sandbox_id"] ?? ""),
    edgeId: String(d["edge_id"] ?? ""),
    backend: normalizeBackendKind(String(d["backend"] ?? BackendKind.CONTAINER)),
    state: normalizeSandboxState(String(d["state"] ?? SandboxState.RUNNING)),
    projectId: String(d["project_id"] ?? ""),
    qosClass: normalizeQoSClass(String(d["qos_class"] ?? QoSClass.BE)),
    gpuMode,
    gpu_mode: gpuMode,
    allocatedGpus,
    allocated_gpus: allocatedGpus,
    blockedRepos,
    blocked_repos: blockedRepos,
    memoryLimitMb: Number(d["memory_limit_mb"] ?? 0),
    cpuCoresLimit: Number(d["cpu_cores_limit"] ?? 0),
    ttlRunningStop: Number(d["ttl_running_stop"] ?? 0),
    ttlMaxLifetime: Number(d["ttl_max_lifetime"] ?? 0),
    initUser: String(d["init_user"] ?? DEFAULT_INIT_USER),
    workspaceLayers: asStringArray(d["workspace_layers"]),
    toolkitLayers: asStringArray(d["toolkit_layers"]),
    networkRules: asBoolRecord(d["network_rules"]),
    customNetworkAllowlist: asStringArray(d["custom_network_allowlist"]),
    createdAtMs: Number(d["created_at_ms"] ?? 0),
    lastActiveAtMs: Number(d["last_active_at_ms"] ?? 0),
    pauseCount: Number(d["pause_count"] ?? 0),
    autoPauseCount: Number(d["auto_pause_count"] ?? 0),
    resumeCount: Number(d["resume_count"] ?? 0),
    autoResumeCount: Number(d["auto_resume_count"] ?? 0),
    reclaimedBytes: Number(d["reclaimed_bytes"] ?? 0),
    totalPausedMs: Number(d["total_paused_ms"] ?? 0),
    retryCount: telemetry?.retryCount ?? Number(d["retry_count"] ?? 0),
    placementRetries: telemetry?.placementRetries ?? Number(d["placement_retries"] ?? 0),
  };
  if (typeof d["task_id"] === "string") {
    info.taskId = d["task_id"];
  }
  if (typeof d["base_layer"] === "string") {
    info.baseLayer = d["base_layer"];
  }
  if (typeof d["idle_auto_pause_ms"] === "number") {
    info.idleAutoPauseMs = d["idle_auto_pause_ms"];
  }
  if (typeof d["knowledge_cutoff"] === "string") {
    info.knowledgeCutoff = d["knowledge_cutoff"];
    info.knowledge_cutoff = d["knowledge_cutoff"];
  }
  if (typeof d["restore_mode"] === "string") {
    info.restoreMode = d["restore_mode"];
    info.restore_mode = d["restore_mode"];
  }
  return info;
}

export interface ExecResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly durationMs: number;
  readonly replayedFromLog: boolean;
  readonly backgroundPid?: number;
  readonly autoResumed: boolean;
  readonly autoResumeMs: number;
  readonly retryCount: number;
}

export function fromWireExecResult(raw: unknown, telemetry?: RequestTelemetry): ExecResult {
  const d = asRecord(raw, "ExecResponse");
  const exitCode = Number(d["exit_code"] ?? 0);
  const bodyAutoResumed =
    d["auto_resumed"] !== undefined && d["auto_resumed"] !== null
      ? Boolean(d["auto_resumed"])
      : undefined;
  const autoResumed =
    bodyAutoResumed !== undefined
      ? bodyAutoResumed || Boolean(telemetry?.autoResumed)
      : Boolean(telemetry?.autoResumed ?? false);
  const bodyAutoResumeMs =
    d["auto_resume_ms"] !== undefined && d["auto_resume_ms"] !== null
      ? Number(d["auto_resume_ms"])
      : undefined;
  const autoResumeMs =
    bodyAutoResumeMs !== undefined && bodyAutoResumeMs > 0
      ? bodyAutoResumeMs
      : (telemetry?.autoResumeMs ?? bodyAutoResumeMs ?? 0);
  return {
    ok: exitCode === 0,
    exitCode,
    stdout: String(d["stdout"] ?? ""),
    stderr: String(d["stderr"] ?? ""),
    truncated: Boolean(d["truncated"] ?? false),
    durationMs: Number(d["duration_ms"] ?? 0),
    replayedFromLog: Boolean(d["replayed_from_log"] ?? false),
    ...(typeof d["background_pid"] === "number" ? { backgroundPid: d["background_pid"] } : {}),
    autoResumed,
    autoResumeMs,
    retryCount: telemetry?.retryCount ?? Number(d["retry_count"] ?? 0),
  };
}

export interface FnCallResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly compileDurationMs: number;
  readonly runDurationMs: number;
  readonly durationMs: number;
  readonly warmHit: boolean;
  readonly edgeId: string;
  readonly retryCount: number;
  readonly placementRetries: number;
  readonly outputFilesB64: Record<string, string>;
  readonly outputFiles: Record<string, Uint8Array>;
}

export function fromWireFnCallResult(raw: unknown, telemetry?: RequestTelemetry): FnCallResult {
  const d = asRecord(raw, "FnCallInvokeResponse");
  const exitCode = Number(d["exit_code"] ?? 0);
  const compileDurationMs = Number(d["compile_duration_ms"] ?? 0);
  const runDurationMs = Number(d["run_duration_ms"] ?? 0);
  const outputFilesB64 = asStringRecord(d["output_files_b64"]);
  const outputFiles: Record<string, Uint8Array> = {};
  for (const [relPath, b64] of Object.entries(outputFilesB64)) {
    outputFiles[relPath] = decodeBase64(b64);
  }
  return {
    ok: exitCode === 0,
    exitCode,
    stdout: String(d["stdout"] ?? ""),
    stderr: String(d["stderr"] ?? ""),
    truncated: Boolean(d["truncated"] ?? false),
    compileDurationMs,
    runDurationMs,
    durationMs: compileDurationMs + runDurationMs,
    warmHit: Boolean(d["warm_hit"] ?? false),
    edgeId: String(d["edge_id"] ?? ""),
    retryCount: telemetry?.retryCount ?? Number(d["retry_count"] ?? 0),
    placementRetries: telemetry?.placementRetries ?? Number(d["placement_retries"] ?? 0),
    outputFilesB64,
    outputFiles,
  };
}

export {
  fromWireCloseSessionResult,
  fromWireStreamFrame,
  fromWireStreamInputResult,
  fromWireStreamKillResult,
  fromWireStreamPollResult,
  fromWireStreamStartResult,
  type CloseSessionResult,
  type StreamFrame,
  type StreamInputResult,
  type StreamKillResult,
  type StreamPollResult,
  type StreamStartResult,
} from "./stream_responses.js";

export interface PauseResult {
  readonly sandboxId: string;
  readonly state: SandboxState;
  readonly reclaimedBytes: number;
  readonly cgroupReclaimedBytes: number;
  readonly advisedVmaBytes: number;
}

export function fromWirePauseResult(raw: unknown): PauseResult {
  const d = asRecord(raw, "PauseResponse");
  const reclaimedBytes = Number(d["reclaimed_bytes"] ?? 0);
  const cgroupReclaimedBytes =
    d["cgroup_reclaimed_bytes"] !== undefined && d["cgroup_reclaimed_bytes"] !== null
      ? Number(d["cgroup_reclaimed_bytes"])
      : reclaimedBytes;
  const advisedVmaBytes = Number(d["advised_vma_bytes"] ?? 0);
  return {
    sandboxId: String(d["sandbox_id"] ?? ""),
    state: normalizeSandboxState(String(d["state"] ?? SandboxState.PAUSED)),
    reclaimedBytes,
    cgroupReclaimedBytes,
    advisedVmaBytes,
  };
}

export interface ResumeResult {
  readonly sandboxId: string;
  readonly state: SandboxState;
  readonly autoResumed: boolean;
  readonly durationMs: number;
}

export function fromWireResumeResult(raw: unknown): ResumeResult {
  const d = asRecord(raw, "ResumeResponse");
  return {
    sandboxId: String(d["sandbox_id"] ?? ""),
    state: normalizeSandboxState(String(d["state"] ?? SandboxState.RUNNING)),
    autoResumed: Boolean(d["auto_resumed"] ?? false),
    durationMs: Number(d["duration_ms"] ?? 0),
  };
}

export interface StopSandboxResult {
  readonly sandboxId: string;
  readonly state: SandboxState;
}

export function fromWireStopSandboxResult(raw: unknown): StopSandboxResult {
  const d = asRecord(raw, "StopSandboxResponse");
  return {
    sandboxId: String(d["sandbox_id"] ?? ""),
    state: normalizeSandboxState(String(d["state"] ?? SandboxState.STOPPED)),
  };
}

export interface PackDiffResult {
  readonly layerId: string;
  readonly layerKind: LayerKind;
  readonly sizeBytes: number;
  readonly scrubbedEntries: number;
}

export function fromWirePackDiffResult(raw: unknown): PackDiffResult {
  const d = asRecord(raw, "PackDiffResponse");
  return {
    layerId: String(d["layer_id"] ?? ""),
    layerKind: normalizeLayerKind(String(d["layer_kind"] ?? LayerKind.WORKSPACE)),
    sizeBytes: Number(d["size_bytes"] ?? 0),
    scrubbedEntries: Number(d["scrubbed_entries"] ?? 0),
  };
}

export interface UpdateNetworkRulesResult {
  readonly sandboxId: string;
  readonly networkRules: Record<string, boolean>;
  readonly customNetworkAllowlist: string[];
}

export function fromWireUpdateNetworkRulesResult(raw: unknown): UpdateNetworkRulesResult {
  const d = asRecord(raw, "UpdateNetworkRulesResponse");
  return {
    sandboxId: String(d["sandbox_id"] ?? ""),
    networkRules: asBoolRecord(d["network_rules"]),
    customNetworkAllowlist: asStringArray(d["custom_network_allowlist"]),
  };
}

export interface BatchStopResult {
  readonly stoppedIds: string[];
  readonly stoppedCount: number;
  readonly failed: Record<string, string>;
}

export function fromWireBatchStopResult(raw: unknown): BatchStopResult {
  const d = asRecord(raw, "BatchStopSandboxesResponse");
  const stoppedIds = asStringArray(d["stopped_ids"]);
  return {
    stoppedIds,
    stoppedCount: stoppedIds.length,
    failed: asStringRecord(d["failed"]),
  };
}
