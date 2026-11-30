import http from "node:http";

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function sendJson(res, statusCode, body, extraHeaders = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    ...extraHeaders,
  });
  res.end(payload);
}

export async function withMockServer(handler, fn) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const rawBody =
        req.method === "GET" || req.method === "HEAD"
          ? Buffer.alloc(0)
          : await readRawBody(req);
      const body = rawBody.length > 0 ? JSON.parse(rawBody.toString("utf8")) : undefined;
      await handler({ req, res, url, method: req.method ?? "GET", body, rawBody });
    } catch (err) {
      sendJson(res, 500, { code: "INTERNAL", message: String(err) });
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const endpoint = `http://127.0.0.1:${addr.port}`;
  try {
    return await fn(endpoint);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

export async function withRawMockServer(handler, fn) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const rawBody =
        req.method === "GET" || req.method === "HEAD"
          ? Buffer.alloc(0)
          : await readRawBody(req);
      let jsonBody;
      if (
        rawBody.length > 0 &&
        String(req.headers["content-type"] ?? "").includes("application/json")
      ) {
        jsonBody = JSON.parse(rawBody.toString("utf8"));
      }
      await handler({ req, res, url, method: req.method ?? "GET", rawBody, body: jsonBody });
    } catch (err) {
      sendJson(res, 500, { code: "INTERNAL", message: String(err) });
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const endpoint = `http://127.0.0.1:${addr.port}`;
  try {
    return await fn(endpoint);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

export function makeSandboxWire(overrides = {}) {
  return {
    sandbox_id: "stratabox-edge-01-ctr-abc123def456",
    edge_id: "edge-01",
    backend: "container",
    state: "RUNNING",
    project_id: "root",
    task_id: "task-1",
    qos_class: "BE",
    memory_limit_mb: 512,
    cpu_cores_limit: 2,
    ttl_running_stop: 300,
    ttl_max_lifetime: 14400,
    init_user: "root",
    base_layer: "base:default",
    workspace_layers: [],
    toolkit_layers: [],
    network_rules: {},
    custom_network_allowlist: [],
    created_at_ms: 1700000000000,
    last_active_at_ms: 1700000001000,
    ...overrides,
  };
}

/** Build a raw 512-byte POSIX USTAR tar block with arbitrary fields for archive security tests. */
export function buildRawTar(entries) {
  const blocks = [];
  for (const e of entries) {
    const header = Buffer.alloc(512, 0);
    const data = e.data ? Buffer.from(e.data) : Buffer.alloc(0);
    header.write(e.name, 0, Math.min(100, Buffer.byteLength(e.name)), "utf8");
    header.write((e.mode ?? 0o644).toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156);
    header[156] = (e.typeflag ?? "0").charCodeAt(0);
    if (e.linkname) {
      header.write(e.linkname, 157, Math.min(100, Buffer.byteLength(e.linkname)), "utf8");
    }
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(sum.toString(8).padStart(6, "0"), 148, 6, "ascii");
    header[154] = 0;
    header[155] = 0x20;
    blocks.push(header);
    if (data.length > 0) {
      blocks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return new Uint8Array(Buffer.concat(blocks));
}

export function buildPaxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  const bodyLen = Buffer.byteLength(body, "utf8");
  let len = bodyLen + 1;
  while (String(len).length + bodyLen !== len) {
    len = String(len).length + bodyLen;
  }
  return `${len}${body}`;
}
