import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_HTTP_PROXY_TIMEOUT_MS,
  ROUTES,
} from "../constants.js";
import { InvalidArgumentError } from "../errors.js";
import {
  encodeBase64,
  fromWireBatchFileWriteResult,
  fromWireDownloadTarResult,
  fromWireHttpProxyResult,
  validateTimeoutMs,
  type BatchFileWriteResult,
  type DownloadDirOptions,
  type DownloadTarOptions,
  type DownloadTarResult,
  type HttpProxyRequest,
  type HttpProxyRequestOptions,
  type HttpProxyResult,
  type RequestOptions,
  type UploadTarOptions,
} from "../models.js";
import { packTarSource, safeExtractTarBytes, type TarSource } from "../tar.js";
import { fmtSandboxRoute, type SandboxDataOpContext } from "./transport.js";

export async function uploadSandboxTar(
  ctx: SandboxDataOpContext,
  source: TarSource,
  destDirOrOptions: string | UploadTarOptions = "/workspace",
  extraOptions?: RequestOptions,
): Promise<BatchFileWriteResult> {
  const opts: UploadTarOptions =
    typeof destDirOrOptions === "string"
      ? { ...(extraOptions ?? {}), destDir: destDirOrOptions }
      : destDirOrOptions;
  const destDir = opts.destDir ?? "/workspace";
  const timeoutMs =
    opts.timeoutMs !== undefined
      ? validateTimeoutMs(opts.timeoutMs, "timeoutMs")
      : DEFAULT_EXEC_TIMEOUT_MS;

  const archiveBytes = await packTarSource(source);
  const payload: Record<string, unknown> = {
    files: [],
    tar_b64: encodeBase64(archiveBytes),
    dest_dir: destDir,
  };

  const route = fmtSandboxRoute(ROUTES.SANDBOX_FILES_BATCH_WRITE, ctx.id);
  const { data: resp, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    defaultEdgeId: ctx.edgeId,
    signal: opts.signal,
    maxRetries: opts.maxRetries,
  });
  ctx.noteDataOpTelemetry(telemetry);
  return fromWireBatchFileWriteResult(resp);
}

export async function downloadSandboxTarInfo(
  ctx: SandboxDataOpContext,
  sourceDir: string,
  options: RequestOptions = {},
): Promise<DownloadTarResult> {
  if (!sourceDir || sourceDir.trim().length === 0) {
    throw new InvalidArgumentError("sourceDir must not be empty");
  }
  const timeoutMs =
    options.timeoutMs !== undefined
      ? validateTimeoutMs(options.timeoutMs, "timeoutMs")
      : DEFAULT_EXEC_TIMEOUT_MS;

  const route = fmtSandboxRoute(ROUTES.SANDBOX_FILES_DOWNLOAD_TAR, ctx.id);
  const { data: resp, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
    body: { source_dir: sourceDir },
    timeoutMs,
    addTimeoutGrace: true,
    defaultEdgeId: ctx.edgeId,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  ctx.noteDataOpTelemetry(telemetry);
  return fromWireDownloadTarResult(resp);
}

export async function downloadSandboxTar(
  ctx: SandboxDataOpContext,
  sourceDir: string,
  destDirOrOptions?: string | URL | DownloadTarOptions,
  extraOptions?: RequestOptions,
): Promise<Uint8Array> {
  const opts: DownloadTarOptions =
    typeof destDirOrOptions === "string" || destDirOrOptions instanceof URL
      ? { ...(extraOptions ?? {}), destDir: destDirOrOptions }
      : (destDirOrOptions ?? {});

  const res = await downloadSandboxTarInfo(ctx, sourceDir, {
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
    maxRetries: opts.maxRetries,
  });
  const rawBytes = res.tarBytes();
  if (opts.destDir !== undefined) {
    await safeExtractTarBytes(rawBytes, opts.destDir);
  }
  return rawBytes;
}

export async function downloadSandboxDir(
  ctx: SandboxDataOpContext,
  sourceDir: string,
  destDir: string | URL,
  options: DownloadDirOptions = {},
): Promise<DownloadTarResult> {
  const res = await downloadSandboxTarInfo(ctx, sourceDir, options);
  await safeExtractTarBytes(res.tarBytes(), destDir);
  return res;
}

export async function proxySandboxHttp(
  ctx: SandboxDataOpContext,
  methodOrReq: string | HttpProxyRequest,
  url?: string,
  options?: HttpProxyRequestOptions,
): Promise<HttpProxyResult> {
  let req: HttpProxyRequest;
  if (typeof methodOrReq === "string") {
    if (typeof url !== "string" || url.length === 0) {
      throw new InvalidArgumentError("url must be a non-empty string");
    }
    req = { method: methodOrReq, url, ...(options ?? {}) };
  } else {
    req = methodOrReq;
  }

  const timeoutMs = validateTimeoutMs(
    req.timeoutMs ?? DEFAULT_HTTP_PROXY_TIMEOUT_MS,
    "timeoutMs",
  );
  const payload: Record<string, unknown> = {
    method: req.method.toUpperCase(),
    url: req.url,
    headers: { ...(req.headers ?? {}) },
    timeout_ms: timeoutMs,
  };
  if (req.body !== undefined) {
    payload["body_b64"] = encodeBase64(req.body);
  }

  const route = fmtSandboxRoute(ROUTES.SANDBOX_HTTP_PROXY, ctx.id);
  const resp = await ctx.transport.requestJson("POST", route, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    defaultEdgeId: ctx.edgeId,
    signal: req.signal,
    maxRetries: req.maxRetries,
  });
  ctx.noteActiveDataOp();
  return fromWireHttpProxyResult(resp);
}
