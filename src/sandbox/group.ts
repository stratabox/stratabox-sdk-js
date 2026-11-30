import { DEFAULT_GROUP_CONCURRENCY } from "../constants.js";
import { NotFoundError } from "../errors.js";
import {
  SandboxState,
  validateNonNegativeInt,
  validateTimeoutMs,
  type ExecResult,
  type FileWriteResult,
  type ModifiedFileEntry,
  type PauseResult,
  type ResumeResult,
  type SandboxInfo,
  type StopSandboxResult,
  type UpdateNetworkRulesResult,
} from "../models.js";
import {
  resolveAllowlistBatch,
  resolveBatchStrings,
  resolveNetworkRulesBatch,
  resolveOptionalBoolBatch,
  resolveOptionalEnvBatch,
  resolveOptionalNumberBatch,
  resolveOptionalStdinBatch,
  resolveOptionalStringBatch,
  resolveWriteContentBatch,
  type GroupBatchOptions,
  type GroupLifecycleOptions,
  type GroupRunShellOptions,
  type GroupUpdateNetworkRulesOptions,
  type GroupWriteFileOptions,
} from "./batch_args.js";
import type { Sandbox } from "./handle.js";
import { mapWithConcurrency, mapWithConcurrencyIsolated } from "./transport.js";

export interface ForkGroupMetadata {
  readonly parentId: string;
  readonly snapshotId: string;
  readonly durationMs: number;
}

/** Batch collection of `Sandbox` handles extending `Array<Sandbox>` with bounded-concurrency operations. */
export class SandboxGroup extends Array<Sandbox> implements AsyncDisposable {
  parentId?: string;
  parent_id?: string;
  snapshotId?: string;
  snapshot_id?: string;
  durationMs = 0;
  duration_ms = 0;

  static override get [Symbol.species](): ArrayConstructor {
    return Array;
  }

  constructor(...sandboxes: Sandbox[]) {
    super();
    Object.setPrototypeOf(this, new.target.prototype);
    if (sandboxes.length > 0) {
      this.push(...sandboxes);
    }
  }

  /** Snapshot array copy of all `Sandbox` handles in this group. */
  get sandboxes(): Sandbox[] {
    return Array.from(this);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.stopAll();
  }

  async close(options: GroupLifecycleOptions = {}): Promise<StopSandboxResult[]> {
    return this.stopAll(options);
  }

  async pauseAll(options: GroupLifecycleOptions = {}): Promise<PauseResult[]> {
    const concurrency = options.concurrency ?? DEFAULT_GROUP_CONCURRENCY;
    return mapWithConcurrency(this, concurrency, (sbx) =>
      sbx.pause({
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        maxRetries: options.maxRetries,
      }),
    );
  }

  async resumeAll(options: GroupLifecycleOptions = {}): Promise<ResumeResult[]> {
    const concurrency = options.concurrency ?? DEFAULT_GROUP_CONCURRENCY;
    return mapWithConcurrency(this, concurrency, (sbx) =>
      sbx.resume({
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        maxRetries: options.maxRetries,
      }),
    );
  }

  async stopAll(options: GroupLifecycleOptions = {}): Promise<StopSandboxResult[]> {
    if (this.length === 0) {
      return [];
    }
    const concurrency = options.concurrency ?? DEFAULT_GROUP_CONCURRENCY;
    const errors: unknown[] = [];

    const results = await mapWithConcurrency(this, concurrency, async (sbx) => {
      if (sbx.isStopped) {
        return { sandboxId: sbx.id, state: SandboxState.STOPPED } as StopSandboxResult;
      }
      try {
        return await sbx.stop({
          timeoutMs: options.timeoutMs,
          signal: options.signal,
          maxRetries: options.maxRetries,
        });
      } catch (err) {
        if (err instanceof NotFoundError) {
          return { sandboxId: sbx.id, state: SandboxState.STOPPED } as StopSandboxResult;
        }
        errors.push(err);
        return { sandboxId: sbx.id, state: sbx.state } as StopSandboxResult;
      }
    });

    if (errors.length > 0) {
      throw errors[0];
    }
    return results;
  }

  async runShellAll(
    cmds: string | readonly string[],
    options: GroupRunShellOptions & { returnExceptions: false },
  ): Promise<ExecResult[]>;
  async runShellAll(
    cmds: string | readonly string[],
    options?: GroupRunShellOptions,
  ): Promise<Array<ExecResult | unknown>>;
  async runShellAll(
    cmds: string | readonly string[],
    options: GroupRunShellOptions = {},
  ): Promise<Array<ExecResult | unknown>> {
    const n = this.length;
    const resolvedCmds = resolveBatchStrings("cmds", cmds, n);
    const resolvedSessions = resolveOptionalStringBatch("sessionId", options.sessionId, n);
    const resolvedCwds = resolveOptionalStringBatch("cwd", options.cwd, n);
    const resolvedEnvs = resolveOptionalEnvBatch(options.env, n);
    const resolvedUsers = resolveOptionalStringBatch("user", options.user, n);
    const rawTimeout = options.timeoutMs !== undefined ? options.timeoutMs : options.timeout;
    const resolvedTimeouts = resolveOptionalNumberBatch(
      "timeoutMs",
      rawTimeout,
      n,
      validateTimeoutMs,
    );
    const resolvedMaxOutput = resolveOptionalNumberBatch(
      "maxOutputBytes",
      options.maxOutputBytes,
      n,
      validateNonNegativeInt,
    );
    const resolvedBackgrounds = resolveOptionalBoolBatch("background", options.background, n);
    const resolvedStdins = resolveOptionalStdinBatch(options.stdin, n);
    const resolvedRolloutIds = resolveOptionalStringBatch("rolloutId", options.rolloutId, n);
    const resolvedStepSeqs = resolveOptionalNumberBatch(
      "stepSeq",
      options.stepSeq,
      n,
      validateNonNegativeInt,
    );
    const resolvedIdemKeys = resolveOptionalStringBatch(
      "idempotencyKey",
      options.idempotencyKey,
      n,
    );

    if (n === 0) {
      return [];
    }

    const concurrency = options.concurrency ?? DEFAULT_GROUP_CONCURRENCY;
    const returnExceptions = options.returnExceptions ?? true;

    return mapWithConcurrencyIsolated(this, concurrency, returnExceptions, (sbx, idx) =>
      sbx.runShell(resolvedCmds[idx]!, {
        sessionId: resolvedSessions[idx],
        cwd: resolvedCwds[idx],
        env: resolvedEnvs[idx],
        user: resolvedUsers[idx],
        timeoutMs: resolvedTimeouts[idx],
        maxOutputBytes: resolvedMaxOutput[idx],
        background: resolvedBackgrounds[idx],
        stdin: resolvedStdins[idx],
        rolloutId: resolvedRolloutIds[idx],
        stepSeq: resolvedStepSeqs[idx],
        idempotencyKey: resolvedIdemKeys[idx],
        signal: options.signal,
        maxRetries: options.maxRetries,
      }),
    );
  }

  async writeFileAll(
    pathOrPaths: string | readonly string[],
    contentOrContents: string | Uint8Array | readonly (string | Uint8Array)[],
    options: GroupWriteFileOptions & { returnExceptions: false },
  ): Promise<FileWriteResult[]>;
  async writeFileAll(
    pathOrPaths: string | readonly string[],
    contentOrContents: string | Uint8Array | readonly (string | Uint8Array)[],
    options?: GroupWriteFileOptions,
  ): Promise<Array<FileWriteResult | unknown>>;
  async writeFileAll(
    pathOrPaths: string | readonly string[],
    contentOrContents: string | Uint8Array | readonly (string | Uint8Array)[],
    options: GroupWriteFileOptions = {},
  ): Promise<Array<FileWriteResult | unknown>> {
    const n = this.length;
    if (options.timeoutMs !== undefined) {
      validateTimeoutMs(options.timeoutMs, "timeoutMs");
    }
    const resolvedPaths = resolveBatchStrings("pathOrPaths", pathOrPaths, n);
    const resolvedContents = resolveWriteContentBatch(contentOrContents, n);

    if (n === 0) {
      return [];
    }

    const concurrency = options.concurrency ?? DEFAULT_GROUP_CONCURRENCY;
    const returnExceptions = options.returnExceptions ?? true;

    return mapWithConcurrencyIsolated(this, concurrency, returnExceptions, (sbx, idx) =>
      sbx.writeFile(resolvedPaths[idx]!, resolvedContents[idx]!, {
        mode: options.mode,
        createDirs: options.createDirs,
        append: options.append,
        chunkSize: options.chunkSize,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        maxRetries: options.maxRetries,
      }),
    );
  }

  async refreshAll(
    options: GroupBatchOptions & { returnExceptions: false },
  ): Promise<SandboxInfo[]>;
  async refreshAll(options?: GroupBatchOptions): Promise<Array<SandboxInfo | unknown>>;
  async refreshAll(options: GroupBatchOptions = {}): Promise<Array<SandboxInfo | unknown>> {
    if (this.length === 0) {
      return [];
    }
    const concurrency = options.concurrency ?? DEFAULT_GROUP_CONCURRENCY;
    const returnExceptions = options.returnExceptions ?? true;

    return mapWithConcurrencyIsolated(this, concurrency, returnExceptions, (sbx) =>
      sbx.refresh({
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        maxRetries: options.maxRetries,
      }),
    );
  }

  async updateNetworkRulesAll(
    networkRules: Readonly<Record<string, boolean>> | readonly Readonly<Record<string, boolean>>[],
    options: GroupUpdateNetworkRulesOptions & { returnExceptions: false },
  ): Promise<UpdateNetworkRulesResult[]>;
  async updateNetworkRulesAll(
    networkRules: Readonly<Record<string, boolean>> | readonly Readonly<Record<string, boolean>>[],
    options?: GroupUpdateNetworkRulesOptions,
  ): Promise<Array<UpdateNetworkRulesResult | unknown>>;
  async updateNetworkRulesAll(
    networkRules: Readonly<Record<string, boolean>> | readonly Readonly<Record<string, boolean>>[],
    options: GroupUpdateNetworkRulesOptions = {},
  ): Promise<Array<UpdateNetworkRulesResult | unknown>> {
    const n = this.length;
    const resolvedRules = resolveNetworkRulesBatch(networkRules, n);
    const rawAllow =
      options.customNetworkAllowlist !== undefined
        ? options.customNetworkAllowlist
        : options.customAllowlist;
    const resolvedAllowlists = resolveAllowlistBatch(rawAllow, n);

    if (n === 0) {
      return [];
    }

    const concurrency = options.concurrency ?? DEFAULT_GROUP_CONCURRENCY;
    const returnExceptions = options.returnExceptions ?? true;

    return mapWithConcurrencyIsolated(this, concurrency, returnExceptions, (sbx, idx) =>
      sbx.updateNetworkRules(resolvedRules[idx]!, {
        customNetworkAllowlist: resolvedAllowlists[idx]!,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        maxRetries: options.maxRetries,
      }),
    );
  }

  async listModifiedFilesAll(
    options: GroupBatchOptions & { returnExceptions: false },
  ): Promise<ModifiedFileEntry[][]>;
  async listModifiedFilesAll(
    options?: GroupBatchOptions,
  ): Promise<Array<ModifiedFileEntry[] | unknown>>;
  async listModifiedFilesAll(
    options: GroupBatchOptions = {},
  ): Promise<Array<ModifiedFileEntry[] | unknown>> {
    if (options.timeoutMs !== undefined) {
      validateTimeoutMs(options.timeoutMs, "timeoutMs");
    }
    if (this.length === 0) {
      return [];
    }
    const concurrency = options.concurrency ?? DEFAULT_GROUP_CONCURRENCY;
    const returnExceptions = options.returnExceptions ?? true;

    return mapWithConcurrencyIsolated(this, concurrency, returnExceptions, (sbx) =>
      sbx.listModifiedFiles({
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        maxRetries: options.maxRetries,
      }),
    );
  }
}

/**
 * `SandboxGroup` returned by `sandbox.fork(...)` and `client.forkSandbox(...)`, carrying
 * `.parentId`, `.snapshotId`, `.durationMs`, and `.sandboxes` alongside full `Array<Sandbox>`
 * indexing, iteration, `await using`, and batch operations.
 */
export class ForkSandboxGroup extends SandboxGroup {
  override readonly parentId: string;
  override readonly parent_id: string;
  override readonly snapshotId: string;
  override readonly snapshot_id: string;
  override readonly durationMs: number;
  override readonly duration_ms: number;

  constructor(sandboxes: readonly Sandbox[], meta: ForkGroupMetadata) {
    super(...sandboxes);
    this.parentId = meta.parentId;
    this.parent_id = meta.parentId;
    this.snapshotId = meta.snapshotId;
    this.snapshot_id = meta.snapshotId;
    this.durationMs = meta.durationMs;
    this.duration_ms = meta.durationMs;
  }
}
