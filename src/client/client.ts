import { ROUTES } from "../constants.js";
import { BackendKind } from "../models.js";
import type * as M from "../models.js";
import type { ForkSandboxGroup, PtySession, Sandbox, SandboxGroup } from "../sandbox.js";
import type { TarSource } from "../tar.js";
import {
  HttpTransportCore,
  type LayerStreamSource,
  type StrataBoxClientOptions,
} from "./http.js";
import * as IamFleet from "./iam_fleet.js";
import * as Layers from "./layers.js";
import * as SbxRpc from "./sandboxes.js";

/** Async client for StrataBox control-plane and data-plane APIs. */
export class StrataBoxClient implements AsyncDisposable {
  readonly endpoint: string;
  readonly token: string;
  readonly previewDomain: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryBaseDelayMs: number;
  readonly retryMaxDelayMs: number;
  readonly retryStatuses: readonly number[];

  private readonly _core: HttpTransportCore;
  private _closed = false;

  constructor(options: StrataBoxClientOptions = {}) {
    const core = new HttpTransportCore(options);
    this._core = core;
    this.endpoint = core.endpoint;
    this.token = core.token;
    this.previewDomain = core.previewDomain;
    this.timeoutMs = core.timeoutMs;
    this.maxRetries = core.maxRetries;
    this.retryBaseDelayMs = core.retryBaseDelayMs;
    this.retryMaxDelayMs = core.retryMaxDelayMs;
    this.retryStatuses = core.retryStatuses;
  }

  get isClosed(): boolean {
    return this._closed;
  }

  get lastRetryCount(): number {
    return this._core.lastRetryCount;
  }

  async close(): Promise<void> {
    this._closed = true;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  async healthz(options?: M.RequestOptions): Promise<M.HealthzResult> {
    const data = await this._core.requestJson("GET", ROUTES.HEALTHZ, {
      timeoutMs: options?.timeoutMs,
      signal: options?.signal,
      maxRetries: options?.maxRetries,
    });
    if (typeof data === "object" && data !== null && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      return {
        status: typeof record["status"] === "string" ? record["status"] : "ok",
        ...record,
      };
    }
    return { status: "ok" };
  }

  async runSandbox(
    args?: M.SandboxRunArgs,
    options?: M.RunSandboxOptions & { backend?: M.BackendKindInput },
  ): Promise<Sandbox> {
    return SbxRpc.runSandboxByBackendRpc(
      this._core,
      args,
      options,
      BackendKind.CONTAINER,
      options?.backend,
      "base:default",
    );
  }

  async createSandbox(
    args?: M.SandboxRunArgs,
    options?: M.RunSandboxOptions & { backend?: M.BackendKindInput },
  ): Promise<Sandbox> {
    return this.runSandbox(args, options);
  }

  async runContainer(args?: M.ContainerRunArgs, options?: M.RunSandboxOptions): Promise<Sandbox> {
    return SbxRpc.runSandboxByBackendRpc(
      this._core,
      args,
      options,
      BackendKind.CONTAINER,
      BackendKind.CONTAINER,
      "base:default",
    );
  }

  async runMicroVm(args?: M.MicroVmRunArgs, options?: M.RunSandboxOptions): Promise<Sandbox> {
    return SbxRpc.runSandboxByBackendRpc(
      this._core,
      args,
      options,
      BackendKind.MICROVM,
      BackendKind.MICROVM,
      "base:microvm",
    );
  }

  async runVm(args?: M.VmRunArgs, options?: M.RunSandboxOptions): Promise<Sandbox> {
    return SbxRpc.runSandboxByBackendRpc(
      this._core,
      args,
      options,
      BackendKind.FULLVM,
      BackendKind.FULLVM,
      "base:fullvm",
    );
  }

  async runFnCall(args: M.FnCallArgs, options?: M.RequestOptions): Promise<M.FnCallResult> {
    return SbxRpc.runFnCallRpc(this._core, args, options);
  }

  async getSandbox(sandboxId: string, options?: M.RequestOptions): Promise<Sandbox> {
    return SbxRpc.getSandboxRpc(this._core, sandboxId, options);
  }

  async stopSandbox(
    sandboxId: string,
    options?: M.RequestOptions,
  ): Promise<M.StopSandboxResult> {
    return SbxRpc.stopSandboxRpc(this._core, sandboxId, options);
  }

  async forkSandboxRaw(
    sandboxId: string,
    countOrOptions?: number | M.ForkSandboxOptions,
    extraOptions?: M.ForkSandboxOptions,
  ): Promise<M.ForkSandboxResult> {
    return SbxRpc.forkClientSandboxRawRpc(this._core, sandboxId, countOrOptions, extraOptions);
  }

  async forkSandbox(
    sandboxId: string,
    countOrOptions?: number | M.ForkSandboxOptions,
    extraOptions?: M.ForkSandboxOptions,
  ): Promise<ForkSandboxGroup> {
    return SbxRpc.forkClientSandboxRpc(this._core, sandboxId, countOrOptions, extraOptions);
  }

  async connectPty(
    sandboxId: string,
    cmdOrOptions?: string | M.PtyConnectOptions,
    extraOptions?: M.PtyConnectOptions,
  ): Promise<PtySession> {
    return SbxRpc.connectClientPtyRpc(this._core, sandboxId, cmdOrOptions, extraOptions);
  }

  previewUrl(
    sandboxId: string,
    port: number,
    domainOrOptions?: string | M.PreviewUrlOptions,
    extraOptions?: M.PreviewUrlOptions,
  ): string {
    return SbxRpc.buildClientPreviewUrl(
      this._core,
      sandboxId,
      port,
      domainOrOptions,
      extraOptions,
    );
  }

  async runSandboxGroup(
    args?: M.SandboxRunArgs | readonly M.SandboxRunArgs[],
    countOrOptions?: number | M.SandboxGroupOptions,
    options?: M.SandboxGroupOptions,
  ): Promise<SandboxGroup> {
    const overrideBackend =
      typeof countOrOptions === "object"
        ? (options?.backend ?? countOrOptions?.backend)
        : options?.backend;
    return SbxRpc.runGroupByBackendRpc(
      this._core,
      args,
      countOrOptions,
      options,
      BackendKind.CONTAINER,
      overrideBackend,
      "base:default",
    );
  }

  async runContainerGroup(
    args?: M.ContainerRunArgs | readonly M.ContainerRunArgs[],
    countOrOptions?: number | M.SandboxGroupOptions,
    options?: M.SandboxGroupOptions,
  ): Promise<SandboxGroup> {
    return SbxRpc.runGroupByBackendRpc(
      this._core,
      args,
      countOrOptions,
      options,
      BackendKind.CONTAINER,
      BackendKind.CONTAINER,
      "base:default",
    );
  }

  async runMicroVmGroup(
    args?: M.MicroVmRunArgs | readonly M.MicroVmRunArgs[],
    countOrOptions?: number | M.SandboxGroupOptions,
    options?: M.SandboxGroupOptions,
  ): Promise<SandboxGroup> {
    return SbxRpc.runGroupByBackendRpc(
      this._core,
      args,
      countOrOptions,
      options,
      BackendKind.MICROVM,
      BackendKind.MICROVM,
      "base:microvm",
    );
  }

  async runVmGroup(
    args?: M.VmRunArgs | readonly M.VmRunArgs[],
    countOrOptions?: number | M.SandboxGroupOptions,
    options?: M.SandboxGroupOptions,
  ): Promise<SandboxGroup> {
    return SbxRpc.runGroupByBackendRpc(
      this._core,
      args,
      countOrOptions,
      options,
      BackendKind.FULLVM,
      BackendKind.FULLVM,
      "base:fullvm",
    );
  }

  async listSandboxes(
    filter: M.ListSandboxesFilter = {},
    options?: M.RequestOptions,
  ): Promise<M.SandboxInfo[]> {
    return IamFleet.listSandboxesRpc(this._core, filter, options);
  }

  async stopProjectSandboxes(
    projectId: string,
    options?: M.RequestOptions,
  ): Promise<M.BatchStopResult> {
    return IamFleet.stopProjectSandboxesRpc(this._core, projectId, options);
  }

  async createSnapshot(
    sandboxId: string,
    options: M.CreateSnapshotOptions = {},
  ): Promise<M.CreateSnapshotResult> {
    return IamFleet.createSnapshotRpc(this._core, sandboxId, options);
  }

  async listSnapshots(options?: M.RequestOptions): Promise<M.SnapshotInfo[]> {
    return IamFleet.listSnapshotsRpc(this._core, options);
  }

  async getSnapshot(snapshotId: string, options?: M.RequestOptions): Promise<M.SnapshotInfo> {
    return IamFleet.getSnapshotRpc(this._core, snapshotId, options);
  }

  async deleteSnapshot(
    snapshotId: string,
    options?: M.RequestOptions,
  ): Promise<M.DeleteSnapshotResult> {
    return IamFleet.deleteSnapshotRpc(this._core, snapshotId, options);
  }

  async cloneSnapshot(
    snapshotId: string,
    args: M.CloneSnapshotOptions = {},
    options?: M.RequestOptions,
  ): Promise<Sandbox> {
    return IamFleet.cloneSnapshotRpc(this._core, snapshotId, args, options);
  }

  async listLayers(
    filter: M.ListLayersFilter = {},
    options?: M.RequestOptions,
  ): Promise<M.LayerInfo[]> {
    return Layers.listLayersRpc(this._core, filter, options);
  }

  async getLayer(layerId: string, options?: M.RequestOptions): Promise<M.LayerInfo> {
    return Layers.getLayerRpc(this._core, layerId, options);
  }

  async layerExists(layerId: string, options?: M.RequestOptions): Promise<boolean> {
    return Layers.layerExistsRpc(this._core, layerId, options);
  }

  async deleteLayer(layerId: string, options?: M.RequestOptions): Promise<M.DeleteLayerResult> {
    return Layers.deleteLayerRpc(this._core, layerId, options);
  }

  async uploadLayer(
    layerId: string,
    source: TarSource,
    options: M.UploadLayerOptions = {},
  ): Promise<M.LayerInfo> {
    return Layers.uploadLayerRpc(this._core, layerId, source, options);
  }

  async importOciLayer(
    layerId: string,
    source: string | URL,
    options: M.ImportOciLayerOptions = {},
  ): Promise<M.LayerInfo> {
    return Layers.importOciLayerRpc(this._core, layerId, source, options);
  }

  async uploadLayerStream(
    layerId: string,
    source: LayerStreamSource,
    options: M.UploadLayerStreamOptions = {},
  ): Promise<M.LayerInfo> {
    return Layers.uploadLayerStreamRpc(this._core, layerId, source, options);
  }

  async createProject(
    request: M.CreateProjectRequest,
    options?: M.RequestOptions,
  ): Promise<M.CreateProjectResult> {
    return IamFleet.createProjectRpc(this._core, request, options);
  }

  async getProject(projectId: string, options?: M.RequestOptions): Promise<M.Project> {
    return IamFleet.getProjectRpc(this._core, projectId, options);
  }

  async updateProjectQuotas(
    projectId: string,
    quotas: M.ProjectQuotas,
    options?: M.RequestOptions,
  ): Promise<M.Project> {
    return IamFleet.updateProjectQuotasRpc(this._core, projectId, quotas, options);
  }

  async issueToken(
    request: M.IssueTokenRequest,
    options?: M.RequestOptions,
  ): Promise<M.IssueTokenResult> {
    return IamFleet.issueTokenRpc(this._core, request, options);
  }

  async getFleet(options?: M.RequestOptions): Promise<M.FleetSnapshot> {
    return IamFleet.getFleetRpc(this._core, options);
  }

  async getFleetSnapshot(options?: M.RequestOptions): Promise<M.FleetSnapshot> {
    return IamFleet.getFleetRpc(this._core, options);
  }

  async registerEdge(
    request: M.RegisterEdgeRequest,
    options?: M.RequestOptions,
  ): Promise<M.RegisterEdgeResult> {
    return IamFleet.registerEdgeRpc(this._core, request, options);
  }

  async selectPlacement(
    request: M.SelectPlacementRequest = {},
    options?: M.RequestOptions,
  ): Promise<M.PlacementSelectResult> {
    return IamFleet.selectPlacementRpc(this._core, request, options);
  }
}
