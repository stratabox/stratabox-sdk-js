import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_CREATE_TIMEOUT_MS,
  DEFAULT_LAYER_TRANSFER_TIMEOUT_MS,
  ROUTES,
} from "../constants.js";
import { InvalidArgumentError, NotFoundError } from "../errors.js";
import {
  LayerKind,
  LayerUploadFormat,
  encodeBase64,
  fromWireDeleteLayerResult,
  fromWireLayerInfo,
  normalizeLayerKind,
  normalizeLayerUploadFormat,
  validateTimeoutMs,
  type DeleteLayerResult,
  type ImportOciLayerOptions,
  type LayerInfo,
  type ListLayersFilter,
  type RequestOptions,
  type UploadLayerOptions,
  type UploadLayerStreamOptions,
} from "../models.js";
import { packTarSource, type TarSource } from "../tar.js";
import {
  asyncIterableToWebStream,
  isAsyncIterable,
  isSyncIterable,
  syncIterableToWebStream,
  type HttpTransportCore,
  type LayerStreamSource,
} from "./http.js";

function encodeLayerIdPath(layerId: string): string {
  const clean = layerId.trim().replace(/^\/+/, "");
  if (clean.length === 0) {
    throw new InvalidArgumentError("layerId must not be empty");
  }
  return clean
    .split("/")
    .map((segment) =>
      segment
        .split(":")
        .map((part) => encodeURIComponent(part))
        .join(":"),
    )
    .join("/");
}

export async function listLayersRpc(
  core: HttpTransportCore,
  filter: ListLayersFilter = {},
  options?: RequestOptions,
): Promise<LayerInfo[]> {
  const query: Record<string, string> = {};
  if (filter.kind !== undefined) {
    query["kind"] = normalizeLayerKind(filter.kind);
  }
  if (filter.prefix !== undefined) {
    query["prefix"] = filter.prefix;
  }
  const data = await core.requestJson("GET", ROUTES.LAYERS, {
    query,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  const record =
    typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  const layers = Array.isArray(record["layers"]) ? record["layers"] : [];
  return layers.map((item) => fromWireLayerInfo(item));
}

export async function getLayerRpc(
  core: HttpTransportCore,
  layerId: string,
  options?: RequestOptions,
): Promise<LayerInfo> {
  const path = ROUTES.LAYER_BY_ID.replace("{id}", encodeLayerIdPath(layerId));
  const data = await core.requestJson("GET", path, {
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireLayerInfo(data);
}

export async function layerExistsRpc(
  core: HttpTransportCore,
  layerId: string,
  options?: RequestOptions,
): Promise<boolean> {
  const path = ROUTES.LAYER_BY_ID.replace("{id}", encodeLayerIdPath(layerId));
  try {
    await core.requestJson("HEAD", path, {
      timeoutMs: options?.timeoutMs,
      signal: options?.signal,
      maxRetries: options?.maxRetries,
    });
    return true;
  } catch (err) {
    if (err instanceof NotFoundError) {
      return false;
    }
    throw err;
  }
}

export async function deleteLayerRpc(
  core: HttpTransportCore,
  layerId: string,
  options?: RequestOptions,
): Promise<DeleteLayerResult> {
  const path = ROUTES.LAYER_BY_ID.replace("{id}", encodeLayerIdPath(layerId));
  const data = await core.requestJson("DELETE", path, {
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  return fromWireDeleteLayerResult(data);
}

export async function uploadLayerRpc(
  core: HttpTransportCore,
  layerId: string,
  source: TarSource,
  options: UploadLayerOptions = {},
): Promise<LayerInfo> {
  if (!layerId || layerId.trim().length === 0) {
    throw new InvalidArgumentError("layerId must not be empty");
  }
  const timeoutMs = validateTimeoutMs(
    options.timeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS,
    "timeoutMs",
  );
  const kind = normalizeLayerKind(options.kind ?? LayerKind.WORKSPACE);
  const archiveBytes = await packTarSource(source);
  const payload: Record<string, unknown> = {
    layer_id: layerId,
    kind,
    archive_b64: encodeBase64(archiveBytes),
    overwrite: Boolean(options.overwrite ?? true),
  };

  const data = await core.requestJson("POST", ROUTES.LAYERS, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  return fromWireLayerInfo(data);
}

export async function importOciLayerRpc(
  core: HttpTransportCore,
  layerId: string,
  source: string | URL,
  options: ImportOciLayerOptions = {},
): Promise<LayerInfo> {
  if (!layerId || layerId.trim().length === 0) {
    throw new InvalidArgumentError("layerId must not be empty");
  }
  const sourceStr = (source instanceof URL ? fileURLToPath(source) : String(source)).trim();
  if (sourceStr.length === 0) {
    throw new InvalidArgumentError("source must not be empty");
  }
  const timeoutMs = validateTimeoutMs(
    options.timeoutMs ?? DEFAULT_LAYER_TRANSFER_TIMEOUT_MS,
    "timeoutMs",
  );

  const payload: Record<string, unknown> = {
    layer_id: layerId,
    source: sourceStr,
    multi_device: Boolean(options.multiDevice ?? false),
    overwrite: Boolean(options.overwrite ?? true),
    pull_if_missing: Boolean(options.pullIfMissing ?? true),
  };
  if (options.imageRef !== undefined) {
    payload["image_ref"] = options.imageRef;
  }

  const data = await core.requestJson("POST", ROUTES.LAYERS_IMPORT_OCI, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  return fromWireLayerInfo(data);
}

export async function uploadLayerStreamRpc(
  core: HttpTransportCore,
  layerId: string,
  source: LayerStreamSource,
  options: UploadLayerStreamOptions = {},
): Promise<LayerInfo> {
  if (!layerId || layerId.trim().length === 0) {
    throw new InvalidArgumentError("layerId must not be empty");
  }
  const kind = normalizeLayerKind(options.kind ?? LayerKind.WORKSPACE);
  const format = normalizeLayerUploadFormat(options.format ?? LayerUploadFormat.ROOTFS_TAR);
  const overwrite = Boolean(options.overwrite ?? true);
  const timeoutMs = validateTimeoutMs(
    options.timeoutMs ?? DEFAULT_LAYER_TRANSFER_TIMEOUT_MS,
    "timeoutMs",
  );

  const query: Record<string, string> = {
    layer_id: layerId,
    kind,
    format,
    overwrite: overwrite ? "true" : "false",
  };

  if (typeof source === "string" || source instanceof URL) {
    const fsPath = source instanceof URL ? fileURLToPath(source) : source;
    if (fsPath.trim().length === 0) {
      throw new InvalidArgumentError("source file path must not be empty");
    }
    const st = await stat(fsPath);
    if (!st.isFile()) {
      throw new InvalidArgumentError(`uploadLayerStream source path must be a file: ${fsPath}`);
    }
    const data = await core.requestStreamJson("POST", ROUTES.LAYERS_UPLOAD, {
      bodyFactory: () => Readable.toWeb(createReadStream(fsPath)) as ReadableStream<Uint8Array>,
      useDuplex: true,
      query,
      headers: { "Content-Type": "application/octet-stream" },
      timeoutMs,
      addTimeoutGrace: true,
      maxRetries: options.maxRetries,
      signal: options.signal,
    });
    return fromWireLayerInfo(data);
  }

  if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
    const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
    const data = await core.requestStreamJson("POST", ROUTES.LAYERS_UPLOAD, {
      bodyFactory: () => bytes,
      useDuplex: false,
      query,
      headers: { "Content-Type": "application/octet-stream" },
      timeoutMs,
      addTimeoutGrace: true,
      maxRetries: options.maxRetries,
      signal: options.signal,
    });
    return fromWireLayerInfo(data);
  }

  let webStream: ReadableStream<Uint8Array>;
  if (typeof ReadableStream !== "undefined" && source instanceof ReadableStream) {
    webStream = source;
  } else if (isAsyncIterable(source)) {
    webStream = asyncIterableToWebStream(source);
  } else if (isSyncIterable(source)) {
    webStream = syncIterableToWebStream(source);
  } else {
    throw new InvalidArgumentError(
      "source must be a file path, URL, Uint8Array, ArrayBuffer, ReadableStream, AsyncIterable, or Iterable",
    );
  }

  const data = await core.requestStreamJson("POST", ROUTES.LAYERS_UPLOAD, {
    bodyFactory: () => webStream,
    useDuplex: true,
    query,
    headers: { "Content-Type": "application/octet-stream" },
    timeoutMs,
    addTimeoutGrace: true,
    maxRetries: 0,
    signal: options.signal,
  });
  return fromWireLayerInfo(data);
}
