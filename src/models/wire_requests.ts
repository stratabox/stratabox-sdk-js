import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_INIT_USER,
  DEFAULT_MAX_STDOUT_BYTES,
  DEFAULT_MEMORY_LIMIT_MB,
  DEFAULT_TTL_MAX_LIFETIME_SECS,
  DEFAULT_TTL_RUNNING_STOP_SECS,
} from "../constants.js";
import { InvalidArgumentError } from "../errors.js";
import {
  BackendKind,
  GpuMode,
  QoSClass,
  SnapshotRestoreMode,
  normalizeBackendKind,
  normalizeGpuMode,
  normalizeQoSClass,
  normalizeSnapshotRestoreMode,
  normalizeTransferTicketScope,
  type BackendKindInput,
  type GpuModeInput,
} from "./enums.js";
import {
  asBoolRecord,
  asStringRecord,
  encodeBase64,
  normalizeBlockedRepos,
  normalizeInitDirs,
  resolveCpuLimits,
  validateBoundedInt,
  validateGpuCount,
  validateKnowledgeCutoff,
  validateNonNegativeInt,
  validatePositiveInt,
  validateTimeoutMs,
} from "./helpers.js";
import type {
  CloneSnapshotOptions,
  CreateTransferTicketOptions,
  FnCallArgs,
  ForkSandboxOptions,
  SandboxRunArgs,
} from "./requests.js";

export interface WireCreateSandboxContext {
  defaultBackend: BackendKind;
  overrideBackend?: BackendKindInput;
  defaultBaseLayer: string;
  timeoutMs?: number;
  initDirs?: readonly string[];
  gpuMode?: GpuModeInput;
  gpuCount?: number;
  knowledgeCutoff?: string;
  blockedRepos?: readonly string[];
}

export function toWireCreateSandboxRequest(
  args: SandboxRunArgs | undefined,
  options: WireCreateSandboxContext,
): Record<string, unknown> {
  const input = args ?? {};
  const backend = normalizeBackendKind(
    options.overrideBackend ?? input.backend ?? options.defaultBackend,
  );

  const effectiveBase =
    backend === BackendKind.CONTAINER
      ? (input.baseLayer ?? input.containerImage ?? input.vmImage ?? options.defaultBaseLayer)
      : (input.vmImage ?? input.baseLayer ?? input.containerImage ?? options.defaultBaseLayer);

  const memoryLimitMb =
    input.memoryLimitMb !== undefined
      ? validateNonNegativeInt(input.memoryLimitMb, "memoryLimitMb")
      : DEFAULT_MEMORY_LIMIT_MB;
  const { cpuCoresLimit, cpuMillicores } = resolveCpuLimits(
    input.cpuCoresLimit,
    input.cpuMillicores,
  );
  const qosClass = normalizeQoSClass(input.qosClass ?? QoSClass.BE);
  const rawGpuMode = options.gpuMode ?? input.gpuMode ?? input.gpu_mode ?? GpuMode.NONE;
  const gpuMode = normalizeGpuMode(rawGpuMode);
  const rawGpuCount = options.gpuCount ?? input.gpuCount ?? input.gpu_count;
  const rawCutoff = options.knowledgeCutoff ?? input.knowledgeCutoff ?? input.knowledge_cutoff;
  const rawBlocked = options.blockedRepos ?? input.blockedRepos ?? input.blocked_repos;

  const ttlRunningStop =
    input.ttlRunningStop !== undefined
      ? validateNonNegativeInt(input.ttlRunningStop, "ttlRunningStop")
      : DEFAULT_TTL_RUNNING_STOP_SECS;
  const ttlMaxLifetime =
    input.ttlMaxLifetime !== undefined
      ? validateNonNegativeInt(input.ttlMaxLifetime, "ttlMaxLifetime")
      : DEFAULT_TTL_MAX_LIFETIME_SECS;

  const payload: Record<string, unknown> = {
    backend,
    base_layer: effectiveBase,
    workspace_layers: [...(input.workspaceLayers ?? [])],
    toolkit_layers: [...(input.toolkitLayers ?? [])],
    memory_limit_mb: memoryLimitMb,
    cpu_cores_limit: cpuCoresLimit,
    cpu_millicores: cpuMillicores,
    qos_class: qosClass,
    gpu_mode: gpuMode,
    ttl_running_stop: ttlRunningStop,
    ttl_max_lifetime: ttlMaxLifetime,
    network_rules: asBoolRecord(input.networkRules),
    custom_network_allowlist: [...(input.customNetworkAllowlist ?? [])],
    init_user: input.initUser ?? DEFAULT_INIT_USER,
    hardware_tags: [...(input.hardwareTags ?? [])],
    env: asStringRecord(input.env),
    enable_docker_disk: Boolean(input.enableDockerDisk ?? false),
    apply_oci_config: Boolean(input.applyOciConfig ?? true),
  };

  if (rawGpuCount !== undefined) {
    payload["gpu_count"] = validateGpuCount(rawGpuCount);
  }
  if (rawCutoff !== undefined) {
    payload["knowledge_cutoff"] = validateKnowledgeCutoff(rawCutoff);
  }
  if (rawBlocked !== undefined) {
    const blocked = normalizeBlockedRepos(rawBlocked);
    if (blocked.length > 0) {
      payload["blocked_repos"] = blocked;
    }
  }

  if (input.containerImage !== undefined) {
    payload["container_image"] = input.containerImage;
  } else if (backend === BackendKind.CONTAINER) {
    payload["container_image"] = effectiveBase;
  }

  if (input.idleAutoPauseMs !== undefined) {
    payload["idle_auto_pause_ms"] = validateNonNegativeInt(
      input.idleAutoPauseMs,
      "idleAutoPauseMs",
    );
  }
  if (input.scratchQuotaMb !== undefined) {
    payload["scratch_quota_mb"] = validateNonNegativeInt(
      input.scratchQuotaMb,
      "scratchQuotaMb",
    );
  }
  if (input.dnsServers !== undefined && input.dnsServers.length > 0) {
    payload["dns_servers"] = input.dnsServers.map((s) => String(s));
  }

  const rawInitDirs =
    options.initDirs !== undefined
      ? options.initDirs
      : (input.initDirs ?? input.init_dirs);
  const effectiveInitDirs = normalizeInitDirs(rawInitDirs);
  if (effectiveInitDirs.length > 0) {
    payload["init_dirs"] = effectiveInitDirs;
  }

  const fromSnap = input.fromSnapshotId ?? input.from_snapshot_id;
  if (fromSnap !== undefined) {
    payload["from_snapshot_id"] = fromSnap;
  }
  const restoreMode = input.snapshotRestoreMode ?? input.snapshot_restore_mode;
  if (restoreMode !== undefined) {
    payload["snapshot_restore_mode"] = normalizeSnapshotRestoreMode(restoreMode);
  }

  if (input.projectId !== undefined) {
    payload["project_id"] = input.projectId;
  }
  if (input.taskId !== undefined) {
    payload["task_id"] = input.taskId;
  }

  const effectiveTimeoutMs = input.createTimeoutMs ?? options.timeoutMs;
  if (effectiveTimeoutMs !== undefined) {
    payload["create_timeout_ms"] = validateTimeoutMs(effectiveTimeoutMs, "createTimeoutMs");
  }

  return payload;
}

export function toWireFnCallRequest(
  args: FnCallArgs,
  overrideTimeoutMs?: number,
): Record<string, unknown> {
  const textFiles: Record<string, string> = {};
  const b64Files: Record<string, string> = { ...(args.filesB64 ?? {}) };

  if (args.files) {
    for (const [relPath, content] of Object.entries(args.files)) {
      if (content instanceof Uint8Array) {
        b64Files[relPath] = encodeBase64(content);
      } else {
        textFiles[relPath] = String(content);
      }
    }
  }

  const resolvedTimeoutMs = validateTimeoutMs(
    args.timeoutMs ?? overrideTimeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
    "timeoutMs",
  );
  const maxOutputBytes =
    args.maxOutputBytes !== undefined
      ? validateNonNegativeInt(args.maxOutputBytes, "maxOutputBytes")
      : DEFAULT_MAX_STDOUT_BYTES;

  const payload: Record<string, unknown> = {
    language: args.language ?? "python",
    code: args.code,
    files: textFiles,
    files_b64: b64Files,
    use_warm_python: Boolean(args.useWarmPython ?? false),
    gpu_mode: normalizeGpuMode(args.gpuMode ?? args.gpu_mode ?? GpuMode.NONE),
    timeout_ms: resolvedTimeoutMs,
    max_output_bytes: maxOutputBytes,
    env: asStringRecord(args.env),
    return_workspace_files: Boolean(args.returnWorkspaceFiles ?? false),
  };

  if (args.compileCmd !== undefined) {
    payload["compile_cmd"] = args.compileCmd;
  }
  if (args.runCmd !== undefined) {
    payload["run_cmd"] = args.runCmd;
  }
  if (args.stdin !== undefined) {
    payload["stdin"] =
      args.stdin instanceof Uint8Array
        ? Buffer.from(
            args.stdin.buffer,
            args.stdin.byteOffset,
            args.stdin.byteLength,
          ).toString("utf8")
        : args.stdin;
  }
  if (args.projectId !== undefined) {
    payload["project_id"] = args.projectId;
  }
  if (args.taskId !== undefined) {
    payload["task_id"] = args.taskId;
  }

  return payload;
}

export function toWireCloneSnapshotRequest(
  options: CloneSnapshotOptions = {},
): Record<string, unknown> {
  const restoreMode = options.restoreMode ?? options.restore_mode ?? SnapshotRestoreMode.AUTO;
  const payload: Record<string, unknown> = {
    restore_mode: normalizeSnapshotRestoreMode(restoreMode),
    network_rules: asBoolRecord(options.networkRules),
    custom_network_allowlist: [...(options.customNetworkAllowlist ?? [])],
  };
  if (options.projectId !== undefined) {
    payload["project_id"] = options.projectId;
  }
  if (options.taskId !== undefined) {
    payload["task_id"] = options.taskId;
  }
  if (options.ttlRunningStop !== undefined) {
    payload["ttl_running_stop"] = validateNonNegativeInt(
      options.ttlRunningStop,
      "ttlRunningStop",
    );
  }
  if (options.ttlMaxLifetime !== undefined) {
    payload["ttl_max_lifetime"] = validateNonNegativeInt(
      options.ttlMaxLifetime,
      "ttlMaxLifetime",
    );
  }
  if (options.qosClass !== undefined) {
    payload["qos_class"] = normalizeQoSClass(options.qosClass);
  }
  if (options.idleAutoPauseMs !== undefined) {
    payload["idle_auto_pause_ms"] = validateNonNegativeInt(
      options.idleAutoPauseMs,
      "idleAutoPauseMs",
    );
  }
  const rawCutoff = options.knowledgeCutoff ?? options.knowledge_cutoff;
  if (rawCutoff !== undefined) {
    payload["knowledge_cutoff"] = validateKnowledgeCutoff(rawCutoff);
  }
  const rawBlocked = options.blockedRepos ?? options.blocked_repos;
  if (rawBlocked !== undefined) {
    const blocked = normalizeBlockedRepos(rawBlocked);
    if (blocked.length > 0) {
      payload["blocked_repos"] = blocked;
    }
  }
  return payload;
}

export function resolveForkOptions(
  countOrOptions?: number | ForkSandboxOptions,
  extraOptions?: ForkSandboxOptions,
): { count: number; options: ForkSandboxOptions } {
  if (countOrOptions === undefined) {
    const opts = extraOptions ?? {};
    return { count: opts.count ?? 1, options: opts };
  }
  if (typeof countOrOptions === "number") {
    const opts = extraOptions ?? {};
    if (opts.count !== undefined && opts.count !== countOrOptions) {
      throw new InvalidArgumentError(
        `conflicting fork count: positional ${countOrOptions} vs options.count ${opts.count}`,
      );
    }
    return { count: countOrOptions, options: opts };
  }
  if (typeof countOrOptions === "object" && countOrOptions !== null && !Array.isArray(countOrOptions)) {
    const merged: ForkSandboxOptions = { ...countOrOptions, ...(extraOptions ?? {}) };
    return { count: merged.count ?? 1, options: merged };
  }
  throw new InvalidArgumentError(
    `countOrOptions must be an integer in 1..=128 or ForkSandboxOptions, got ${String(countOrOptions)}`,
  );
}

export function toWireForkSandboxRequest(
  countOrOptions?: number | ForkSandboxOptions,
  extraOptions?: ForkSandboxOptions,
): { payload: Record<string, unknown>; options: ForkSandboxOptions } {
  const { count: rawCount, options } = resolveForkOptions(countOrOptions, extraOptions);
  const count = validateBoundedInt(rawCount, 1, 128, "count");
  const rawMode = options.restoreMode ?? options.restore_mode ?? SnapshotRestoreMode.AUTO;
  const restoreMode = normalizeSnapshotRestoreMode(rawMode);

  const payload: Record<string, unknown> = {
    count,
    restore_mode: restoreMode,
  };

  const ttlSecs = options.ttlSecs ?? options.ttl_secs;
  if (ttlSecs !== undefined) {
    payload["ttl_secs"] = validateNonNegativeInt(ttlSecs, "ttlSecs");
  }
  const autoPauseIdleSecs = options.autoPauseIdleSecs ?? options.auto_pause_idle_secs;
  if (autoPauseIdleSecs !== undefined) {
    payload["auto_pause_idle_secs"] = validateNonNegativeInt(
      autoPauseIdleSecs,
      "autoPauseIdleSecs",
    );
  }
  if (options.labels !== undefined) {
    if (typeof options.labels !== "object" || options.labels === null || Array.isArray(options.labels)) {
      throw new InvalidArgumentError("labels must be a Record<string, string>");
    }
    payload["labels"] = asStringRecord(options.labels);
  }

  return { payload, options };
}

export function toWireTransferTicketRequest(
  options: CreateTransferTicketOptions = {},
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const ttlSecs = options.ttlSecs ?? options.ttl_secs;
  if (ttlSecs !== undefined) {
    payload["ttl_secs"] = validatePositiveInt(ttlSecs, "ttlSecs");
  }
  if (options.scope !== undefined) {
    payload["scope"] = normalizeTransferTicketScope(options.scope);
  }
  return payload;
}
