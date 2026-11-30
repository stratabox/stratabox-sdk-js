import { DEFAULT_CREATE_TIMEOUT_MS, ROUTES } from "../constants.js";
import { InvalidArgumentError } from "../errors.js";
import {
  BackendKind,
  SnapshotKind,
  fromWireBatchStopResult,
  fromWireCreateProjectResult,
  fromWireCreateSnapshotResult,
  fromWireDeleteSnapshotResult,
  fromWireFleetSnapshot,
  fromWireIssueTokenResult,
  fromWirePlacementSelectResult,
  fromWireProject,
  fromWireRegisterEdgeResult,
  fromWireSandboxInfo,
  fromWireSnapshotInfo,
  normalizeBackendKind,
  normalizeGpuMode,
  normalizePermission,
  normalizeSandboxState,
  normalizeSnapshotKind,
  toWireCloneSnapshotRequest,
  toWireProjectQuotas,
  validateCpuCoresLimit,
  validateGpuCount,
  validateNonNegativeInt,
  validateTimeoutMs,
  type BatchStopResult,
  type CloneSnapshotOptions,
  type CreateProjectRequest,
  type CreateProjectResult,
  type CreateSnapshotOptions,
  type CreateSnapshotResult,
  type DeleteSnapshotResult,
  type FleetSnapshot,
  type IssueTokenRequest,
  type IssueTokenResult,
  type ListSandboxesFilter,
  type PlacementSelectResult,
  type Project,
  type ProjectQuotas,
  type RegisterEdgeRequest,
  type RegisterEdgeResult,
  type RequestOptions,
  type SandboxInfo,
  type SelectPlacementRequest,
  type SnapshotInfo,
} from "../models.js";
import { Sandbox } from "../sandbox.js";
import type { HttpTransportCore } from "./http.js";

export async function listSandboxesRpc(
  core: HttpTransportCore,
  filter: ListSandboxesFilter = {},
  options?: RequestOptions,
): Promise<SandboxInfo[]> {
  const query: Record<string, string> = {};
  if (filter.projectId !== undefined) {
    query["project_id"] = filter.projectId;
  }
  if (filter.state !== undefined) {
    query["state"] = normalizeSandboxState(filter.state);
  }
  if (filter.backend !== undefined) {
    query["backend"] = normalizeBackendKind(filter.backend);
  }
  if (filter.taskId !== undefined) {
    query["task_id"] = filter.taskId;
  }
  if (filter.includeStopped) {
    query["include_stopped"] = "true";
  }

  const data = await core.requestJson("GET", ROUTES.SANDBOXES, {
    query,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  const record =
    typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  const list = Array.isArray(record["sandboxes"]) ? record["sandboxes"] : [];
  return list.map((item) => fromWireSandboxInfo(item));
}

export async function stopProjectSandboxesRpc(
  core: HttpTransportCore,
  projectId: string,
  options?: RequestOptions,
): Promise<BatchStopResult> {
  if (!projectId || projectId.trim().length === 0) {
    throw new InvalidArgumentError("projectId must not be empty");
  }
  const data = await core.requestJson("DELETE", ROUTES.SANDBOXES, {
    query: { project_id: projectId },
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireBatchStopResult(data);
}

export async function createSnapshotRpc(
  core: HttpTransportCore,
  sandboxId: string,
  options: CreateSnapshotOptions = {},
): Promise<CreateSnapshotResult> {
  const cleanId = typeof sandboxId === "string" ? sandboxId.trim() : "";
  if (cleanId.length === 0) {
    throw new InvalidArgumentError("sandboxId must not be empty");
  }
  const timeoutMs = validateTimeoutMs(
    options.timeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS,
    "timeoutMs",
  );
  const payload: Record<string, unknown> = {
    snapshot_kind: normalizeSnapshotKind(options.snapshotKind ?? SnapshotKind.FULL),
    keep_running: Boolean(options.keepRunning ?? true),
    labels: { ...(options.labels ?? {}) },
  };
  if (options.snapshotId !== undefined) {
    payload["snapshot_id"] = options.snapshotId;
  }
  const path = ROUTES.SANDBOX_SNAPSHOTS.replace("{id}", encodeURIComponent(cleanId));
  const data = await core.requestJson("POST", path, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  return fromWireCreateSnapshotResult(data);
}

export async function listSnapshotsRpc(
  core: HttpTransportCore,
  options?: RequestOptions,
): Promise<SnapshotInfo[]> {
  const data = await core.requestJson("GET", ROUTES.SNAPSHOTS, {
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  const record =
    typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  const list = Array.isArray(record["snapshots"]) ? record["snapshots"] : [];
  return list.map((item) => fromWireSnapshotInfo(item));
}

export async function getSnapshotRpc(
  core: HttpTransportCore,
  snapshotId: string,
  options?: RequestOptions,
): Promise<SnapshotInfo> {
  if (!snapshotId || snapshotId.trim().length === 0) {
    throw new InvalidArgumentError("snapshotId must not be empty");
  }
  const path = ROUTES.SNAPSHOT_BY_ID.replace("{snapshot_id}", encodeURIComponent(snapshotId));
  const data = await core.requestJson("GET", path, {
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireSnapshotInfo(data);
}

export async function deleteSnapshotRpc(
  core: HttpTransportCore,
  snapshotId: string,
  options?: RequestOptions,
): Promise<DeleteSnapshotResult> {
  if (!snapshotId || snapshotId.trim().length === 0) {
    throw new InvalidArgumentError("snapshotId must not be empty");
  }
  const path = ROUTES.SNAPSHOT_BY_ID.replace("{snapshot_id}", encodeURIComponent(snapshotId));
  const data = await core.requestJson("DELETE", path, {
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireDeleteSnapshotResult(data);
}

export async function cloneSnapshotRpc(
  core: HttpTransportCore,
  snapshotId: string,
  args: CloneSnapshotOptions = {},
  options?: RequestOptions,
): Promise<Sandbox> {
  if (!snapshotId || snapshotId.trim().length === 0) {
    throw new InvalidArgumentError("snapshotId must not be empty");
  }
  const timeoutMs = validateTimeoutMs(
    options?.timeoutMs ?? args.timeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS,
    "timeoutMs",
  );
  const path = ROUTES.SNAPSHOT_CLONE.replace("{snapshot_id}", encodeURIComponent(snapshotId));
  const payload = toWireCloneSnapshotRequest(args);
  const { data, telemetry } = await core.requestJsonWithMeta("POST", path, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    signal: options?.signal ?? args.signal,
    maxRetries: options?.maxRetries ?? args.maxRetries,
  });
  return new Sandbox(core.transport, fromWireSandboxInfo(data, telemetry));
}

export async function createProjectRpc(
  core: HttpTransportCore,
  request: CreateProjectRequest,
  options?: RequestOptions,
): Promise<CreateProjectResult> {
  const payload: Record<string, unknown> = {
    name: request.name,
    quotas: toWireProjectQuotas(request.quotas),
    issue_initial_token: Boolean(request.issueInitialToken ?? false),
  };
  if (request.projectId !== undefined) {
    payload["project_id"] = request.projectId;
  }
  if (request.parentProjectId !== undefined) {
    payload["parent_project_id"] = request.parentProjectId;
  }
  if (request.permissions !== undefined) {
    const unique = Array.from(
      new Set(request.permissions.map((p) => normalizePermission(p))),
    ).sort();
    payload["permissions"] = unique;
  }

  const data = await core.requestJson("POST", ROUTES.IAM_PROJECTS, {
    body: payload,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireCreateProjectResult(data);
}

export async function getProjectRpc(
  core: HttpTransportCore,
  projectId: string,
  options?: RequestOptions,
): Promise<Project> {
  if (!projectId || projectId.trim().length === 0) {
    throw new InvalidArgumentError("projectId must not be empty");
  }
  const path = ROUTES.IAM_PROJECT_BY_ID.replace("{project_id}", encodeURIComponent(projectId));
  const data = await core.requestJson("GET", path, {
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireProject(data);
}

export async function updateProjectQuotasRpc(
  core: HttpTransportCore,
  projectId: string,
  quotas: ProjectQuotas,
  options?: RequestOptions,
): Promise<Project> {
  if (!projectId || projectId.trim().length === 0) {
    throw new InvalidArgumentError("projectId must not be empty");
  }
  const path = ROUTES.IAM_PROJECT_QUOTAS.replace("{project_id}", encodeURIComponent(projectId));
  const data = await core.requestJson("PATCH", path, {
    body: { quotas: toWireProjectQuotas(quotas) },
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireProject(data);
}

export async function issueTokenRpc(
  core: HttpTransportCore,
  request: IssueTokenRequest,
  options?: RequestOptions,
): Promise<IssueTokenResult> {
  const payload: Record<string, unknown> = {
    project_id: request.projectId,
    principal: request.principal ?? "sdk-client",
  };
  if (request.permissions !== undefined) {
    const unique = Array.from(
      new Set(request.permissions.map((p) => normalizePermission(p))),
    ).sort();
    payload["permissions"] = unique;
  }
  if (request.ttlSecs !== undefined) {
    payload["ttl_secs"] = validateNonNegativeInt(request.ttlSecs, "ttlSecs");
  }

  const data = await core.requestJson("POST", ROUTES.IAM_TOKENS, {
    body: payload,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireIssueTokenResult(data);
}

export async function getFleetRpc(
  core: HttpTransportCore,
  options?: RequestOptions,
): Promise<FleetSnapshot> {
  const data = await core.requestJson("GET", ROUTES.WATCHER_FLEET, {
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireFleetSnapshot(data);
}

export async function registerEdgeRpc(
  core: HttpTransportCore,
  request: RegisterEdgeRequest,
  options?: RequestOptions,
): Promise<RegisterEdgeResult> {
  const payload = {
    edge_id: request.edgeId,
    endpoint: request.endpoint,
    is_cloud: Boolean(request.isCloud ?? false),
  };
  const data = await core.requestJson("POST", ROUTES.WATCHER_REGISTER_EDGE, {
    body: payload,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireRegisterEdgeResult(data);
}

export async function selectPlacementRpc(
  core: HttpTransportCore,
  request: SelectPlacementRequest = {},
  options?: RequestOptions,
): Promise<PlacementSelectResult> {
  const cpuCoresLimit =
    request.cpuCoresLimit !== undefined && request.cpuCoresLimit !== 0
      ? validateCpuCoresLimit(request.cpuCoresLimit)
      : 0;
  const memoryLimitMb =
    request.memoryLimitMb !== undefined
      ? validateNonNegativeInt(request.memoryLimitMb, "memoryLimitMb")
      : 0;

  const gpuModeRaw = request.gpuMode ?? request.gpu_mode;
  const gpuCountRaw = request.gpuCount ?? request.gpu_count;
  const reqSnapRaw = request.requiredSnapshotId ?? request.required_snapshot_id;
  const payload: Record<string, unknown> = {
    backend: normalizeBackendKind(request.backend ?? BackendKind.CONTAINER),
    ...(gpuModeRaw !== undefined ? { gpu_mode: normalizeGpuMode(gpuModeRaw) } : {}),
    ...(gpuCountRaw !== undefined ? { gpu_count: validateGpuCount(gpuCountRaw) } : {}),
    hardware_tags: [...(request.hardwareTags ?? [])],
    required_layers: [...(request.requiredLayers ?? [])],
    ...(reqSnapRaw !== undefined && reqSnapRaw.trim().length > 0
      ? { required_snapshot_id: reqSnapRaw.trim() }
      : {}),
    memory_limit_mb: memoryLimitMb,
    cpu_cores_limit: cpuCoresLimit,
    exclude_edges: [...(request.excludeEdges ?? [])],
  };

  const data = await core.requestJson("POST", ROUTES.PLACEMENT_SELECT, {
    body: payload,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWirePlacementSelectResult(data);
}
