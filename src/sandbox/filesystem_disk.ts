import { mkdir, open } from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_FILE_READ_CHUNK_BYTES,
  DEFAULT_FILE_WRITE_CHUNK_BYTES,
} from "../constants.js";
import {
  validatePositiveInt,
  type DownloadFilePathOptions,
  type FileReadResult,
  type FileWriteResult,
  type ReadFileOptions,
  type UploadFilePathOptions,
  type WriteFileOptions,
} from "../models.js";
import { toFsPath, type SandboxDataOpContext } from "./transport.js";

export async function uploadLocalFilePathWithWriter(
  ctx: SandboxDataOpContext,
  writeFn: (
    ctx: SandboxDataOpContext,
    filePath: string,
    data: Uint8Array | string,
    options?: WriteFileOptions,
  ) => Promise<FileWriteResult>,
  localPath: string | URL,
  remotePath: string,
  options: UploadFilePathOptions = {},
): Promise<FileWriteResult> {
  const chunkSize = validatePositiveInt(
    options.chunkSize ?? DEFAULT_FILE_WRITE_CHUNK_BYTES,
    "chunkSize",
  );
  const fsPath = toFsPath(localPath);
  const fh = await open(fsPath, "r");
  const buffer = Buffer.allocUnsafe(chunkSize);
  let totalWritten = 0;
  let lastPath = remotePath;
  let chunkIndex = 0;

  try {
    while (true) {
      const { bytesRead } = await fh.read(buffer, 0, chunkSize, null);
      if (bytesRead === 0) {
        if (chunkIndex === 0) {
          const res = await writeFn(ctx, remotePath, new Uint8Array(0), {
            mode: options.mode,
            createDirs: options.createDirs,
            append: false,
            chunkSize,
            timeoutMs: options.timeoutMs,
            signal: options.signal,
            maxRetries: options.maxRetries,
          });
          lastPath = res.path;
          totalWritten += res.bytesWritten;
        }
        break;
      }
      const chunk = new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
      const res = await writeFn(ctx, remotePath, chunk, {
        mode: options.mode,
        createDirs: options.createDirs,
        append: chunkIndex > 0,
        chunkSize,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        maxRetries: options.maxRetries,
      });
      lastPath = res.path;
      totalWritten += res.bytesWritten;
      chunkIndex += 1;
    }
  } finally {
    await fh.close();
  }

  return { path: lastPath, bytesWritten: totalWritten };
}

export async function downloadRemoteFilePathWithReader(
  ctx: SandboxDataOpContext,
  readInfoFn: (
    ctx: SandboxDataOpContext,
    filePath: string,
    options?: ReadFileOptions,
  ) => Promise<FileReadResult>,
  remotePath: string,
  localPath: string | URL,
  options: DownloadFilePathOptions = {},
): Promise<number> {
  const chunkSize = validatePositiveInt(
    options.chunkSize ?? DEFAULT_FILE_READ_CHUNK_BYTES,
    "chunkSize",
  );

  let res = await readInfoFn(ctx, remotePath, {
    maxBytes: chunkSize,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });

  const dstPath = toFsPath(localPath);
  await mkdir(path.dirname(path.resolve(dstPath)), { recursive: true });
  const fh = await open(dstPath, "w");
  let totalBytes = 0;
  let cursor = 0;

  try {
    while (true) {
      if (res.data.length > 0) {
        await fh.write(res.data, 0, res.data.length);
        totalBytes += res.data.length;
        cursor += res.data.length;
      }
      if (!res.truncated || res.data.length === 0) {
        break;
      }
      res = await readInfoFn(ctx, remotePath, {
        offset: cursor,
        maxBytes: chunkSize,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        maxRetries: options.maxRetries,
      });
    }
  } finally {
    await fh.close();
  }

  return totalBytes;
}
