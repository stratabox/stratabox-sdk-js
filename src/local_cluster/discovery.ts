import {
  accessSync,
  constants as fsConstants,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Environment variable overriding `stratabox-daemon` binary discovery. */
export const ENV_STRATABOX_DAEMON_BIN = "STRATABOX_DAEMON_BIN";

/** Environment variable overriding static musl `stratabox-agent` binary discovery. */
export const ENV_STRATABOX_AGENT_BIN = "STRATABOX_AGENT_BIN";

/** Parsed JSON manifest written by `stratabox-daemon cluster --ready-file`. */
export interface ClusterReadyManifest {
  readonly endpoint?: string;
  readonly control_url?: string;
  readonly listen_addr?: string;
  readonly root_token?: string;
  readonly token?: string;
  readonly shared_3fs_dir?: string;
  readonly base_erofs_path?: string;
  readonly edges?: readonly Record<string, unknown>[];
  readonly [key: string]: unknown;
}

export interface LocalClusterOptions {
  /** Number of local edge nodes to spawn (default: `2`). */
  edges?: number;
  /** Control-plane listen address (default: `"127.0.0.1:0"` for ephemeral port). */
  listen?: string;
  /** Root bearer token for the cluster (default: `"stratabox-root-token"`). */
  rootToken?: string;
  /** Optional persistent work directory passed via `--work-dir`. */
  workDir?: string | URL;
  /** Optional explicit path to `stratabox-daemon` binary. */
  daemonBin?: string | URL;
  /** Optional explicit path to static musl `stratabox-agent` binary. */
  agentBin?: string | URL;
  /** Maximum time in milliseconds to wait for `ready.json` (default: `30_000`). */
  startupTimeoutMs?: number;
  /** Additional CLI arguments appended to `stratabox-daemon cluster ...`. */
  extraArgs?: readonly string[];
}

export function toFsPath(value: string | URL): string {
  const raw = value instanceof URL ? fileURLToPath(value) : value;
  if (raw === "~") {
    return os.homedir();
  }
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

export function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isExecutableFile(filePath: string): boolean {
  if (!isFile(filePath)) {
    return false;
  }
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(binaryName: string): string | undefined {
  const pathEnv = process.env["PATH"] ?? "";
  if (pathEnv.length === 0) {
    return undefined;
  }
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = path.join(dir, binaryName);
    if (isExecutableFile(candidate)) {
      return realpathSync(candidate);
    }
  }
  return undefined;
}

function resolveSdkRootDir(): string {
  if (typeof __dirname === "string" && __dirname.length > 0) {
    return path.resolve(__dirname, "..", "..", "..");
  }
  const stack = new Error().stack ?? "";
  const match = stack.match(/file:\/\/\/[^\s):]+/);
  if (match) {
    try {
      const moduleFile = fileURLToPath(match[0]);
      return path.resolve(path.dirname(moduleFile), "..", "..", "..");
    } catch {
      // Fallback to cwd below.
    }
  }
  return process.cwd();
}

function dedupPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    const normalized = path.resolve(p);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function candidateRepoRoots(daemonPath?: string): string[] {
  const cwd = path.resolve(process.cwd());
  const sdkRoot = resolveSdkRootDir();
  const roots: string[] = [];

  if (daemonPath) {
    const resolved = path.resolve(daemonPath);
    const parent1 = path.dirname(resolved);
    const parent2 = path.dirname(parent1);
    const parent3 = path.dirname(parent2);
    const parent4 = path.dirname(parent3);
    if (path.basename(parent2) === "target") {
      roots.push(parent3);
    } else if (path.basename(parent3) === "target") {
      roots.push(parent4);
    }
  }

  roots.push(
    path.resolve(sdkRoot, "..", "stratabox"),
    path.resolve(cwd, "..", "stratabox"),
    cwd,
    sdkRoot,
  );

  let cur = cwd;
  for (let i = 0; i < 3; i += 1) {
    const parent = path.dirname(cur);
    if (parent === cur) {
      break;
    }
    roots.push(parent);
    roots.push(path.join(parent, "stratabox"));
    cur = parent;
  }

  return dedupPaths(roots);
}

/**
 * Resolve `stratabox-daemon` binary path via explicit arg > `STRATABOX_DAEMON_BIN` > `PATH`
 * > sibling/cwd `target/{release,debug}/stratabox-daemon`.
 */
export function discoverDaemonBinary(daemonBin?: string | URL): string {
  if (daemonBin !== undefined) {
    const candidate = toFsPath(daemonBin);
    if (!isFile(candidate)) {
      throw new Error(`stratabox-daemon binary not found at explicit path: ${candidate}`);
    }
    return realpathSync(candidate);
  }

  const envVal = (process.env[ENV_STRATABOX_DAEMON_BIN] ?? "").trim();
  if (envVal.length > 0) {
    const candidate = toFsPath(envVal);
    if (!isFile(candidate)) {
      throw new Error(`${ENV_STRATABOX_DAEMON_BIN} points to missing binary: ${candidate}`);
    }
    return realpathSync(candidate);
  }

  const onPath = findOnPath("stratabox-daemon");
  if (onPath) {
    return onPath;
  }

  for (const root of candidateRepoRoots()) {
    for (const rel of [
      path.join("target", "release", "stratabox-daemon"),
      path.join("target", "debug", "stratabox-daemon"),
    ]) {
      const candidate = path.join(root, rel);
      if (isExecutableFile(candidate)) {
        return realpathSync(candidate);
      }
    }
  }

  throw new Error(
    "Could not locate 'stratabox-daemon' binary. Checked STRATABOX_DAEMON_BIN, PATH, " +
      "sibling '../stratabox/target/{release,debug}/stratabox-daemon', and cwd 'target/...'. " +
      "Build it with `make build` or pass `daemonBin`.",
  );
}

/**
 * Resolve static musl `stratabox-agent` binary path if available via explicit arg >
 * `STRATABOX_AGENT_BIN` > repo `target/{x86_64,aarch64}-unknown-linux-musl/...` >
 * repo `target/{release,debug}/stratabox-agent` > `PATH`.
 */
export function discoverAgentBinary(
  agentBin?: string | URL,
  options?: { daemonPath?: string },
): string | undefined {
  if (agentBin !== undefined) {
    const candidate = toFsPath(agentBin);
    if (!isFile(candidate)) {
      throw new Error(`stratabox-agent binary not found at explicit path: ${candidate}`);
    }
    return realpathSync(candidate);
  }

  const envVal = (process.env[ENV_STRATABOX_AGENT_BIN] ?? "").trim();
  if (envVal.length > 0) {
    const candidate = toFsPath(envVal);
    if (!isFile(candidate)) {
      throw new Error(`${ENV_STRATABOX_AGENT_BIN} points to missing binary: ${candidate}`);
    }
    return realpathSync(candidate);
  }

  for (const root of candidateRepoRoots(options?.daemonPath)) {
    for (const rel of [
      path.join("target", "x86_64-unknown-linux-musl", "release", "stratabox-agent"),
      path.join("target", "x86_64-unknown-linux-musl", "debug", "stratabox-agent"),
      path.join("target", "aarch64-unknown-linux-musl", "release", "stratabox-agent"),
      path.join("target", "aarch64-unknown-linux-musl", "debug", "stratabox-agent"),
      path.join("target", "release", "stratabox-agent"),
      path.join("target", "debug", "stratabox-agent"),
    ]) {
      const candidate = path.join(root, rel);
      if (isExecutableFile(candidate)) {
        return realpathSync(candidate);
      }
    }
  }

  return findOnPath("stratabox-agent");
}

export function parseReadyManifest(
  readyFile: string,
  fallbackToken: string,
): { manifest: ClusterReadyManifest; endpoint: string; token: string } | undefined {
  if (!isFile(readyFile)) {
    return undefined;
  }
  let raw: string;
  try {
    raw = readFileSync(readyFile, "utf8").trim();
  } catch {
    return undefined;
  }
  if (raw.length === 0) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const manifest = parsed as ClusterReadyManifest;

  let rawEndpoint =
    typeof manifest.endpoint === "string" && manifest.endpoint.trim().length > 0
      ? manifest.endpoint.trim()
      : typeof manifest.control_url === "string" && manifest.control_url.trim().length > 0
        ? manifest.control_url.trim()
        : "";

  if (!rawEndpoint && typeof manifest.listen_addr === "string" && manifest.listen_addr.trim().length > 0) {
    const listenAddr = manifest.listen_addr.trim();
    rawEndpoint =
      listenAddr.startsWith("http://") || listenAddr.startsWith("https://")
        ? listenAddr
        : `http://${listenAddr}`;
  }
  if (!rawEndpoint) {
    return undefined;
  }

  const endpoint = rawEndpoint.replace(/\/+$/, "");
  const rawToken =
    typeof manifest.root_token === "string" && manifest.root_token.trim().length > 0
      ? manifest.root_token.trim()
      : typeof manifest.token === "string" && manifest.token.trim().length > 0
        ? manifest.token.trim()
        : fallbackToken;

  return { manifest, endpoint, token: rawToken };
}

export function readLogTail(logFile: string | undefined, maxChars = 4000): string {
  if (!logFile || !isFile(logFile)) {
    return "";
  }
  try {
    const text = readFileSync(logFile, "utf8").trim();
    return text.length > maxChars ? text.slice(-maxChars) : text;
  } catch {
    return "";
  }
}
