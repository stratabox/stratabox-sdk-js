import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { StrataBoxClient, type StrataBoxClientOptions } from "../client.js";
import { DEFAULT_STRATABOX_TOKEN } from "../constants.js";
import { InvalidArgumentError, TimeoutError } from "../errors.js";
import {
  discoverAgentBinary,
  discoverDaemonBinary,
  parseReadyManifest,
  readLogTail,
  toFsPath,
  type ClusterReadyManifest,
  type LocalClusterOptions,
} from "./discovery.js";

const DEFAULT_STOP_TIMEOUT_MS = 5_000;
const READY_POLL_INTERVAL_MS = 25;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killProcessGroupBestEffort(pid: number | undefined, sig: NodeJS.Signals): void {
  if (pid === undefined || pid <= 0) {
    return;
  }
  try {
    process.kill(-pid, sig);
  } catch {
    // Process group may already have exited or OS does not support negative PID.
  }
}

/** Managed local `stratabox-daemon cluster` subprocess implementing `AsyncDisposable`. */
export class LocalCluster implements AsyncDisposable {
  private readonly _edges: number;
  private readonly _listen: string;
  private readonly _rootToken: string;
  private readonly _workDir?: string;
  private readonly _daemonBinArg?: string | URL;
  private readonly _agentBinArg?: string | URL;
  private readonly _startupTimeoutMs: number;
  private readonly _extraArgs: readonly string[];

  private _proc: ChildProcess | undefined;
  private _exited = false;
  private _exitCode: number | null = null;
  private _exitSignal: NodeJS.Signals | null = null;
  private _spawnError: Error | undefined;
  private _tempDir: string | undefined;
  private _logFile: string | undefined;
  private _endpoint: string | undefined;
  private _token: string;
  private _readyManifest: ClusterReadyManifest | undefined;
  private _defaultClient: StrataBoxClient | undefined;
  private _exitHandlerRegistered = false;

  private readonly _onProcessExit = (): void => {
    const proc = this._proc;
    this._proc = undefined;
    if (proc && !this._exited) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // Ignore
      }
      killProcessGroupBestEffort(proc.pid, "SIGKILL");
    }
    this._cleanupTempDir();
  };

  constructor(options: LocalClusterOptions = {}) {
    const edges = options.edges ?? 2;
    if (typeof edges !== "number" || !Number.isInteger(edges) || edges < 1) {
      throw new InvalidArgumentError(`edges must be an integer >= 1, got ${String(edges)}`);
    }
    const startupTimeoutMs = options.startupTimeoutMs ?? 30_000;
    if (
      typeof startupTimeoutMs !== "number" ||
      !Number.isFinite(startupTimeoutMs) ||
      startupTimeoutMs <= 0
    ) {
      throw new InvalidArgumentError(
        `startupTimeoutMs must be a finite positive number, got ${String(startupTimeoutMs)}`,
      );
    }

    this._edges = edges;
    this._listen = (options.listen ?? "127.0.0.1:0").trim() || "127.0.0.1:0";
    this._rootToken =
      (options.rootToken ?? DEFAULT_STRATABOX_TOKEN).trim() || DEFAULT_STRATABOX_TOKEN;
    this._workDir = options.workDir !== undefined ? toFsPath(options.workDir) : undefined;
    this._daemonBinArg = options.daemonBin;
    this._agentBinArg = options.agentBin;
    this._startupTimeoutMs = startupTimeoutMs;
    this._extraArgs = [...(options.extraArgs ?? [])];
    this._token = this._rootToken;
  }

  static async start(options: LocalClusterOptions = {}): Promise<LocalCluster> {
    const cluster = new LocalCluster(options);
    return cluster.start();
  }

  get endpoint(): string {
    if (this._endpoint === undefined) {
      throw new Error("LocalCluster is not running; call `await cluster.start()` first.");
    }
    return this._endpoint;
  }

  get token(): string {
    return this._token;
  }

  get readyManifest(): ClusterReadyManifest {
    if (this._readyManifest === undefined) {
      throw new Error("LocalCluster is not running; call `await cluster.start()` first.");
    }
    return { ...this._readyManifest };
  }

  get pid(): number | undefined {
    return this._proc?.pid;
  }

  get isRunning(): boolean {
    return this._proc !== undefined && !this._exited;
  }

  get logFile(): string | undefined {
    return this._logFile;
  }

  get client(): StrataBoxClient {
    if (!this._defaultClient) {
      this._defaultClient = new StrataBoxClient({
        endpoint: this.endpoint,
        token: this.token,
      });
    }
    return this._defaultClient;
  }

  createClient(
    options: Omit<StrataBoxClientOptions, "endpoint" | "token"> & {
      endpoint?: string;
      token?: string;
    } = {},
  ): StrataBoxClient {
    return new StrataBoxClient({
      endpoint: this.endpoint,
      token: this.token,
      ...options,
    });
  }

  async start(): Promise<this> {
    if (this.isRunning) {
      throw new Error("LocalCluster is already running");
    }

    const daemonPath = discoverDaemonBinary(this._daemonBinArg);
    const agentPath = discoverAgentBinary(this._agentBinArg, { daemonPath });

    const tempDir = mkdtempSync(path.join(os.tmpdir(), "stratabox-local-cluster-"));
    const readyFile = path.join(tempDir, "ready.json");
    const logFile = path.join(tempDir, "daemon.log");

    const args: string[] = [
      "cluster",
      "--listen",
      this._listen,
      "--edges",
      String(this._edges),
      "--root-token",
      this._rootToken,
      "--ready-file",
      readyFile,
    ];
    if (this._workDir !== undefined) {
      args.push("--work-dir", this._workDir);
    }
    if (agentPath !== undefined) {
      args.push("--agent-bin", agentPath);
    }
    if (this._extraArgs.length > 0) {
      args.push(...this._extraArgs);
    }

    let logFd: number | undefined;
    let proc: ChildProcess;
    try {
      logFd = openSync(logFile, "w");
      proc = spawn(daemonPath, args, {
        stdio: ["ignore", logFd, logFd],
        detached: true,
      });
    } catch (err) {
      if (logFd !== undefined) {
        try {
          closeSync(logFd);
        } catch {
          // Ignore
        }
      }
      rmSync(tempDir, { recursive: true, force: true });
      throw err;
    }

    try {
      closeSync(logFd);
    } catch {
      // Ignore
    }
    proc.unref();

    this._proc = proc;
    this._exited = false;
    this._exitCode = null;
    this._exitSignal = null;
    this._spawnError = undefined;
    this._tempDir = tempDir;
    this._logFile = logFile;
    this._endpoint = undefined;
    this._readyManifest = undefined;
    this._defaultClient = undefined;

    proc.once("exit", (code, sig) => {
      this._exited = true;
      this._exitCode = code;
      this._exitSignal = sig;
    });
    proc.once("error", (err) => {
      this._exited = true;
      this._spawnError = err;
    });

    if (!this._exitHandlerRegistered) {
      process.once("exit", this._onProcessExit);
      this._exitHandlerRegistered = true;
    }

    const deadline = Date.now() + this._startupTimeoutMs;
    try {
      while (true) {
        const parsed = parseReadyManifest(readyFile, this._rootToken);
        if (parsed !== undefined) {
          this._readyManifest = parsed.manifest;
          this._endpoint = parsed.endpoint;
          this._token = parsed.token;
          return this;
        }

        if (this._spawnError !== undefined) {
          throw this._spawnError;
        }

        if (this._exited) {
          const tail = readLogTail(logFile);
          const status =
            this._exitCode !== null
              ? `code ${this._exitCode}`
              : `signal ${String(this._exitSignal)}`;
          throw new Error(
            `stratabox-daemon cluster exited prematurely with ${status}` +
              (tail ? `:\n${tail}` : ""),
          );
        }

        if (Date.now() >= deadline) {
          const tail = readLogTail(logFile);
          throw new TimeoutError(
            `stratabox-daemon cluster did not become ready within ${(this._startupTimeoutMs / 1000).toFixed(1)}s` +
              (tail ? `:\n${tail}` : ""),
            { statusCode: 504 },
          );
        }

        await sleep(READY_POLL_INTERVAL_MS);
      }
    } catch (err) {
      await this.close();
      throw err;
    }
  }

  async stop(timeoutMs = DEFAULT_STOP_TIMEOUT_MS): Promise<void> {
    const proc = this._proc;
    const defaultClient = this._defaultClient;
    this._proc = undefined;
    this._defaultClient = undefined;
    this._endpoint = undefined;
    this._readyManifest = undefined;

    try {
      if (defaultClient) {
        await defaultClient.close();
      }
      if (proc && !this._exited) {
        await this._terminateAndReap(proc, Math.max(0, timeoutMs));
      }
    } finally {
      this._cleanupTempDir();
      this._unregisterExitHandler();
    }
  }

  async close(timeoutMs = DEFAULT_STOP_TIMEOUT_MS): Promise<void> {
    await this.stop(timeoutMs);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  private async _terminateAndReap(proc: ChildProcess, timeoutMs: number): Promise<void> {
    const waitExit = new Promise<void>((resolve) => {
      if (this._exited || proc.exitCode !== null || proc.signalCode !== null) {
        resolve();
        return;
      }
      proc.once("exit", () => resolve());
      proc.once("close", () => resolve());
    });

    try {
      proc.kill("SIGTERM");
    } catch {
      // Process may already have exited.
    }

    const exitedInGrace = await Promise.race([
      waitExit.then(() => true),
      sleep(timeoutMs).then(() => false),
    ]);

    if (!exitedInGrace && !this._exited) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Ignore
      }
      killProcessGroupBestEffort(proc.pid, "SIGKILL");
      await Promise.race([waitExit, sleep(2_000)]);
    }
  }

  private _cleanupTempDir(): void {
    if (this._tempDir !== undefined) {
      try {
        rmSync(this._tempDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
      this._tempDir = undefined;
    }
    this._logFile = undefined;
  }

  private _unregisterExitHandler(): void {
    if (this._exitHandlerRegistered) {
      process.off("exit", this._onProcessExit);
      this._exitHandlerRegistered = false;
    }
  }
}

/** Create and start a managed local StrataBox cluster. */
export async function localCluster(options: LocalClusterOptions = {}): Promise<LocalCluster> {
  return LocalCluster.start(options);
}
