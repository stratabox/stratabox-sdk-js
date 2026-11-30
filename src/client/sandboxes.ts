import {
  DEFAULT_CREATE_TIMEOUT_MS,
  DEFAULT_EXEC_TIMEOUT_MS,
  ROUTES,
} from "../constants.js";
import { InvalidArgumentError } from "../errors.js";
import { extractEdgeId } from "../id.js";
import {
  BackendKind,
  fromWireFnCallResult,
  fromWireSandboxInfo,
  fromWireStopSandboxResult,
  toWireCreateSandboxRequest,
  toWireFnCallRequest,
  validateTimeoutMs,
  type BackendKindInput,
  type FnCallArgs,
  type FnCallResult,
  type ForkSandboxOptions,
  type ForkSandboxResult,
  type PreviewUrlOptions,
  type PtyConnectOptions,
  type RequestOptions,
  type RunSandboxOptions,
  type SandboxGroupOptions,
  type SandboxRunArgs,
  type StopSandboxResult,
} from "../models.js";
import {
  PtySession,
  Sandbox,
  formatPreviewUrl,
  resolvePreviewUrlOptions,
  resolvePtyConnectOptions,
  type ForkSandboxGroup,
  type SandboxGroup,
} from "../sandbox.js";
import { forkSandboxGroupRpc, forkSandboxRawRpc } from "../sandbox/fork_snapshots.js";
import { runGroupBatch } from "./group_runner.js";
import type { HttpTransportCore } from "./http.js";

function extractOverrides(options?: RunSandboxOptions) {
  return {
    initDirs: options?.initDirs ?? options?.init_dirs,
    gpuMode: options?.gpuMode ?? options?.gpu_mode,
    gpuCount: options?.gpuCount ?? options?.gpu_count,
    knowledgeCutoff: options?.knowledgeCutoff ?? options?.knowledge_cutoff,
    blockedRepos: options?.blockedRepos ?? options?.blocked_repos,
  };
}

export async function createSandboxRpc(
  core: HttpTransportCore,
  payload: Record<string, unknown>,
  timeoutMs: number,
  options?: RequestOptions,
): Promise<Sandbox> {
  const { data, telemetry } = await core.requestJsonWithMeta("POST", ROUTES.SANDBOXES, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return new Sandbox(core.transport, fromWireSandboxInfo(data, telemetry));
}

export async function runSandboxByBackendRpc(
  core: HttpTransportCore,
  args: SandboxRunArgs | undefined,
  options: (RunSandboxOptions & { backend?: BackendKindInput }) | undefined,
  defaultBackend: BackendKind,
  overrideBackend: BackendKindInput | undefined,
  defaultBaseLayer: string,
): Promise<Sandbox> {
  const timeoutMs = validateTimeoutMs(
    options?.timeoutMs ?? args?.createTimeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS,
    "timeoutMs",
  );
  const payload = toWireCreateSandboxRequest(args, {
    defaultBackend,
    overrideBackend,
    defaultBaseLayer,
    timeoutMs,
    ...extractOverrides(options),
  });
  return createSandboxRpc(core, payload, timeoutMs, options);
}

export async function runGroupByBackendRpc<TArgs extends SandboxRunArgs>(
  core: HttpTransportCore,
  args: TArgs | readonly TArgs[] | undefined,
  countOrOptions: number | SandboxGroupOptions | undefined,
  options: SandboxGroupOptions | undefined,
  defaultBackend: BackendKind,
  overrideBackend: BackendKindInput | undefined,
  defaultBaseLayer: string,
): Promise<SandboxGroup> {
  return runGroupBatch(
    args,
    countOrOptions,
    options,
    (payload, timeoutMs, reqOpts) => createSandboxRpc(core, payload, timeoutMs, reqOpts),
    (item, timeoutMs, groupOpts) =>
      toWireCreateSandboxRequest(item, {
        defaultBackend,
        overrideBackend: overrideBackend ?? groupOpts.backend,
        defaultBaseLayer,
        timeoutMs,
        ...extractOverrides(groupOpts),
      }),
  );
}

export async function runFnCallRpc(
  core: HttpTransportCore,
  args: FnCallArgs,
  options?: RequestOptions,
): Promise<FnCallResult> {
  const timeoutMs = validateTimeoutMs(
    options?.timeoutMs ?? args.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
    "timeoutMs",
  );
  const payload = toWireFnCallRequest(args, timeoutMs);
  const { data, telemetry } = await core.requestJsonWithMeta("POST", ROUTES.FNCALL_INVOKE, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireFnCallResult(data, telemetry);
}

export async function getSandboxRpc(
  core: HttpTransportCore,
  sandboxId: string,
  options?: RequestOptions,
): Promise<Sandbox> {
  if (!sandboxId || sandboxId.trim().length === 0) {
    throw new InvalidArgumentError("sandboxId must not be empty");
  }
  const path = ROUTES.SANDBOX_BY_ID.replace("{id}", encodeURIComponent(sandboxId));
  const { data, telemetry } = await core.requestJsonWithMeta("GET", path, {
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return new Sandbox(core.transport, fromWireSandboxInfo(data, telemetry));
}

export async function stopSandboxRpc(
  core: HttpTransportCore,
  sandboxId: string,
  options?: RequestOptions,
): Promise<StopSandboxResult> {
  if (!sandboxId || sandboxId.trim().length === 0) {
    throw new InvalidArgumentError("sandboxId must not be empty");
  }
  const path = ROUTES.SANDBOX_BY_ID.replace("{id}", encodeURIComponent(sandboxId));
  const data = await core.requestJson("DELETE", path, {
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireStopSandboxResult(data);
}

function tryExtractEdgeId(sandboxId: string): string | undefined {
  try {
    return extractEdgeId(sandboxId);
  } catch {
    return undefined;
  }
}

export async function forkClientSandboxRawRpc(
  core: HttpTransportCore,
  sandboxId: string,
  countOrOptions?: number | ForkSandboxOptions,
  extraOptions?: ForkSandboxOptions,
): Promise<ForkSandboxResult> {
  return forkSandboxRawRpc(core.transport, sandboxId, countOrOptions, extraOptions, {
    defaultEdgeId: tryExtractEdgeId(sandboxId),
  });
}

export async function forkClientSandboxRpc(
  core: HttpTransportCore,
  sandboxId: string,
  countOrOptions?: number | ForkSandboxOptions,
  extraOptions?: ForkSandboxOptions,
): Promise<ForkSandboxGroup> {
  return forkSandboxGroupRpc(
    core.transport,
    (info) => new Sandbox(core.transport, info),
    sandboxId,
    countOrOptions,
    extraOptions,
    { defaultEdgeId: tryExtractEdgeId(sandboxId) },
  );
}

export async function connectClientPtyRpc(
  core: HttpTransportCore,
  sandboxId: string,
  cmdOrOptions?: string | PtyConnectOptions,
  extraOptions?: PtyConnectOptions,
): Promise<PtySession> {
  const resolved = resolvePtyConnectOptions(cmdOrOptions, extraOptions);
  return PtySession.connect({
    endpoint: core.endpoint,
    token: core.token,
    extraHeaders: core.transport.extraHeaders,
    sandboxId,
    options: resolved,
    defaultEdgeId: tryExtractEdgeId(sandboxId),
  });
}

export function buildClientPreviewUrl(
  core: HttpTransportCore,
  sandboxId: string,
  port: number,
  domainOrOptions?: string | PreviewUrlOptions,
  extraOptions?: PreviewUrlOptions,
): string {
  const opts = resolvePreviewUrlOptions(domainOrOptions, extraOptions);
  return formatPreviewUrl(sandboxId, port, {
    endpoint: core.endpoint,
    configuredDomain: core.previewDomain,
    domain: opts.domain,
    scheme: opts.scheme,
  });
}
