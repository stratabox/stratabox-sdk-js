import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_FILE_READ_CHUNK_BYTES,
  DEFAULT_FILE_WRITE_CHUNK_BYTES,
  ROUTES,
} from "../constants.js";
import {
  encodeBase64,
  fromWireBatchFileWriteResult,
  fromWireFileDeleteResult,
  fromWireFileListResult,
  fromWireFileReadResult,
  fromWireFileStatResult,
  fromWireFileWriteResult,
  fromWireModifiedFileEntry,
  validateNonNegativeInt,
  validatePositiveInt,
  validateTimeoutMs,
  type BatchFileEntry,
  type BatchFileWriteResult,
  type BatchFilesInput,
  type DeleteFileOptions,
  type DownloadFilePathOptions,
  type FileDeleteResult,
  type FileListResult,
  type FileReadResult,
  type FileStatResult,
  type FileWriteResult,
  type ModifiedFileEntry,
  type ReadFileOptions,
  type RequestOptions,
  type UploadFilePathOptions,
  type WriteFileOptions,
  type WriteFilesOptions,
} from "../models.js";
import {
  downloadRemoteFilePathWithReader,
  uploadLocalFilePathWithWriter,
} from "./filesystem_disk.js";
import { fmtSandboxRoute, type SandboxDataOpContext } from "./transport.js";

export {
  downloadSandboxDir,
  downloadSandboxTar,
  downloadSandboxTarInfo,
  proxySandboxHttp,
  uploadSandboxTar,
} from "./archive_http.js";

export async function readSandboxFileInfo(
  ctx: SandboxDataOpContext,
  filePath: string,
  options: ReadFileOptions = {},
): Promise<FileReadResult> {
  const payload: Record<string, unknown> = { path: filePath };
  if (options.offset !== undefined) {
    payload["offset"] = validateNonNegativeInt(options.offset, "offset");
  }
  if (options.maxBytes !== undefined) {
    payload["max_bytes"] = validateNonNegativeInt(options.maxBytes, "maxBytes");
  }

  const route = fmtSandboxRoute(ROUTES.SANDBOX_FILE_READ, ctx.id);
  const { data, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
    body: payload,
    timeoutMs: options.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  ctx.noteDataOpTelemetry(telemetry);
  return fromWireFileReadResult(data);
}

export async function readSandboxFile(
  ctx: SandboxDataOpContext,
  filePath: string,
  options: ReadFileOptions = {},
): Promise<Uint8Array> {
  const chunkSize = validatePositiveInt(
    options.chunkSize ?? DEFAULT_FILE_READ_CHUNK_BYTES,
    "chunkSize",
  );
  const initialOffset =
    options.offset !== undefined
      ? validateNonNegativeInt(options.offset, "offset")
      : undefined;
  const maxBytes =
    options.maxBytes !== undefined
      ? validateNonNegativeInt(options.maxBytes, "maxBytes")
      : undefined;
  if (maxBytes === 0) {
    return new Uint8Array(0);
  }

  let cursor = initialOffset ?? 0;
  const chunks: Uint8Array[] = [];
  let totalRead = 0;

  while (true) {
    let reqMax: number;
    if (maxBytes !== undefined) {
      const remaining = maxBytes - totalRead;
      if (remaining <= 0) {
        break;
      }
      reqMax = Math.min(remaining, chunkSize);
    } else {
      reqMax = chunkSize;
    }

    const reqOffset = cursor > 0 || initialOffset !== undefined ? cursor : undefined;
    const res = await readSandboxFileInfo(ctx, filePath, {
      offset: reqOffset,
      maxBytes: reqMax,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      maxRetries: options.maxRetries,
    });

    if (res.data.length > 0) {
      chunks.push(res.data);
      totalRead += res.data.length;
      cursor += res.data.length;
    }

    if (maxBytes !== undefined && totalRead >= maxBytes) {
      break;
    }
    if (!res.truncated || res.data.length === 0) {
      break;
    }
  }

  if (chunks.length === 0) {
    return new Uint8Array(0);
  }
  if (chunks.length === 1) {
    return chunks[0]!;
  }
  const merged = new Uint8Array(totalRead);
  let writeOffset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, writeOffset);
    writeOffset += chunk.length;
  }
  return merged;
}

export async function writeSandboxFile(
  ctx: SandboxDataOpContext,
  filePath: string,
  data: Uint8Array | string,
  options: WriteFileOptions = {},
): Promise<FileWriteResult> {
  const chunkSize = validatePositiveInt(
    options.chunkSize ?? DEFAULT_FILE_WRITE_CHUNK_BYTES,
    "chunkSize",
  );
  const mode =
    options.mode !== undefined ? validateNonNegativeInt(options.mode, "mode") : undefined;
  const createDirs = Boolean(options.createDirs ?? true);
  const append = Boolean(options.append ?? false);
  const raw =
    typeof data === "string"
      ? Buffer.from(data, "utf8")
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

  const route = fmtSandboxRoute(ROUTES.SANDBOX_FILE_WRITE, ctx.id);

  if (raw.length <= chunkSize) {
    const payload: Record<string, unknown> = {
      path: filePath,
      content_b64: encodeBase64(raw),
      create_dirs: createDirs,
      append,
    };
    if (mode !== undefined) {
      payload["mode"] = mode;
    }
    const { data: resp, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
      body: payload,
      timeoutMs: options.timeoutMs,
      addTimeoutGrace: options.timeoutMs !== undefined,
      defaultEdgeId: ctx.edgeId,
      signal: options.signal,
      maxRetries: options.maxRetries,
    });
    ctx.noteDataOpTelemetry(telemetry);
    return fromWireFileWriteResult(resp);
  }

  let totalWritten = 0;
  let lastPath = filePath;
  for (let offset = 0; offset < raw.length; offset += chunkSize) {
    const chunk = raw.subarray(offset, Math.min(offset + chunkSize, raw.length));
    const payload: Record<string, unknown> = {
      path: filePath,
      content_b64: encodeBase64(chunk),
      create_dirs: createDirs,
      append: offset === 0 ? append : true,
    };
    if (mode !== undefined) {
      payload["mode"] = mode;
    }
    const { data: resp, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
      body: payload,
      timeoutMs: options.timeoutMs,
      addTimeoutGrace: options.timeoutMs !== undefined,
      defaultEdgeId: ctx.edgeId,
      signal: options.signal,
      maxRetries: options.maxRetries,
    });
    ctx.noteDataOpTelemetry(telemetry);
    const res = fromWireFileWriteResult(resp);
    lastPath = res.path;
    totalWritten += res.bytesWritten;
  }

  return { path: lastPath, bytesWritten: totalWritten };
}

export async function uploadLocalFilePath(
  ctx: SandboxDataOpContext,
  localPath: string | URL,
  remotePath: string,
  options: UploadFilePathOptions = {},
): Promise<FileWriteResult> {
  return uploadLocalFilePathWithWriter(ctx, writeSandboxFile, localPath, remotePath, options);
}

export async function downloadRemoteFilePath(
  ctx: SandboxDataOpContext,
  remotePath: string,
  localPath: string | URL,
  options: DownloadFilePathOptions = {},
): Promise<number> {
  return downloadRemoteFilePathWithReader(ctx, readSandboxFileInfo, remotePath, localPath, options);
}

export async function writeSandboxFilesBatch(
  ctx: SandboxDataOpContext,
  files: BatchFilesInput,
  options: WriteFilesOptions = {},
): Promise<BatchFileWriteResult> {
  const defaultCreateDirs = Boolean(options.createDirs ?? true);
  const defaultMode =
    options.mode !== undefined ? validateNonNegativeInt(options.mode, "mode") : undefined;

  const entries: Record<string, unknown>[] = [];
  if (Array.isArray(files)) {
    for (const item of files as readonly BatchFileEntry[]) {
      const entry: Record<string, unknown> = {
        path: item.path,
        content_b64: encodeBase64(item.content),
        create_dirs: Boolean(item.createDirs ?? defaultCreateDirs),
        ...(item.append !== undefined ? { append: Boolean(item.append) } : {}),
      };
      const itemMode =
        item.mode !== undefined ? validateNonNegativeInt(item.mode, "mode") : defaultMode;
      if (itemMode !== undefined) {
        entry["mode"] = itemMode;
      }
      entries.push(entry);
    }
  } else if (files instanceof Map) {
    for (const [filePath, content] of files.entries()) {
      const entry: Record<string, unknown> = {
        path: filePath,
        content_b64: encodeBase64(content),
        create_dirs: defaultCreateDirs,
      };
      if (defaultMode !== undefined) {
        entry["mode"] = defaultMode;
      }
      entries.push(entry);
    }
  } else {
    for (const [filePath, content] of Object.entries(files)) {
      const entry: Record<string, unknown> = {
        path: filePath,
        content_b64: encodeBase64(content),
        create_dirs: defaultCreateDirs,
      };
      if (defaultMode !== undefined) {
        entry["mode"] = defaultMode;
      }
      entries.push(entry);
    }
  }

  const timeoutMs =
    options.timeoutMs !== undefined
      ? validateTimeoutMs(options.timeoutMs, "timeoutMs")
      : DEFAULT_EXEC_TIMEOUT_MS;

  const route = fmtSandboxRoute(ROUTES.SANDBOX_FILES_BATCH_WRITE, ctx.id);
  const { data: resp, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
    body: { files: entries },
    timeoutMs,
    addTimeoutGrace: true,
    defaultEdgeId: ctx.edgeId,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  ctx.noteDataOpTelemetry(telemetry);
  return fromWireBatchFileWriteResult(resp);
}

export async function listSandboxFiles(
  ctx: SandboxDataOpContext,
  dirPath: string,
  options?: RequestOptions,
): Promise<FileListResult> {
  const route = fmtSandboxRoute(ROUTES.SANDBOX_FILE_LIST, ctx.id);
  const { data: resp, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
    body: { path: dirPath },
    timeoutMs: options?.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  ctx.noteDataOpTelemetry(telemetry);
  return fromWireFileListResult(resp);
}

export async function statSandboxFile(
  ctx: SandboxDataOpContext,
  filePath: string,
  options?: RequestOptions,
): Promise<FileStatResult> {
  const route = fmtSandboxRoute(ROUTES.SANDBOX_FILE_STAT, ctx.id);
  const { data: resp, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
    body: { path: filePath },
    timeoutMs: options?.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  ctx.noteDataOpTelemetry(telemetry);
  return fromWireFileStatResult(resp);
}

export async function deleteSandboxFile(
  ctx: SandboxDataOpContext,
  filePath: string,
  recursiveOrOptions: boolean | DeleteFileOptions = false,
): Promise<FileDeleteResult> {
  const opts: DeleteFileOptions =
    typeof recursiveOrOptions === "boolean"
      ? { recursive: recursiveOrOptions }
      : recursiveOrOptions;
  const route = fmtSandboxRoute(ROUTES.SANDBOX_FILE_DELETE, ctx.id);
  const { data: resp, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
    body: { path: filePath, recursive: Boolean(opts.recursive ?? false) },
    timeoutMs: opts.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: opts.signal,
    maxRetries: opts.maxRetries,
  });
  ctx.noteDataOpTelemetry(telemetry);
  return fromWireFileDeleteResult(resp);
}

export async function listSandboxModifiedFiles(
  ctx: SandboxDataOpContext,
  options?: RequestOptions,
): Promise<ModifiedFileEntry[]> {
  const timeoutMs =
    options?.timeoutMs !== undefined
      ? validateTimeoutMs(options.timeoutMs, "timeoutMs")
      : DEFAULT_EXEC_TIMEOUT_MS;
  const route = fmtSandboxRoute(ROUTES.SANDBOX_DIFF_FILES, ctx.id);
  const { data: resp, telemetry } = await ctx.requestJsonWithMeta("GET", route, {
    timeoutMs,
    addTimeoutGrace: true,
    defaultEdgeId: ctx.edgeId,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  ctx.noteDataOpTelemetry(telemetry);
  const record =
    typeof resp === "object" && resp !== null ? (resp as Record<string, unknown>) : {};
  const files = Array.isArray(record["files"]) ? record["files"] : [];
  return files.map((item) => fromWireModifiedFileEntry(item));
}
