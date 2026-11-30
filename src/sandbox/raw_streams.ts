import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import {
  asyncIterableToWebStream,
  isAsyncIterable,
  isSyncIterable,
  syncIterableToWebStream,
} from "../client/http_helpers.js";
import { HEADER_TRANSFER_TICKET, ROUTES } from "../constants.js";
import { InternalError, InvalidArgumentError, UnauthorizedError } from "../errors.js";
import {
  fromWireFileWriteResult,
  fromWireTransferTicketResult,
  toWireTransferTicketRequest,
  validateNonNegativeInt,
  validateTimeoutMs,
  type CreateTransferTicketOptions,
  type DownloadFileStreamOptions,
  type DownloadTarStreamOptions,
  type FileWriteResult,
  type RawUploadSource,
  type TransferTicketResult,
  type UploadFileStreamOptions,
} from "../models.js";
import {
  ByteStream,
  RawByteStream,
  withAsyncIterableStream,
  type AsyncRawByteStreamPromise,
} from "./byte_stream.js";
import { fmtSandboxRoute, toFsPath, type SandboxDataOpContext } from "./transport.js";

export { ByteStream, RawByteStream, type AsyncRawByteStreamPromise };

const TICKET_REFRESH_SKEW_MS = 5_000;

export interface TicketCacheBox {
  current?: TransferTicketResult;
}

export async function createSandboxTransferTicket(
  ctx: SandboxDataOpContext,
  ticketCache: TicketCacheBox,
  options: CreateTransferTicketOptions = {},
): Promise<TransferTicketResult> {
  if (options.timeoutMs !== undefined) {
    validateTimeoutMs(options.timeoutMs, "timeoutMs");
  }
  const payload = toWireTransferTicketRequest(options);
  const route = fmtSandboxRoute(ROUTES.SANDBOX_TRANSFER_TICKET, ctx.id);
  const resp = await ctx.transport.requestJson("POST", route, {
    body: payload,
    timeoutMs: options.timeoutMs,
    addTimeoutGrace: options.timeoutMs !== undefined,
    defaultEdgeId: ctx.edgeId,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  const ticket = fromWireTransferTicketResult(resp);
  if (payload["scope"] === undefined || payload["scope"] === "read_write") {
    ticketCache.current = ticket;
  }
  return ticket;
}

async function resolveStreamTarget(
  ctx: SandboxDataOpContext,
  ticketCache: TicketCacheBox,
  controlTemplate: string,
  edgeTemplate: string,
  options: {
    directEdge?: boolean;
    transferTicket?: TransferTicketResult;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<{ baseUrl?: string; route: string; headers: Record<string, string> }> {
  if (options.transferTicket !== undefined) {
    return {
      baseUrl: options.transferTicket.edgeEndpoint,
      route: fmtSandboxRoute(edgeTemplate, ctx.id),
      headers: { [HEADER_TRANSFER_TICKET]: options.transferTicket.ticket },
    };
  }

  if (options.directEdge) {
    let ticket = ticketCache.current;
    if (!ticket || ticket.isExpired({ skewMs: TICKET_REFRESH_SKEW_MS })) {
      ticket = await createSandboxTransferTicket(ctx, ticketCache, {
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      });
    }
    return {
      baseUrl: ticket.edgeEndpoint,
      route: fmtSandboxRoute(edgeTemplate, ctx.id),
      headers: { [HEADER_TRANSFER_TICKET]: ticket.ticket },
    };
  }

  return {
    route: fmtSandboxRoute(controlTemplate, ctx.id),
    headers: {},
  };
}

async function prepareRawUploadBody(source: RawUploadSource): Promise<{
  bodyFactory: () => ReadableStream<Uint8Array> | Uint8Array;
  useDuplex: boolean;
  repeatable: boolean;
}> {
  if (typeof source === "string") {
    const bytes = new Uint8Array(Buffer.from(source, "utf8"));
    return { bodyFactory: () => bytes, useDuplex: false, repeatable: true };
  }
  if (source instanceof Uint8Array) {
    return { bodyFactory: () => source, useDuplex: false, repeatable: true };
  }
  if (source instanceof ArrayBuffer) {
    const view = new Uint8Array(source);
    return { bodyFactory: () => view, useDuplex: false, repeatable: true };
  }
  if (source instanceof URL) {
    const fsPath = toFsPath(source);
    const st = await stat(fsPath);
    if (!st.isFile()) {
      throw new InvalidArgumentError(`uploadFileStream URL must point to a regular file: ${fsPath}`);
    }
    return {
      bodyFactory: () =>
        Readable.toWeb(createReadStream(fsPath)) as unknown as ReadableStream<Uint8Array>,
      useDuplex: true,
      repeatable: true,
    };
  }
  if (typeof ReadableStream !== "undefined" && source instanceof ReadableStream) {
    return { bodyFactory: () => source, useDuplex: true, repeatable: false };
  }
  if (isAsyncIterable(source)) {
    return {
      bodyFactory: () => asyncIterableToWebStream(source),
      useDuplex: true,
      repeatable: false,
    };
  }
  if (isSyncIterable(source)) {
    return {
      bodyFactory: () => syncIterableToWebStream(source),
      useDuplex: true,
      repeatable: false,
    };
  }
  throw new InvalidArgumentError(
    "streamOrBytes must be a ReadableStream, AsyncIterable, Iterable, Uint8Array, ArrayBuffer, string, or file URL",
  );
}

export async function uploadSandboxFileStream(
  ctx: SandboxDataOpContext,
  ticketCache: TicketCacheBox,
  filePath: string,
  streamOrBytes: RawUploadSource,
  options: UploadFileStreamOptions = {},
): Promise<FileWriteResult> {
  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    throw new InvalidArgumentError("path must be a non-empty string");
  }
  if (!ctx.transport.requestStreamJsonWithMeta) {
    throw new InternalError("transport does not support streaming binary uploads");
  }
  if (options.timeoutMs !== undefined) {
    validateTimeoutMs(options.timeoutMs, "timeoutMs");
  }

  const createParentsRaw =
    options.createParents ??
    options.create_parents ??
    options.createDirs ??
    options.create_dirs ??
    true;
  const query: Record<string, string> = {
    path: filePath,
    create_parents: createParentsRaw ? "true" : "false",
  };
  if (options.append) {
    query["append"] = "true";
  }
  if (options.mode !== undefined) {
    query["mode"] = String(validateNonNegativeInt(options.mode, "mode"));
  }

  const prepared = await prepareRawUploadBody(streamOrBytes);
  const directEdge = Boolean(options.directEdge ?? options.direct_edge ?? false);
  const explicitTicket = options.transferTicket ?? options.transfer_ticket;

  const target = await resolveStreamTarget(
    ctx,
    ticketCache,
    ROUTES.SANDBOX_FILE_RAW,
    ROUTES.EDGE_SANDBOX_FILE_RAW,
    {
      directEdge,
      transferTicket: explicitTicket,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    },
  );

  let res: Awaited<ReturnType<NonNullable<SandboxDataOpContext["transport"]["requestStreamJsonWithMeta"]>>>;
  try {
    res = await ctx.transport.requestStreamJsonWithMeta("PUT", target.route, {
      baseUrl: target.baseUrl,
      query,
      headers: {
        "Content-Type": "application/octet-stream",
        ...target.headers,
      },
      bodyFactory: prepared.bodyFactory,
      useDuplex: prepared.useDuplex,
      timeoutMs: options.timeoutMs,
      addTimeoutGrace: options.timeoutMs !== undefined,
      maxRetries: options.maxRetries ?? (prepared.repeatable ? undefined : 0),
      signal: options.signal,
      defaultEdgeId: ctx.edgeId,
    });
  } catch (err) {
    if (err instanceof UnauthorizedError && directEdge && explicitTicket === undefined) {
      ticketCache.current = undefined;
    }
    throw err;
  }

  ctx.noteDataOpTelemetry(res.telemetry);
  return fromWireFileWriteResult(res.data);
}

async function openBinaryDownload(
  ctx: SandboxDataOpContext,
  ticketCache: TicketCacheBox,
  params: {
    controlTemplate: string;
    edgeTemplate: string;
    path: string;
    accept: string;
    offset?: number;
    maxBytes?: number;
    directEdge: boolean;
    transferTicket?: TransferTicketResult;
    timeoutMs?: number;
    maxRetries?: number;
    signal?: AbortSignal;
  },
): Promise<RawByteStream> {
  if (typeof params.path !== "string" || params.path.trim().length === 0) {
    throw new InvalidArgumentError("path must be a non-empty string");
  }
  if (!ctx.transport.requestRawStream) {
    throw new InternalError("transport does not support raw binary stream downloads");
  }
  if (params.timeoutMs !== undefined) {
    validateTimeoutMs(params.timeoutMs, "timeoutMs");
  }

  const query: Record<string, string> = { path: params.path };
  if (params.offset !== undefined) {
    query["offset"] = String(validateNonNegativeInt(params.offset, "offset"));
  }
  if (params.maxBytes !== undefined) {
    query["max_bytes"] = String(validateNonNegativeInt(params.maxBytes, "maxBytes"));
  }

  const target = await resolveStreamTarget(
    ctx,
    ticketCache,
    params.controlTemplate,
    params.edgeTemplate,
    {
      directEdge: params.directEdge,
      transferTicket: params.transferTicket,
      timeoutMs: params.timeoutMs,
      signal: params.signal,
    },
  );

  let rawResp: Awaited<ReturnType<NonNullable<SandboxDataOpContext["transport"]["requestRawStream"]>>>;
  try {
    rawResp = await ctx.transport.requestRawStream("GET", target.route, {
      baseUrl: target.baseUrl,
      query,
      headers: {
        Accept: params.accept,
        "Accept-Encoding": "identity",
        ...target.headers,
      },
      timeoutMs: params.timeoutMs,
      addTimeoutGrace: params.timeoutMs !== undefined,
      maxRetries: params.maxRetries,
      signal: params.signal,
      defaultEdgeId: ctx.edgeId,
    });
  } catch (err) {
    if (
      err instanceof UnauthorizedError &&
      params.directEdge &&
      params.transferTicket === undefined
    ) {
      ticketCache.current = undefined;
    }
    throw err;
  }

  ctx.noteDataOpTelemetry(rawResp.telemetry);
  return new RawByteStream(rawResp);
}

export function downloadSandboxFileStream(
  ctx: SandboxDataOpContext,
  ticketCache: TicketCacheBox,
  filePath: string,
  options: DownloadFileStreamOptions = {},
): AsyncRawByteStreamPromise {
  const directEdge = Boolean(options.directEdge ?? options.direct_edge ?? false);
  const transferTicket = options.transferTicket ?? options.transfer_ticket;
  const maxBytes = options.maxBytes ?? options.max_bytes;
  return withAsyncIterableStream(
    openBinaryDownload(ctx, ticketCache, {
      controlTemplate: ROUTES.SANDBOX_FILE_RAW,
      edgeTemplate: ROUTES.EDGE_SANDBOX_FILE_RAW,
      path: filePath,
      accept: "application/octet-stream",
      offset: options.offset,
      maxBytes,
      directEdge,
      transferTicket,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      signal: options.signal,
    }),
  );
}

export function downloadSandboxTarStream(
  ctx: SandboxDataOpContext,
  ticketCache: TicketCacheBox,
  dirPath: string,
  options: DownloadTarStreamOptions = {},
): AsyncRawByteStreamPromise {
  const directEdge = Boolean(options.directEdge ?? options.direct_edge ?? false);
  const transferTicket = options.transferTicket ?? options.transfer_ticket;
  return withAsyncIterableStream(
    openBinaryDownload(ctx, ticketCache, {
      controlTemplate: ROUTES.SANDBOX_TAR_STREAM,
      edgeTemplate: ROUTES.EDGE_SANDBOX_TAR_STREAM,
      path: dirPath,
      accept: "application/gzip",
      directEdge,
      transferTicket,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      signal: options.signal,
    }),
  );
}
