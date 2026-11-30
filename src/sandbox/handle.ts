import { NotFoundError } from "../errors.js";
import { SandboxState, type BackendKind } from "../models.js";
import type * as M from "../models.js";
import type { TarSource } from "../tar.js";
import * as ExecStream from "./exec_stream.js";
import * as FsOps from "./filesystem.js";
import * as SnapFork from "./fork_snapshots.js";
import type { ForkSandboxGroup } from "./group.js";
import { formatPreviewUrl, resolvePreviewUrlOptions } from "./preview.js";
import { PtySession, resolvePtyConnectOptions } from "./pty.js";
import * as RawStreams from "./raw_streams.js";
import type {
  InternalJsonResponse,
  InternalRequestOptions,
  InternalTransport,
  SandboxDataOpContext,
} from "./transport.js";

/** Stateful handle to a live StrataBox Container, MicroVM, or FullVM sandbox. */
export class Sandbox implements AsyncDisposable {
  private readonly _transport: InternalTransport;
  private readonly _ctx: SandboxDataOpContext;
  private readonly _ticketCache: RawStreams.TicketCacheBox = {};
  private _info: M.SandboxInfo;
  private _edgeId: string;
  private _backend: BackendKind;
  private _stopped: boolean;

  constructor(transport: InternalTransport, info: M.SandboxInfo) {
    this._transport = transport;
    const resolved = SnapFork.resolveInitialSandboxIdentity(info);
    this._info = resolved.info;
    this._edgeId = resolved.edgeId;
    this._backend = resolved.backend;
    this._stopped = info.state === SandboxState.STOPPED;

    const self = this;
    this._ctx = {
      get id(): string {
        return self.id;
      },
      get edgeId(): string {
        return self._edgeId;
      },
      transport: self._transport,
      requestJsonWithMeta: (method, route, opts) =>
        self._requestJsonWithMeta(method, route, opts),
      noteActiveDataOp: () => self._noteActiveDataOp(),
      noteDataOpTelemetry: (telemetry) => self._noteDataOpTelemetry(telemetry),
    };
  }

  get id(): string {
    return this._info.sandboxId;
  }
  get sandboxId(): string {
    return this._info.sandboxId;
  }
  get edgeId(): string {
    return this._edgeId;
  }
  get backend(): BackendKind {
    return this._backend;
  }
  get state(): SandboxState {
    return this._info.state;
  }
  get info(): M.SandboxInfo {
    return this._info;
  }
  get isStopped(): boolean {
    return this._stopped || this._info.state === SandboxState.STOPPED;
  }
  get cachedTransferTicket(): M.TransferTicketResult | undefined {
    return this._ticketCache.current;
  }
  set cachedTransferTicket(ticket: M.TransferTicketResult | undefined) {
    this._ticketCache.current = ticket;
  }

  private _noteActiveDataOp(): void {
    if (this._info.state === SandboxState.PAUSED) {
      this._info = { ...this._info, state: SandboxState.RUNNING };
    }
  }

  private _noteDataOpTelemetry(telemetry?: M.RequestTelemetry): void {
    if (telemetry?.autoResumed === false) return;
    this._noteActiveDataOp();
  }

  private async _requestJsonWithMeta(
    method: string,
    path: string,
    options?: InternalRequestOptions,
  ): Promise<InternalJsonResponse> {
    if (this._transport.requestJsonWithMeta) {
      return this._transport.requestJsonWithMeta(method, path, options);
    }
    const data = await this._transport.requestJson(method, path, options);
    return { data, telemetry: { retryCount: 0 } };
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (!this._stopped && this._info.state !== SandboxState.STOPPED) {
      try {
        await this.stop();
      } catch (err) {
        if (err instanceof NotFoundError) {
          this._stopped = true;
          this._info = { ...this._info, state: SandboxState.STOPPED };
          return;
        }
        throw err;
      }
    }
  }

  async refresh(options?: M.RequestOptions): Promise<M.SandboxInfo> {
    const info = await SnapFork.refreshSandboxInfoRpc(
      this._ctx,
      this._info.placementRetries ?? 0,
      options,
    );
    this._info = info;
    if (info.edgeId) this._edgeId = info.edgeId;
    this._backend = info.backend;
    if (info.state === SandboxState.STOPPED) this._stopped = true;
    return info;
  }

  async runShell(cmd: string, options: M.ExecOptions = {}): Promise<M.ExecResult> {
    return ExecStream.runSandboxShell(this._ctx, cmd, options);
  }

  async streamStart(cmd: string, options: M.StreamStartOptions = {}): Promise<M.StreamStartResult> {
    return ExecStream.startSandboxStream(this._ctx, cmd, options);
  }

  async streamInput(
    streamId: string,
    data: Uint8Array | string = "",
    eofOrOptions: boolean | M.StreamInputOptions = {},
  ): Promise<M.StreamInputResult> {
    return ExecStream.writeSandboxStreamInput(this._ctx, streamId, data, eofOrOptions);
  }

  async streamPoll(streamId: string, options: M.StreamPollOptions = {}): Promise<M.StreamPollResult> {
    return ExecStream.pollSandboxStream(this._ctx, streamId, options);
  }

  async streamKill(
    streamId: string,
    signalOrOptions: number | M.StreamKillOptions = {},
  ): Promise<M.StreamKillResult> {
    return ExecStream.killSandboxStream(this._ctx, streamId, signalOrOptions);
  }

  async killStream(
    streamId: string,
    signalOrOptions: number | M.StreamKillOptions = {},
  ): Promise<M.StreamKillResult> {
    return ExecStream.killSandboxStream(this._ctx, streamId, signalOrOptions);
  }

  streamShell(cmd: string, options: M.StreamShellOptions = {}): AsyncGenerator<M.StreamFrame, void, void> {
    return ExecStream.streamSandboxShell(this._ctx, cmd, options);
  }

  async connectPty(
    cmdOrOptions?: string | M.PtyConnectOptions,
    extraOptions?: M.PtyConnectOptions,
  ): Promise<PtySession> {
    return PtySession.connect({
      endpoint: this._transport.endpoint,
      token: this._transport.token,
      extraHeaders: this._transport.extraHeaders,
      sandboxId: this.id,
      options: resolvePtyConnectOptions(cmdOrOptions, extraOptions),
      defaultEdgeId: this._edgeId,
      onTelemetry: (telemetry) => this._noteDataOpTelemetry(telemetry),
    });
  }

  async openPty(cmdOrOptions?: string | M.PtyConnectOptions, extraOptions?: M.PtyConnectOptions): Promise<PtySession> {
    return this.connectPty(cmdOrOptions, extraOptions);
  }

  previewUrl(port: number, domainOrOptions?: string | M.PreviewUrlOptions, extraOptions?: M.PreviewUrlOptions): string {
    const opts = resolvePreviewUrlOptions(domainOrOptions, extraOptions);
    return formatPreviewUrl(this.id, port, {
      endpoint: this._transport.endpoint,
      configuredDomain: this._transport.previewDomain,
      domain: opts.domain,
      scheme: opts.scheme,
    });
  }

  async forkRaw(countOrOptions?: number | M.ForkSandboxOptions, extraOptions?: M.ForkSandboxOptions): Promise<M.ForkSandboxResult> {
    return SnapFork.forkSandboxRawRpc(this._transport, this.id, countOrOptions, extraOptions, {
      defaultEdgeId: this._edgeId,
      onActive: () => this._noteActiveDataOp(),
    });
  }

  async fork(countOrOptions?: number | M.ForkSandboxOptions, extraOptions?: M.ForkSandboxOptions): Promise<ForkSandboxGroup> {
    return SnapFork.forkSandboxGroupRpc(
      this._transport,
      (info) => new Sandbox(this._transport, info),
      this.id,
      countOrOptions,
      extraOptions,
      { defaultEdgeId: this._edgeId, onActive: () => this._noteActiveDataOp() },
    );
  }

  async createTransferTicket(options: M.CreateTransferTicketOptions = {}): Promise<M.TransferTicketResult> {
    return RawStreams.createSandboxTransferTicket(this._ctx, this._ticketCache, options);
  }

  async uploadFileStream(
    filePath: string,
    streamOrBytes: M.RawUploadSource,
    options: M.UploadFileStreamOptions = {},
  ): Promise<M.FileWriteResult> {
    return RawStreams.uploadSandboxFileStream(this._ctx, this._ticketCache, filePath, streamOrBytes, options);
  }

  downloadFileStream(filePath: string, options: M.DownloadFileStreamOptions = {}): RawStreams.AsyncRawByteStreamPromise {
    return RawStreams.downloadSandboxFileStream(this._ctx, this._ticketCache, filePath, options);
  }

  downloadTarStream(dirPath: string, options: M.DownloadTarStreamOptions = {}): RawStreams.AsyncRawByteStreamPromise {
    return RawStreams.downloadSandboxTarStream(this._ctx, this._ticketCache, dirPath, options);
  }

  async readFileInfo(filePath: string, options: M.ReadFileOptions = {}): Promise<M.FileReadResult> {
    return FsOps.readSandboxFileInfo(this._ctx, filePath, options);
  }

  async readFile(filePath: string, options: M.ReadFileOptions = {}): Promise<Uint8Array> {
    return FsOps.readSandboxFile(this._ctx, filePath, options);
  }

  async readText(filePath: string, options: M.ReadTextOptions = {}): Promise<string> {
    const bytes = await this.readFile(filePath, options);
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(options.encoding ?? "utf8");
  }

  async writeFile(filePath: string, data: Uint8Array | string, options: M.WriteFileOptions = {}): Promise<M.FileWriteResult> {
    return FsOps.writeSandboxFile(this._ctx, filePath, data, options);
  }

  async uploadFilePath(localPath: string | URL, remotePath: string, options: M.UploadFilePathOptions = {}): Promise<M.FileWriteResult> {
    return FsOps.uploadLocalFilePath(this._ctx, localPath, remotePath, options);
  }

  async downloadFilePath(remotePath: string, localPath: string | URL, options: M.DownloadFilePathOptions = {}): Promise<number> {
    return FsOps.downloadRemoteFilePath(this._ctx, remotePath, localPath, options);
  }

  async writeFiles(files: M.BatchFilesInput, options: M.WriteFilesOptions = {}): Promise<M.BatchFileWriteResult> {
    return FsOps.writeSandboxFilesBatch(this._ctx, files, options);
  }

  async uploadTar(
    source: TarSource,
    destDirOrOptions: string | M.UploadTarOptions = "/workspace",
    extraOptions?: M.RequestOptions,
  ): Promise<M.BatchFileWriteResult> {
    return FsOps.uploadSandboxTar(this._ctx, source, destDirOrOptions, extraOptions);
  }

  async downloadTarInfo(sourceDir: string, options: M.RequestOptions = {}): Promise<M.DownloadTarResult> {
    return FsOps.downloadSandboxTarInfo(this._ctx, sourceDir, options);
  }

  async downloadTar(
    sourceDir: string,
    destDirOrOptions?: string | URL | M.DownloadTarOptions,
    extraOptions?: M.RequestOptions,
  ): Promise<Uint8Array> {
    return FsOps.downloadSandboxTar(this._ctx, sourceDir, destDirOrOptions, extraOptions);
  }

  async downloadDir(sourceDir: string, destDir: string | URL, options: M.DownloadDirOptions = {}): Promise<M.DownloadTarResult> {
    return FsOps.downloadSandboxDir(this._ctx, sourceDir, destDir, options);
  }

  async listFiles(dirPath: string, options?: M.RequestOptions): Promise<M.FileListResult> {
    return FsOps.listSandboxFiles(this._ctx, dirPath, options);
  }

  async listDir(dirPath: string, options?: M.RequestOptions): Promise<M.FileListResult> {
    return FsOps.listSandboxFiles(this._ctx, dirPath, options);
  }

  async statFile(filePath: string, options?: M.RequestOptions): Promise<M.FileStatResult> {
    return FsOps.statSandboxFile(this._ctx, filePath, options);
  }

  async deleteFile(filePath: string, recursiveOrOptions: boolean | M.DeleteFileOptions = false): Promise<M.FileDeleteResult> {
    return FsOps.deleteSandboxFile(this._ctx, filePath, recursiveOrOptions);
  }

  async listModifiedFiles(options?: M.RequestOptions): Promise<M.ModifiedFileEntry[]> {
    return FsOps.listSandboxModifiedFiles(this._ctx, options);
  }

  async httpRequest(request: M.HttpProxyRequest): Promise<M.HttpProxyResult>;
  async httpRequest(method: string, url: string, options?: M.HttpProxyRequestOptions): Promise<M.HttpProxyResult>;
  async httpRequest(
    methodOrReq: string | M.HttpProxyRequest,
    url?: string,
    options?: M.HttpProxyRequestOptions,
  ): Promise<M.HttpProxyResult> {
    return FsOps.proxySandboxHttp(this._ctx, methodOrReq, url, options);
  }

  async closeSession(sessionId: string, options?: M.RequestOptions): Promise<M.CloseSessionResult> {
    return ExecStream.closeSandboxSession(this._ctx, sessionId, options);
  }

  async pause(options?: M.RequestOptions): Promise<M.PauseResult> {
    const res = await SnapFork.pauseSandboxRpc(this._ctx, options);
    this._info = { ...this._info, state: res.state };
    return res;
  }

  async resume(options?: M.RequestOptions): Promise<M.ResumeResult> {
    const res = await SnapFork.resumeSandboxRpc(this._ctx, options);
    this._info = { ...this._info, state: res.state };
    return res;
  }

  async packDiff(options: M.PackDiffOptions = {}): Promise<M.PackDiffResult> {
    return SnapFork.packSandboxDiff(this._ctx, options);
  }

  async createSnapshot(options: M.CreateSnapshotOptions = {}): Promise<M.CreateSnapshotResult> {
    return SnapFork.createSandboxSnapshot(this._ctx, options);
  }

  async updateNetworkRules(input: M.UpdateNetworkRulesInput): Promise<M.UpdateNetworkRulesResult>;
  async updateNetworkRules(
    networkRules: Readonly<Record<string, boolean>>,
    options?: M.UpdateNetworkRulesOptions,
  ): Promise<M.UpdateNetworkRulesResult>;
  async updateNetworkRules(
    rulesOrInput: Readonly<Record<string, boolean>> | M.UpdateNetworkRulesInput,
    options?: M.UpdateNetworkRulesOptions,
  ): Promise<M.UpdateNetworkRulesResult> {
    const res = await SnapFork.updateSandboxNetworkRules(this._ctx, rulesOrInput, options);
    this._info = {
      ...this._info,
      networkRules: { ...res.networkRules },
      customNetworkAllowlist: [...res.customNetworkAllowlist],
    };
    return res;
  }

  async stop(options?: M.RequestOptions): Promise<M.StopSandboxResult> {
    const res = await SnapFork.stopSandboxHandleRpc(this._ctx, options);
    this._info = { ...this._info, state: res.state };
    this._stopped = true;
    return res;
  }
}
