import { randomBytes } from "node:crypto";
import net from "node:net";
import tls from "node:tls";

import {
  InvalidArgumentError,
  TransportError,
  TransportTimeoutError,
  errorFromWire,
} from "../errors.js";
import {
  MAX_HANDSHAKE_BYTES,
  SocketByteReader,
  computeWsAccept,
} from "./pty_frames.js";

function decodeChunkedHttpBody(raw: Buffer): Buffer {
  const parts: Buffer[] = [];
  let pos = 0;
  while (pos < raw.length) {
    const lineEnd = raw.indexOf("\r\n", pos);
    if (lineEnd < 0) {
      break;
    }
    const sizeHex = raw.subarray(pos, lineEnd).toString("ascii").split(";")[0]?.trim() ?? "";
    const chunkLen = Number.parseInt(sizeHex, 16);
    if (!Number.isFinite(chunkLen) || chunkLen < 0) {
      return raw;
    }
    pos = lineEnd + 2;
    if (chunkLen === 0) {
      break;
    }
    const end = Math.min(raw.length, pos + chunkLen);
    parts.push(raw.subarray(pos, end));
    pos = end + 2;
  }
  return parts.length > 0 ? Buffer.concat(parts) : Buffer.alloc(0);
}

async function readHttpUpgradeHeaders(
  reader: SocketByteReader,
  timeoutMs: number,
  signal?: AbortSignal,
  edgeId?: string,
): Promise<{ statusCode: number; headers: Record<string, string> }> {
  while (true) {
    if (reader.bufferedBytes > MAX_HANDSHAKE_BYTES) {
      throw new TransportError("WebSocket upgrade response headers exceeded 64 KiB", {
        statusCode: 502,
        edgeId,
      });
    }
    const combined = reader.peekBuffer();
    const markerIdx = combined.indexOf("\r\n\r\n");
    if (markerIdx >= 0) {
      const headerBytes = reader.consumeExact(markerIdx + 4);
      const headerText = headerBytes.subarray(0, markerIdx).toString("latin1");
      const lines = headerText.split("\r\n");
      const statusLine = lines[0] ?? "";
      const match = /^HTTP\/\d+\.\d+\s+(\d{3})\b/.exec(statusLine);
      if (!match) {
        throw new TransportError(`malformed HTTP upgrade status line: '${statusLine}'`, {
          statusCode: 502,
          edgeId,
        });
      }
      const statusCode = Number.parseInt(match[1]!, 10);
      const headers: Record<string, string> = {};
      for (let i = 1; i < lines.length; i += 1) {
        const line = lines[i]!;
        const colon = line.indexOf(":");
        if (colon > 0) {
          headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
        }
      }
      return { statusCode, headers };
    }

    if (reader.socketError !== undefined) {
      const err = reader.socketError;
      throw new TransportError(
        `WebSocket upgrade failed: ${err instanceof Error ? err.message : String(err)}`,
        { statusCode: 503, edgeId, cause: err },
      );
    }
    if (reader.isEof) {
      throw new TransportError("connection closed before completing WebSocket upgrade", {
        statusCode: 502,
        edgeId,
      });
    }
    await reader.waitNextEvent(timeoutMs, signal, true, edgeId);
  }
}

async function drainErrorBodyAndThrow(
  reader: SocketByteReader,
  statusCode: number,
  headers: Record<string, string>,
  edgeId?: string,
): Promise<never> {
  const clRaw = headers["content-length"];
  if (clRaw !== undefined && /^\d+$/.test(clRaw)) {
    const contentLen = Number.parseInt(clRaw, 10);
    while (
      reader.bufferedBytes < contentLen &&
      !reader.isEof &&
      reader.socketError === undefined
    ) {
      try {
        await reader.waitNextEvent(2000, undefined, true, edgeId);
      } catch {
        break;
      }
    }
  } else {
    while (!reader.isEof && reader.socketError === undefined && reader.bufferedBytes < 16384) {
      try {
        await reader.waitNextEvent(400, undefined, true, edgeId);
      } catch {
        break;
      }
    }
  }

  let rawBody = reader.consumeExact(reader.bufferedBytes);
  if ((headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked")) {
    rawBody = decodeChunkedHttpBody(rawBody);
  }
  const text = rawBody.toString("utf8");
  let parsedJson: unknown = undefined;
  if (text.trim().length > 0) {
    try {
      parsedJson = JSON.parse(text);
    } catch {
      parsedJson = undefined;
    }
  }

  if (statusCode >= 400) {
    throw errorFromWire(statusCode, parsedJson, text, edgeId);
  }
  throw new TransportError(`expected HTTP 101 Switching Protocols, got ${statusCode}`, {
    statusCode,
    edgeId,
  });
}

export async function openUpgradedSocket(params: {
  endpoint: string;
  wsPathAndQuery: string;
  token: string;
  extraHeaders?: Readonly<Record<string, string>>;
  timeoutMs: number;
  signal?: AbortSignal;
  edgeId?: string;
}): Promise<{ socket: net.Socket; reader: SocketByteReader; headers: Record<string, string> }> {
  let parsed: URL;
  try {
    parsed = new URL(params.endpoint);
  } catch (err) {
    throw new InvalidArgumentError(`invalid endpoint URL '${params.endpoint}'`, { cause: err });
  }

  const proto = parsed.protocol.toLowerCase();
  let useTls = false;
  let defaultPort = 80;
  if (proto === "http:" || proto === "ws:") {
    useTls = false;
    defaultPort = 80;
  } else if (proto === "https:" || proto === "wss:") {
    useTls = true;
    defaultPort = 443;
  } else {
    throw new InvalidArgumentError(`unsupported endpoint protocol '${parsed.protocol}'`);
  }

  const rawHostname = parsed.hostname;
  if (!rawHostname) {
    throw new InvalidArgumentError(`endpoint missing hostname: '${params.endpoint}'`);
  }
  const connectHost =
    rawHostname.startsWith("[") && rawHostname.endsWith("]")
      ? rawHostname.slice(1, -1)
      : rawHostname;
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : defaultPort;
  const hostHeader = parsed.host;
  const basePath = parsed.pathname.replace(/\/+$/, "");
  const fullTarget = `${basePath}${params.wsPathAndQuery}`;

  const secKey = randomBytes(16).toString("base64");
  const expectedAccept = computeWsAccept(secKey);

  const socket = await new Promise<net.Socket>((resolve, reject) => {
    if (params.signal?.aborted) {
      reject(params.signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
      return;
    }

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sock: net.Socket = useTls
      ? tls.connect({
          host: connectHost,
          port,
          servername: net.isIP(connectHost) === 0 ? connectHost : undefined,
        })
      : net.createConnection({ host: connectHost, port });

    const connectEvent = useTls ? "secureConnect" : "connect";
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      params.signal?.removeEventListener("abort", onAbort);
      sock.removeListener(connectEvent, onConnect);
      sock.removeListener("error", onError);
    };
    const onConnect = () => {
      if (settled) return;
      settled = true;
      cleanup();
      sock.setNoDelay(true);
      resolve(sock);
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      sock.destroy();
      reject(
        new TransportError(`GET ${fullTarget} connection failed: ${err.message}`, {
          statusCode: 503,
          edgeId: params.edgeId,
          cause: err,
        }),
      );
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      sock.destroy();
      reject(params.signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };

    sock.once(connectEvent, onConnect);
    sock.once("error", onError);
    params.signal?.addEventListener("abort", onAbort, { once: true });
    if (params.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        sock.destroy();
        reject(
          new TransportTimeoutError(
            `GET ${fullTarget} timed out connecting to ${connectHost}:${port}`,
            { statusCode: 504, edgeId: params.edgeId },
          ),
        );
      }, params.timeoutMs);
    }
  });

  const reader = new SocketByteReader(socket);
  try {
    const reqLines = [
      `GET ${fullTarget} HTTP/1.1`,
      `Host: ${hostHeader}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: {sec}`.replace("{sec}", secKey),
      "Sec-WebSocket-Version: 13",
    ];
    if (params.token.length > 0) {
      reqLines.push(`Authorization: Bearer ${params.token}`);
    }
    if (params.extraHeaders) {
      for (const [k, v] of Object.entries(params.extraHeaders)) {
        reqLines.push(`${k}: ${v}`);
      }
    }
    await new Promise<void>((resolve, reject) => {
      socket.write(`${reqLines.join("\r\n")}\r\n\r\n`, "utf8", (err) => {
        if (err) {
          reject(
            new TransportError(`GET ${fullTarget} failed sending upgrade request: ${err.message}`, {
              statusCode: 503,
              edgeId: params.edgeId,
              cause: err,
            }),
          );
        } else {
          resolve();
        }
      });
    });

    const { statusCode, headers } = await readHttpUpgradeHeaders(
      reader,
      params.timeoutMs,
      params.signal,
      params.edgeId,
    );
    if (statusCode !== 101) {
      await drainErrorBodyAndThrow(reader, statusCode, headers, params.edgeId);
    }

    const acceptHdr = headers["sec-websocket-accept"] ?? "";
    if (acceptHdr !== expectedAccept) {
      throw new TransportError("invalid Sec-WebSocket-Accept header in WebSocket upgrade", {
        statusCode: 502,
        edgeId: params.edgeId,
      });
    }

    return { socket, reader, headers };
  } catch (err) {
    socket.destroy();
    throw err;
  }
}
