import {
  DEFAULT_CREATE_TIMEOUT_MS,
  DEFAULT_EXEC_TIMEOUT_MS,
  ROUTES,
} from "../constants.js";
import { InvalidArgumentError, InvalidSandboxIdError } from "../errors.js";
import { parseSandboxId } from "../id.js";
import {
  BackendKind,
  LayerKind,
  SnapshotKind,
  fromWireCreateSnapshotResult,
  fromWireForkSandboxResult,
  fromWirePackDiffResult,
  fromWirePauseResult,
  fromWireResumeResult,
  fromWireSandboxInfo,
  fromWireStopSandboxResult,
  fromWireUpdateNetworkRulesResult,
  normalizeLayerKind,
  normalizeSnapshotKind,
  toWireForkSandboxRequest,
  tryNormalizeBackendKind,
  validateNonNegativeInt,
  validateTimeoutMs,
  type CreateSnapshotOptions,
  type CreateSnapshotResult,
  type ForkSandboxOptions,
  type ForkSandboxResult,
  type PackDiffOptions,
  type PackDiffResult,
  type PauseResult,
  type RequestOptions,
  type ResumeResult,
  type SandboxInfo,
  type StopSandboxResult,
  type UpdateNetworkRulesInput,
  type UpdateNetworkRulesOptions,
  type UpdateNetworkRulesResult,
} from "../models.js";
import { ForkSandboxGroup } from "./group.js";
import type { Sandbox } from "./handle.js";
import {
  fmtSandboxRoute,
  type InternalTransport,
  type SandboxDataOpContext,
} from "./transport.js";

export function resolveInitialSandboxIdentity(info: SandboxInfo): {
  info: SandboxInfo;
  edgeId: string;
  backend: BackendKind;
} {
  const cloned = { ...info };
  const serverEdgeId = typeof info.edgeId === "string" ? info.edgeId.trim() : "";
  const serverBackend = info.backend ? tryNormalizeBackendKind(info.backend) : undefined;
  if (serverEdgeId.length > 0 && serverBackend !== undefined) {
    return { info: cloned, edgeId: serverEdgeId, backend: serverBackend };
  }

  let parsed: ReturnType<typeof parseSandboxId> | undefined;
  try {
    parsed = parseSandboxId(info.sandboxId);
  } catch (err) {
    if (!(err instanceof InvalidSandboxIdError && serverEdgeId.length > 0)) {
      throw err;
    }
  }
  const edgeId = serverEdgeId || parsed?.edgeId || "";
  const backend = serverBackend ?? parsed?.backend ?? BackendKind.CONTAINER;
  if (!cloned.edgeId && edgeId) {
    cloned.edgeId = edgeId;
  }
  return { info: cloned, edgeId, backend };
}

export async function refreshSandboxInfoRpc(
  ctx: SandboxDataOpContext,
  prevPlacementRetries: number,
  options?: RequestOptions,
): Promise<SandboxInfo> {
  const route = fmtSandboxRoute(ROUTES.SANDBOX_BY_ID, ctx.id);
  const { data, telemetry } = await ctx.requestJsonWithMeta("GET", route, {
    defaultEdgeId: ctx.edgeId,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  const info = fromWireSandboxInfo(data, telemetry);
  const hasWirePlacementRetries =
    telemetry.placementRetries !== undefined ||
    (typeof data === "object" &&
      data !== null &&
      !Array.isArray(data) &&
      (data as Record<string, unknown>)["placement_retries"] !== undefined);
  if (!hasWirePlacementRetries) {
    info.placementRetries = prevPlacementRetries;
  }
  return info;
}

export async function pauseSandboxRpc(
  ctx: SandboxDataOpContext,
  options?: RequestOptions,
): Promise<PauseResult> {
  const route = fmtSandboxRoute(ROUTES.SANDBOX_PAUSE, ctx.id);
  const resp = await ctx.transport.requestJson("POST", route, {
    body: {},
    timeoutMs: options?.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWirePauseResult(resp);
}

export async function resumeSandboxRpc(
  ctx: SandboxDataOpContext,
  options?: RequestOptions,
): Promise<ResumeResult> {
  const route = fmtSandboxRoute(ROUTES.SANDBOX_RESUME, ctx.id);
  const resp = await ctx.transport.requestJson("POST", route, {
    body: {},
    timeoutMs: options?.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireResumeResult(resp);
}

export async function stopSandboxHandleRpc(
  ctx: SandboxDataOpContext,
  options?: RequestOptions,
): Promise<StopSandboxResult> {
  const route = fmtSandboxRoute(ROUTES.SANDBOX_BY_ID, ctx.id);
  const resp = await ctx.transport.requestJson("DELETE", route, {
    timeoutMs: options?.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireStopSandboxResult(resp);
}

export async function packSandboxDiff(
  ctx: SandboxDataOpContext,
  options: PackDiffOptions = {},
): Promise<PackDiffResult> {
  const payload: Record<string, unknown> = {
    layer_kind: normalizeLayerKind(options.layerKind ?? LayerKind.WORKSPACE),
    scrub_paths: [...(options.scrubPaths ?? [])],
  };
  if (options.layerId !== undefined) {
    payload["layer_id"] = options.layerId;
  }
  if (options.scrubBuilderUid !== undefined) {
    payload["scrub_builder_uid"] = validateNonNegativeInt(
      options.scrubBuilderUid,
      "scrubBuilderUid",
    );
  }

  const route = fmtSandboxRoute(ROUTES.SANDBOX_PACK_DIFF, ctx.id);
  const resp = await ctx.transport.requestJson("POST", route, {
    body: payload,
    timeoutMs: options.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  return fromWirePackDiffResult(resp);
}

export async function createSandboxSnapshot(
  ctx: SandboxDataOpContext,
  options: CreateSnapshotOptions = {},
): Promise<CreateSnapshotResult> {
  const payload: Record<string, unknown> = {
    snapshot_kind: normalizeSnapshotKind(options.snapshotKind ?? SnapshotKind.FULL),
    keep_running: Boolean(options.keepRunning ?? true),
    labels: { ...(options.labels ?? {}) },
  };
  if (options.snapshotId !== undefined) {
    payload["snapshot_id"] = options.snapshotId;
  }

  const timeoutMs =
    options.timeoutMs !== undefined
      ? validateTimeoutMs(options.timeoutMs, "timeoutMs")
      : DEFAULT_EXEC_TIMEOUT_MS;
  const route = fmtSandboxRoute(ROUTES.SANDBOX_SNAPSHOTS, ctx.id);
  const resp = await ctx.transport.requestJson("POST", route, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    defaultEdgeId: ctx.edgeId,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  return fromWireCreateSnapshotResult(resp);
}

export async function updateSandboxNetworkRules(
  ctx: SandboxDataOpContext,
  rulesOrInput: Readonly<Record<string, boolean>> | UpdateNetworkRulesInput,
  options?: UpdateNetworkRulesOptions,
): Promise<UpdateNetworkRulesResult> {
  let networkRules: Readonly<Record<string, boolean>>;
  let opts: UpdateNetworkRulesOptions;

  if (
    options === undefined &&
    typeof rulesOrInput === "object" &&
    rulesOrInput !== null &&
    "networkRules" in rulesOrInput &&
    typeof rulesOrInput.networkRules === "object" &&
    rulesOrInput.networkRules !== null
  ) {
    const typed = rulesOrInput as UpdateNetworkRulesInput;
    networkRules = typed.networkRules;
    opts = typed;
  } else {
    networkRules = rulesOrInput as Readonly<Record<string, boolean>>;
    opts = options ?? {};
  }

  const normalizedRules: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(networkRules)) {
    normalizedRules[k] = Boolean(v);
  }

  const effectiveAllowlist = opts.customNetworkAllowlist ?? opts.customAllowlist ?? [];
  const payload: Record<string, unknown> = {
    network_rules: normalizedRules,
    custom_network_allowlist: [...effectiveAllowlist],
  };

  const route = fmtSandboxRoute(ROUTES.SANDBOX_NETWORK_RULES, ctx.id);
  const resp = await ctx.transport.requestJson("PATCH", route, {
    body: payload,
    timeoutMs: opts.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: opts.signal,
    maxRetries: opts.maxRetries,
  });
  return fromWireUpdateNetworkRulesResult(resp);
}

export async function forkSandboxRawRpc(
  transport: InternalTransport,
  sandboxId: string,
  countOrOptions?: number | ForkSandboxOptions,
  extraOptions?: ForkSandboxOptions,
  hooks?: { defaultEdgeId?: string; onActive?: () => void },
): Promise<ForkSandboxResult> {
  const cleanId = typeof sandboxId === "string" ? sandboxId.trim() : "";
  if (cleanId.length === 0) {
    throw new InvalidArgumentError("sandboxId must not be empty");
  }

  const { payload, options } = toWireForkSandboxRequest(countOrOptions, extraOptions);
  const timeoutMs = validateTimeoutMs(
    options.timeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS,
    "timeoutMs",
  );
  const route = fmtSandboxRoute(ROUTES.SANDBOX_FORK, cleanId);

  let data: unknown;
  let telemetry = { retryCount: 0 };
  if (transport.requestJsonWithMeta) {
    const res = await transport.requestJsonWithMeta("POST", route, {
      body: payload,
      timeoutMs,
      addTimeoutGrace: true,
      defaultEdgeId: hooks?.defaultEdgeId,
      signal: options.signal,
      maxRetries: options.maxRetries,
    });
    data = res.data;
    telemetry = res.telemetry;
  } else {
    data = await transport.requestJson("POST", route, {
      body: payload,
      timeoutMs,
      addTimeoutGrace: true,
      defaultEdgeId: hooks?.defaultEdgeId,
      signal: options.signal,
      maxRetries: options.maxRetries,
    });
  }

  hooks?.onActive?.();
  return fromWireForkSandboxResult(data, telemetry);
}

export async function forkSandboxGroupRpc(
  transport: InternalTransport,
  createHandle: (info: SandboxInfo) => Sandbox,
  sandboxId: string,
  countOrOptions?: number | ForkSandboxOptions,
  extraOptions?: ForkSandboxOptions,
  hooks?: { defaultEdgeId?: string; onActive?: () => void },
): Promise<ForkSandboxGroup> {
  const raw = await forkSandboxRawRpc(
    transport,
    sandboxId,
    countOrOptions,
    extraOptions,
    hooks,
  );
  const handles = raw.sandboxes.map((info) => createHandle(info));
  const cleanParentId = raw.parentId || sandboxId.trim();
  return new ForkSandboxGroup(handles, {
    parentId: cleanParentId,
    snapshotId: raw.snapshotId,
    durationMs: raw.durationMs,
  });
}
