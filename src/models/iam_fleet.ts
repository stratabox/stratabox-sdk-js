import { DEFAULT_CPU_CORES_LIMIT } from "../constants.js";
import {
  BackendKind,
  normalizeBackendKind,
  normalizePermission,
  type BackendKindInput,
  type Permission,
  type PermissionInput,
} from "./enums.js";
import { asRecord, asStringArray, validateNonNegativeInt } from "./helpers.js";

export interface ProjectQuotas {
  maxCpuCores: number;
  maxMemoryMb: number;
  maxSandboxesTotal: number;
  maxSandboxesPerBackend?: Readonly<Partial<Record<BackendKindInput, number>>>;
}

/** Return an effectively unlimited quota envelope. */
export function unlimitedProjectQuotas(): ProjectQuotas {
  const u32Half = 0x7fffffff;
  return {
    maxCpuCores: u32Half,
    maxMemoryMb: Number.MAX_SAFE_INTEGER,
    maxSandboxesTotal: u32Half,
    maxSandboxesPerBackend: {
      [BackendKind.FNCALL]: u32Half,
      [BackendKind.CONTAINER]: u32Half,
      [BackendKind.MICROVM]: u32Half,
      [BackendKind.FULLVM]: u32Half,
    },
  };
}

export interface CreateProjectRequest {
  projectId?: string;
  name: string;
  parentProjectId?: string;
  quotas: ProjectQuotas;
  permissions?: readonly PermissionInput[];
  issueInitialToken?: boolean;
}

export interface IssueTokenRequest {
  projectId: string;
  principal?: string;
  permissions?: readonly PermissionInput[];
  ttlSecs?: number;
}

export interface RegisterEdgeRequest {
  edgeId: string;
  endpoint: string;
  isCloud?: boolean;
}

export function toWireProjectQuotas(quotas: ProjectQuotas): Record<string, unknown> {
  const perBackend: Record<string, number> = {};
  if (quotas.maxSandboxesPerBackend) {
    for (const [k, v] of Object.entries(quotas.maxSandboxesPerBackend)) {
      if (v === undefined) {
        continue;
      }
      perBackend[normalizeBackendKind(k)] = validateNonNegativeInt(
        v,
        `maxSandboxesPerBackend.${k}`,
      );
    }
  }
  return {
    max_cpu_cores: validateNonNegativeInt(quotas.maxCpuCores, "maxCpuCores"),
    max_memory_mb: validateNonNegativeInt(quotas.maxMemoryMb, "maxMemoryMb"),
    max_sandboxes_total: validateNonNegativeInt(
      quotas.maxSandboxesTotal,
      "maxSandboxesTotal",
    ),
    max_sandboxes_per_backend: perBackend,
  };
}

export interface ProjectQuotasResult {
  readonly maxCpuCores: number;
  readonly maxMemoryMb: number;
  readonly maxSandboxesTotal: number;
  readonly maxSandboxesPerBackend: Partial<Record<BackendKind, number>>;
}

export function fromWireProjectQuotas(raw: unknown): ProjectQuotasResult {
  const d = asRecord(raw ?? {}, "ProjectQuotas");
  const perBackend: Partial<Record<BackendKind, number>> = {};
  const rawMap = d["max_sandboxes_per_backend"];
  if (typeof rawMap === "object" && rawMap !== null && !Array.isArray(rawMap)) {
    for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
      perBackend[normalizeBackendKind(k)] = Number(v ?? 0);
    }
  }
  return {
    maxCpuCores: Number(d["max_cpu_cores"] ?? 0),
    maxMemoryMb: Number(d["max_memory_mb"] ?? 0),
    maxSandboxesTotal: Number(d["max_sandboxes_total"] ?? 0),
    maxSandboxesPerBackend: perBackend,
  };
}

export interface ProjectUsage {
  readonly cpuCoresUsed: number;
  readonly memoryMbUsed: number;
  readonly sandboxesTotal: number;
  readonly sandboxesPerBackend: Partial<Record<BackendKind, number>>;
}

export function fromWireProjectUsage(raw: unknown): ProjectUsage {
  const d = asRecord(raw ?? {}, "ProjectUsage");
  const perBackend: Partial<Record<BackendKind, number>> = {};
  const rawMap = d["sandboxes_per_backend"];
  if (typeof rawMap === "object" && rawMap !== null && !Array.isArray(rawMap)) {
    for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
      perBackend[normalizeBackendKind(k)] = Number(v ?? 0);
    }
  }
  return {
    cpuCoresUsed: Number(d["cpu_cores_used"] ?? 0),
    memoryMbUsed: Number(d["memory_mb_used"] ?? 0),
    sandboxesTotal: Number(d["sandboxes_total"] ?? 0),
    sandboxesPerBackend: perBackend,
  };
}

export interface Project {
  readonly projectId: string;
  readonly name: string;
  readonly parentProjectId?: string;
  readonly childrenIds: string[];
  readonly permissions: Permission[];
  readonly quotas: ProjectQuotasResult;
  readonly selfUsage: ProjectUsage;
  readonly createdAtMs: number;
}

export function fromWireProject(raw: unknown): Project {
  const d = asRecord(raw, "Project");
  const permissions = Array.isArray(d["permissions"])
    ? d["permissions"].map((p) => normalizePermission(String(p)))
    : [];
  return {
    projectId: String(d["project_id"] ?? ""),
    name: String(d["name"] ?? ""),
    ...(typeof d["parent_project_id"] === "string"
      ? { parentProjectId: d["parent_project_id"] }
      : {}),
    childrenIds: asStringArray(d["children_ids"]),
    permissions,
    quotas: fromWireProjectQuotas(d["quotas"] ?? {}),
    selfUsage: fromWireProjectUsage(d["self_usage"] ?? {}),
    createdAtMs: Number(d["created_at_ms"] ?? 0),
  };
}

export interface CreateProjectResult {
  readonly project: Project;
  readonly initialToken?: string;
}

export function fromWireCreateProjectResult(raw: unknown): CreateProjectResult {
  const d = asRecord(raw, "CreateProjectResponse");
  return {
    project: fromWireProject(d["project"]),
    ...(typeof d["initial_token"] === "string" ? { initialToken: d["initial_token"] } : {}),
  };
}

export interface AuthContext {
  readonly tokenId: string;
  readonly principal: string;
  readonly projectId: string;
  readonly permissions: Permission[];
  readonly expiresAtMs?: number;
}

export function fromWireAuthContext(raw: unknown): AuthContext {
  const d = asRecord(raw, "AuthContext");
  const permissions = Array.isArray(d["permissions"])
    ? d["permissions"].map((p) => normalizePermission(String(p)))
    : [];
  return {
    tokenId: String(d["token_id"] ?? ""),
    principal: String(d["principal"] ?? ""),
    projectId: String(d["project_id"] ?? ""),
    permissions,
    ...(typeof d["expires_at_ms"] === "number" ? { expiresAtMs: d["expires_at_ms"] } : {}),
  };
}

export interface IssueTokenResult {
  readonly token: string;
  readonly tokenId: string;
  readonly auth: AuthContext;
}

export function fromWireIssueTokenResult(raw: unknown): IssueTokenResult {
  const d = asRecord(raw, "IssueTokenResponse");
  return {
    token: String(d["token"] ?? ""),
    tokenId: String(d["token_id"] ?? ""),
    auth: fromWireAuthContext(d["auth"]),
  };
}

export interface SandboxGroupCount {
  readonly backend: BackendKind;
  readonly edgeId: string;
  readonly projectId: string;
  readonly taskId?: string;
  readonly count: number;
}

export function fromWireSandboxGroupCount(raw: unknown): SandboxGroupCount {
  const d = asRecord(raw, "SandboxGroupCount");
  return {
    backend: normalizeBackendKind(String(d["backend"] ?? BackendKind.CONTAINER)),
    edgeId: String(d["edge_id"] ?? ""),
    projectId: String(d["project_id"] ?? ""),
    ...(typeof d["task_id"] === "string" ? { taskId: d["task_id"] } : {}),
    count: Number(d["count"] ?? 0),
  };
}

export interface HostResourceMetrics {
  readonly hostCpuUtilization: number;
  readonly memAvailableMb: number;
  readonly memTotalMb: number;
  readonly swapFreeMb: number;
  readonly swapTotalMb: number;
  readonly diskAvailableMb: number;
  readonly diskTotalMb: number;
  readonly inodeFreePct: number;
}

export function fromWireHostResourceMetrics(raw: unknown): HostResourceMetrics {
  const d = asRecord(raw, "HostResourceMetrics");
  return {
    hostCpuUtilization: Number(d["host_cpu_utilization"] ?? 0),
    memAvailableMb: Number(d["mem_available_mb"] ?? 0),
    memTotalMb: Number(d["mem_total_mb"] ?? 0),
    swapFreeMb: Number(d["swap_free_mb"] ?? 0),
    swapTotalMb: Number(d["swap_total_mb"] ?? 0),
    diskAvailableMb: Number(d["disk_available_mb"] ?? 0),
    diskTotalMb: Number(d["disk_total_mb"] ?? 0),
    inodeFreePct: Number(d["inode_free_pct"] ?? 0),
  };
}

export interface EdgeHeartbeatSnapshot {
  readonly edgeId: string;
  readonly healthy: boolean;
  readonly endpoint: string;
  readonly isCloud: boolean;
  readonly supportedBackends: BackendKind[];
  readonly hardwareTags: string[];
  readonly cachedLayers: string[];
  readonly cachedSnapshots: string[];
  readonly cpuUtilization: number;
  readonly cpuCoresTotal: number;
  readonly memoryUsedMb: number;
  readonly memoryTotalMb: number;
  readonly activeSandboxes: number;
  readonly maxSandboxes: number;
  readonly countsByGroup: SandboxGroupCount[];
  readonly timestampMs: number;
  readonly pausedSandboxes: number;
  readonly autoPauseCount: number;
  readonly autoResumeCount: number;
  readonly reclaimedBytesTotal: number;
  readonly pausedGibHoursSaved: number;
  readonly fncallWarmPool: number;
  readonly fncallWarmHits: number;
  readonly fncallInvocations: number;
  readonly hostResources?: HostResourceMetrics;
}

export function fromWireEdgeHeartbeatSnapshot(raw: unknown): EdgeHeartbeatSnapshot {
  const d = asRecord(raw, "EdgeHeartbeatSnapshot");
  const supportedBackends = Array.isArray(d["supported_backends"])
    ? d["supported_backends"].map((b) => normalizeBackendKind(String(b)))
    : [];
  const countsByGroup = Array.isArray(d["counts_by_group"])
    ? d["counts_by_group"].map((g) => fromWireSandboxGroupCount(g))
    : [];
  const rawHost = d["host_resources"];
  const hostResources =
    typeof rawHost === "object" && rawHost !== null && !Array.isArray(rawHost)
      ? fromWireHostResourceMetrics(rawHost)
      : undefined;
  return {
    edgeId: String(d["edge_id"] ?? ""),
    healthy: Boolean(d["healthy"] ?? false),
    endpoint: String(d["endpoint"] ?? ""),
    isCloud: Boolean(d["is_cloud"] ?? false),
    supportedBackends,
    hardwareTags: asStringArray(d["hardware_tags"]),
    cachedLayers: asStringArray(d["cached_layers"]),
    cachedSnapshots: asStringArray(d["cached_snapshots"]),
    cpuUtilization: Number(d["cpu_utilization"] ?? 0),
    cpuCoresTotal: Number(d["cpu_cores_total"] ?? DEFAULT_CPU_CORES_LIMIT),
    memoryUsedMb: Number(d["memory_used_mb"] ?? 0),
    memoryTotalMb: Number(d["memory_total_mb"] ?? 0),
    activeSandboxes: Number(d["active_sandboxes"] ?? 0),
    maxSandboxes: Number(d["max_sandboxes"] ?? 0),
    countsByGroup,
    timestampMs: Number(d["timestamp_ms"] ?? 0),
    pausedSandboxes: Number(d["paused_sandboxes"] ?? 0),
    autoPauseCount: Number(d["auto_pause_count"] ?? 0),
    autoResumeCount: Number(d["auto_resume_count"] ?? 0),
    reclaimedBytesTotal: Number(d["reclaimed_bytes_total"] ?? 0),
    pausedGibHoursSaved: Number(d["paused_gib_hours_saved"] ?? 0),
    fncallWarmPool: Number(d["fncall_warm_pool"] ?? 0),
    fncallWarmHits: Number(d["fncall_warm_hits"] ?? 0),
    fncallInvocations: Number(d["fncall_invocations"] ?? 0),
    ...(hostResources !== undefined ? { hostResources } : {}),
  };
}

export interface FleetSnapshot {
  readonly version: number;
  readonly timestampMs: number;
  readonly edges: EdgeHeartbeatSnapshot[];
  readonly onPremUtilization: number;
  readonly totalPausedSandboxes: number;
  readonly totalAutoPauseCount: number;
  readonly totalAutoResumeCount: number;
  readonly totalReclaimedBytes: number;
  readonly totalPausedGibHoursSaved: number;
  readonly totalFncallWarmHits: number;
  readonly totalFncallInvocations: number;
}

export function fromWireFleetSnapshot(raw: unknown): FleetSnapshot {
  const d = asRecord(raw, "FleetSnapshot");
  const edges = Array.isArray(d["edges"])
    ? d["edges"].map((e) => fromWireEdgeHeartbeatSnapshot(e))
    : [];
  return {
    version: Number(d["version"] ?? 0),
    timestampMs: Number(d["timestamp_ms"] ?? 0),
    edges,
    onPremUtilization: Number(d["on_prem_utilization"] ?? 0),
    totalPausedSandboxes: Number(d["total_paused_sandboxes"] ?? 0),
    totalAutoPauseCount: Number(d["total_auto_pause_count"] ?? 0),
    totalAutoResumeCount: Number(d["total_auto_resume_count"] ?? 0),
    totalReclaimedBytes: Number(d["total_reclaimed_bytes"] ?? 0),
    totalPausedGibHoursSaved: Number(d["total_paused_gib_hours_saved"] ?? 0),
    totalFncallWarmHits: Number(d["total_fncall_warm_hits"] ?? 0),
    totalFncallInvocations: Number(d["total_fncall_invocations"] ?? 0),
  };
}

export interface RegisterEdgeResult {
  readonly registered: boolean;
  readonly fleetSize: number;
}

export function fromWireRegisterEdgeResult(raw: unknown): RegisterEdgeResult {
  const d = asRecord(raw, "RegisterEdgeResponse");
  return {
    registered: Boolean(d["registered"] ?? false),
    fleetSize: Number(d["fleet_size"] ?? 0),
  };
}

export interface PlacementSelectResult {
  readonly edgeId: string;
  readonly endpoint: string;
  readonly isCloud: boolean;
  readonly effectiveLoad: number;
}

export function fromWirePlacementSelectResult(raw: unknown): PlacementSelectResult {
  const d = asRecord(raw, "PlacementSelectResponse");
  return {
    edgeId: String(d["edge_id"] ?? ""),
    endpoint: String(d["endpoint"] ?? ""),
    isCloud: Boolean(d["is_cloud"] ?? false),
    effectiveLoad: Number(d["effective_load"] ?? 0),
  };
}
