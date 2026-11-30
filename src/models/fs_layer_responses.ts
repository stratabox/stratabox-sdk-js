import {
  BackendKind,
  FileChangeKind,
  LayerKind,
  SnapshotKind,
  normalizeBackendKind,
  normalizeFileChangeKind,
  normalizeLayerKind,
  normalizeSnapshotKind,
} from "./enums.js";
import { asRecord, asStringArray, asStringRecord, decodeBase64 } from "./helpers.js";
import type { TextEncoding } from "./requests.js";

export interface FileReadResult {
  readonly path: string;
  readonly data: Uint8Array;
  readonly sizeBytes: number;
  readonly truncated: boolean;
  text(encoding?: TextEncoding): string;
}

export function fromWireFileReadResult(raw: unknown): FileReadResult {
  const d = asRecord(raw, "FileReadResponse");
  const data = decodeBase64(String(d["content_b64"] ?? ""));
  return {
    path: String(d["path"] ?? ""),
    data,
    sizeBytes: Number(d["size_bytes"] ?? data.length),
    truncated: Boolean(d["truncated"] ?? false),
    text(encoding: TextEncoding = "utf8"): string {
      return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString(encoding);
    },
  };
}

export interface FileWriteResult {
  readonly path: string;
  readonly bytesWritten: number;
}

export function fromWireFileWriteResult(raw: unknown): FileWriteResult {
  const d = asRecord(raw, "FileWriteResponse");
  return {
    path: String(d["path"] ?? ""),
    bytesWritten: Number(d["bytes_written"] ?? 0),
  };
}

export interface FileEntry {
  readonly name: string;
  readonly path: string;
  readonly isDir: boolean;
  readonly isSymlink: boolean;
  readonly sizeBytes: number;
  readonly mode: number;
  readonly modifiedAtMs: number;
}

export function fromWireFileEntry(raw: unknown): FileEntry {
  const d = asRecord(raw, "FileEntry");
  return {
    name: String(d["name"] ?? ""),
    path: String(d["path"] ?? ""),
    isDir: Boolean(d["is_dir"] ?? false),
    isSymlink: Boolean(d["is_symlink"] ?? false),
    sizeBytes: Number(d["size_bytes"] ?? 0),
    mode: Number(d["mode"] ?? 0),
    modifiedAtMs: Number(d["modified_at_ms"] ?? 0),
  };
}

export interface FileListResult {
  readonly path: string;
  readonly entries: FileEntry[];
}

export function fromWireFileListResult(raw: unknown): FileListResult {
  const d = asRecord(raw, "FileListResponse");
  const entries = Array.isArray(d["entries"])
    ? d["entries"].map((item) => fromWireFileEntry(item))
    : [];
  return {
    path: String(d["path"] ?? ""),
    entries,
  };
}

export interface FileStatResult {
  readonly path: string;
  readonly exists: boolean;
  readonly isDir: boolean;
  readonly isFile: boolean;
  readonly isSymlink: boolean;
  readonly sizeBytes: number;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly modifiedAtMs: number;
}

export function fromWireFileStatResult(raw: unknown): FileStatResult {
  const d = asRecord(raw, "FileStatResponse");
  return {
    path: String(d["path"] ?? ""),
    exists: Boolean(d["exists"] ?? false),
    isDir: Boolean(d["is_dir"] ?? false),
    isFile: Boolean(d["is_file"] ?? false),
    isSymlink: Boolean(d["is_symlink"] ?? false),
    sizeBytes: Number(d["size_bytes"] ?? 0),
    mode: Number(d["mode"] ?? 0),
    uid: Number(d["uid"] ?? 0),
    gid: Number(d["gid"] ?? 0),
    modifiedAtMs: Number(d["modified_at_ms"] ?? 0),
  };
}

export interface FileDeleteResult {
  readonly path: string;
  readonly deleted: boolean;
}

export function fromWireFileDeleteResult(raw: unknown): FileDeleteResult {
  const d = asRecord(raw, "FileDeleteResponse");
  return {
    path: String(d["path"] ?? ""),
    deleted: Boolean(d["deleted"] ?? false),
  };
}

export interface BatchFileWriteResult {
  readonly filesWritten: number;
  readonly bytesWritten: number;
}

export function fromWireBatchFileWriteResult(raw: unknown): BatchFileWriteResult {
  const d = asRecord(raw, "BatchFileWriteResponse");
  return {
    filesWritten: Number(d["files_written"] ?? 0),
    bytesWritten: Number(d["bytes_written"] ?? 0),
  };
}

export interface DownloadTarResult {
  readonly tarB64: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  tarBytes(): Uint8Array;
}

export function fromWireDownloadTarResult(raw: unknown): DownloadTarResult {
  const d = asRecord(raw, "DownloadTarResponse");
  const tarB64 = String(d["tar_b64"] ?? "");
  return {
    tarB64,
    fileCount: Number(d["file_count"] ?? 0),
    totalBytes: Number(d["total_bytes"] ?? 0),
    tarBytes(): Uint8Array {
      return decodeBase64(tarB64);
    },
  };
}

export interface ModifiedFileEntry {
  readonly path: string;
  readonly change: FileChangeKind;
  readonly kind: FileChangeKind;
  readonly sizeBytes: number;
}

export function fromWireModifiedFileEntry(raw: unknown): ModifiedFileEntry {
  const d = asRecord(raw, "ModifiedFileEntry");
  const change = normalizeFileChangeKind(String(d["change"] ?? FileChangeKind.MODIFIED));
  return {
    path: String(d["path"] ?? ""),
    change,
    kind: change,
    sizeBytes: Number(d["size_bytes"] ?? 0),
  };
}

export interface HttpProxyResult {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array;
  readonly bodyB64: string;
  text(encoding?: TextEncoding): string;
  json<T = unknown>(): T;
}

export function fromWireHttpProxyResult(raw: unknown): HttpProxyResult {
  const d = asRecord(raw, "HttpProxyResponse");
  const bodyB64 = String(d["body_b64"] ?? "");
  const body = decodeBase64(bodyB64);
  return {
    status: Number(d["status"] ?? 0),
    headers: asStringRecord(d["headers"]),
    body,
    bodyB64,
    text(encoding: TextEncoding = "utf8"): string {
      return Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString(encoding);
    },
    json<T = unknown>(): T {
      const str = Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString("utf8");
      return JSON.parse(str) as T;
    },
  };
}

export interface SnapshotInfo {
  readonly snapshotId: string;
  readonly sourceSandboxId: string;
  readonly edgeId: string;
  readonly projectId?: string;
  readonly backend: BackendKind;
  readonly snapshotKind: SnapshotKind;
  readonly parentSnapshotId?: string;
  readonly memSizeBytes: number;
  readonly dirtyBytes: number;
  readonly memoryLimitMb: number;
  readonly cpuCoresLimit: number;
  readonly createdAtMs: number;
  readonly labels: Record<string, string>;
}

export function fromWireSnapshotInfo(raw: unknown): SnapshotInfo {
  const d = asRecord(raw, "SnapshotInfo");
  return {
    snapshotId: String(d["snapshot_id"] ?? ""),
    sourceSandboxId: String(d["source_sandbox_id"] ?? ""),
    edgeId: String(d["edge_id"] ?? ""),
    ...(typeof d["project_id"] === "string" ? { projectId: d["project_id"] } : {}),
    backend: normalizeBackendKind(String(d["backend"] ?? BackendKind.MICROVM)),
    snapshotKind: normalizeSnapshotKind(String(d["snapshot_kind"] ?? SnapshotKind.FULL)),
    ...(typeof d["parent_snapshot_id"] === "string"
      ? { parentSnapshotId: d["parent_snapshot_id"] }
      : {}),
    memSizeBytes: Number(d["mem_size_bytes"] ?? 0),
    dirtyBytes: Number(d["dirty_bytes"] ?? 0),
    memoryLimitMb: Number(d["memory_limit_mb"] ?? 0),
    cpuCoresLimit: Number(d["cpu_cores_limit"] ?? 0),
    createdAtMs: Number(d["created_at_ms"] ?? 0),
    labels: asStringRecord(d["labels"]),
  };
}

export interface CreateSnapshotResult {
  readonly snapshot: SnapshotInfo;
  readonly durationMs: number;
}

export function fromWireCreateSnapshotResult(raw: unknown): CreateSnapshotResult {
  const d = asRecord(raw, "CreateSnapshotResponse");
  return {
    snapshot: fromWireSnapshotInfo(d["snapshot"]),
    durationMs: Number(d["duration_ms"] ?? 0),
  };
}

export interface DeleteSnapshotResult {
  readonly snapshotId: string;
  readonly deleted: boolean;
}

export function fromWireDeleteSnapshotResult(raw: unknown): DeleteSnapshotResult {
  const d = asRecord(raw, "DeleteSnapshotResponse");
  return {
    snapshotId: String(d["snapshot_id"] ?? ""),
    deleted: Boolean(d["deleted"] ?? false),
  };
}

export interface OciRuntimeConfig {
  readonly env: Record<string, string>;
  readonly workingDir?: string;
  readonly user?: string;
  readonly entrypoint: string[];
  readonly cmd: string[];
  readonly labels: Record<string, string>;
  readonly architecture?: string;
  readonly os?: string;
}

export function fromWireOciRuntimeConfig(raw: unknown): OciRuntimeConfig {
  const d = asRecord(raw, "OciRuntimeConfig");
  const rawEnv = d["env"];
  let parsedEnv: Record<string, string> = {};
  if (Array.isArray(rawEnv)) {
    for (const entry of rawEnv) {
      const str = String(entry);
      const idx = str.indexOf("=");
      if (idx > 0) {
        parsedEnv[str.slice(0, idx)] = str.slice(idx + 1);
      } else if (idx === -1 && str.length > 0) {
        parsedEnv[str] = "";
      }
    }
  } else {
    parsedEnv = asStringRecord(rawEnv);
  }
  return {
    env: parsedEnv,
    ...(typeof d["working_dir"] === "string" ? { workingDir: d["working_dir"] } : {}),
    ...(typeof d["user"] === "string" ? { user: d["user"] } : {}),
    entrypoint: asStringArray(d["entrypoint"]),
    cmd: asStringArray(d["cmd"]),
    labels: asStringRecord(d["labels"]),
    ...(typeof d["architecture"] === "string" ? { architecture: d["architecture"] } : {}),
    ...(typeof d["os"] === "string" ? { os: d["os"] } : {}),
  };
}

export function toWireOciRuntimeConfig(cfg: OciRuntimeConfig): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    env: asStringRecord(cfg.env),
    entrypoint: [...(cfg.entrypoint ?? [])],
    cmd: [...(cfg.cmd ?? [])],
  };
  if (cfg.workingDir !== undefined) {
    payload["working_dir"] = cfg.workingDir;
  }
  if (cfg.user !== undefined) {
    payload["user"] = cfg.user;
  }
  if (cfg.labels && Object.keys(cfg.labels).length > 0) {
    payload["labels"] = asStringRecord(cfg.labels);
  }
  if (cfg.architecture !== undefined) {
    payload["architecture"] = cfg.architecture;
  }
  if (cfg.os !== undefined) {
    payload["os"] = cfg.os;
  }
  return payload;
}

export interface LayerInfo {
  readonly layerId: string;
  readonly kind: LayerKind;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly edgeIds: string[];
  readonly ociConfig?: OciRuntimeConfig;
}

export function fromWireLayerInfo(raw: unknown): LayerInfo {
  const d = asRecord(raw, "LayerInfo");
  const rawOci = d["oci_config"];
  const ociConfig =
    typeof rawOci === "object" && rawOci !== null && !Array.isArray(rawOci)
      ? fromWireOciRuntimeConfig(rawOci)
      : undefined;
  return {
    layerId: String(d["layer_id"] ?? ""),
    kind: normalizeLayerKind(String(d["kind"] ?? LayerKind.WORKSPACE)),
    sizeBytes: Number(d["size_bytes"] ?? 0),
    sha256: String(d["sha256"] ?? ""),
    edgeIds: asStringArray(d["edge_ids"]),
    ...(ociConfig !== undefined ? { ociConfig } : {}),
  };
}

export interface DeleteLayerResult {
  readonly layerId: string;
  readonly deleted: boolean;
  readonly deletedEdges: string[];
}

export function fromWireDeleteLayerResult(raw: unknown): DeleteLayerResult {
  const d = asRecord(raw, "DeleteLayerResponse");
  return {
    layerId: String(d["layer_id"] ?? ""),
    deleted: Boolean(d["deleted"] ?? false),
    deletedEdges: asStringArray(d["deleted_edges"]),
  };
}
