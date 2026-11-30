import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, test } from "node:test";

import {
  ApiError,
  BackendKind,
  ForkSandboxGroup,
  ForbiddenError,
  GpuMode,
  HEADER_AUTO_RESUMED,
  HEADER_TRANSFER_TICKET,
  InvalidArgumentError,
  NotFoundError,
  PtySession,
  RawByteStream,
  Sandbox,
  SandboxGroup,
  SandboxState,
  SnapshotRestoreMode,
  StrataBoxClient,
  UnauthorizedError,
  createTransferTicketObject,
  formatPreviewUrl,
  packEntriesToTarGz,
  parseTarArchive,
} from "../dist/esm/index.js";
import { makeSandboxWire, sendJson, withRawMockServer } from "./helpers/mock_server.mjs";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeServerWsFrame(opcode, payload, fin = true) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const b0 = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  const len = buf.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.from([b0, len]);
  } else if (len <= 65535) {
    hdr = Buffer.allocUnsafe(4);
    hdr[0] = b0;
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
  } else {
    hdr = Buffer.allocUnsafe(10);
    hdr[0] = b0;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([hdr, buf]);
}

function createServerByteReader(socket) {
  let buf = Buffer.alloc(0);
  let eof = false;
  let waiter = null;
  socket.on("data", (c) => {
    buf = Buffer.concat([buf, c]);
    if (waiter) {
      const fn = waiter;
      waiter = null;
      fn();
    }
  });
  socket.on("end", () => {
    eof = true;
    if (waiter) {
      const fn = waiter;
      waiter = null;
      fn();
    }
  });
  socket.on("close", () => {
    eof = true;
    if (waiter) {
      const fn = waiter;
      waiter = null;
      fn();
    }
  });
  return {
    async readExact(n) {
      while (buf.length < n) {
        if (eof) return null;
        await new Promise((resolve) => {
          waiter = resolve;
        });
      }
      const out = buf.subarray(0, n);
      buf = buf.subarray(n);
      return out;
    },
    async readHttpHeaders() {
      while (!buf.includes("\r\n\r\n")) {
        if (eof) return null;
        await new Promise((resolve) => {
          waiter = resolve;
        });
      }
      const idx = buf.indexOf("\r\n\r\n");
      const raw = buf.subarray(0, idx).toString("latin1");
      buf = buf.subarray(idx + 4);
      return raw;
    },
  };
}

async function readMaskedClientFrame(reader) {
  const hdr = await reader.readExact(2);
  if (!hdr) return null;
  const b0 = hdr[0];
  const b1 = hdr[1];
  assert.equal(Boolean(b0 & 0x80), true, "client frame must set FIN=1");
  assert.equal(Boolean(b1 & 0x80), true, "RFC 6455 requires client frames to be masked");
  const opcode = b0 & 0x0f;
  let len = b1 & 0x7f;
  if (len === 126) {
    const ext = await reader.readExact(2);
    if (!ext) return null;
    len = ext.readUInt16BE(0);
  } else if (len === 127) {
    const ext = await reader.readExact(8);
    if (!ext) return null;
    len = Number(ext.readBigUInt64BE(0));
  }
  const mask = await reader.readExact(4);
  if (!mask) return null;
  const raw = len > 0 ? await reader.readExact(len) : Buffer.alloc(0);
  if (!raw) return null;
  const payload = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    payload[i] = raw[i] ^ mask[i & 3];
  }
  return { opcode, payload };
}

describe("Parallel Universe Fork (sandbox.fork & client.forkSandbox)", () => {
  test("forks 8 clones into ForkSandboxGroup with array indexing, batch ops, restore_mode, and wire validation", async () => {
    const recordedForks = [];
    const stoppedIds = new Set();

    await withRawMockServer(
      async ({ res, url, method, body }) => {
        const p = url.pathname;
        if (method === "POST" && p === "/v1/sandboxes") {
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: "stratabox-edge-01-uvm-parent001",
              edge_id: "edge-01",
              backend: "microvm",
              state: "PAUSED",
            }),
          );
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-01-uvm-parent001/fork") {
          recordedForks.push(body);
          const count = body.count;
          const clones = Array.from({ length: count }, (_, idx) =>
            makeSandboxWire({
              sandbox_id: `stratabox-edge-01-uvm-clone${String(idx).padStart(3, "0")}`,
              edge_id: "edge-01",
              backend: "microvm",
              state: "RUNNING",
              restore_mode:
                body.restore_mode === "auto"
                  ? idx % 2 === 0
                    ? "uffd"
                    : "file"
                  : body.restore_mode,
            }),
          );
          return sendJson(res, 200, {
            parent_id: "stratabox-edge-01-uvm-parent001",
            snapshot_id: `snap-fork-${recordedForks.length}`,
            sandboxes: clones,
            duration_ms: 42,
          });
        }
        if (method === "POST" && p.endsWith("/exec")) {
          const sbxId = p.split("/")[3];
          return sendJson(res, 200, {
            exit_code: 0,
            stdout: `ok:${sbxId}\n`,
            stderr: "",
            truncated: false,
            duration_ms: 3,
          });
        }
        if (method === "DELETE" && p.startsWith("/v1/sandboxes/")) {
          const sbxId = p.split("/")[3];
          stoppedIds.add(sbxId);
          return sendJson(res, 200, { sandbox_id: sbxId, state: "STOPPED" });
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: p });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint });
        const parent = await client.runMicroVm({ taskId: "mcts-root" });
        assert.equal(parent.state, SandboxState.PAUSED);

        const clones = await parent.fork(8);
        assert.equal(parent.state, SandboxState.RUNNING);
        assert.ok(Array.isArray(clones));
        assert.ok(clones instanceof SandboxGroup);
        assert.ok(clones instanceof ForkSandboxGroup);
        assert.equal(clones.length, 8);
        assert.equal(clones.sandboxes.length, 8);
        assert.equal(clones.parentId, parent.id);
        assert.equal(clones.parent_id, parent.id);
        assert.equal(clones.snapshotId, "snap-fork-1");
        assert.equal(clones.snapshot_id, "snap-fork-1");
        assert.equal(clones.durationMs, 42);
        assert.equal(clones.duration_ms, 42);
        assert.ok(clones[0] instanceof Sandbox);
        assert.equal(clones[0].info.restoreMode, "uffd");
        assert.equal(clones[0].info.restore_mode, "uffd");
        assert.equal(clones[1].info.restoreMode, "file");
        assert.equal(clones[1].info.restore_mode, "file");

        // Verify optional fields omitted when undefined
        assert.deepEqual(recordedForks[0], { count: 8, restore_mode: "auto" });

        const execResults = await clones.runShellAll("echo rollout", { returnExceptions: false });
        assert.equal(execResults.length, 8);
        assert.match(execResults[7].stdout, /clone007/);
        await clones.stopAll();
        assert.equal(clones.every((c) => c.isStopped), true);

        // Full options + client.forkSandbox + forkRaw
        const scoped = await client.forkSandbox(parent.id, {
          count: 3,
          restoreMode: SnapshotRestoreMode.UFFD,
          ttlSecs: 180,
          autoPauseIdleSecs: 45,
          labels: { exp: "mcts", step: "4" },
        });
        assert.equal(scoped.length, 3);
        assert.equal(scoped.every((c) => c.info.restore_mode === "uffd"), true);
        assert.deepEqual(recordedForks[1], {
          count: 3,
          restore_mode: "uffd",
          ttl_secs: 180,
          auto_pause_idle_secs: 45,
          labels: { exp: "mcts", step: "4" },
        });
        await scoped[Symbol.asyncDispose]();
        assert.equal(stoppedIds.has("stratabox-edge-01-uvm-clone002"), true);

        const rawFork = await parent.forkRaw(2, { restoreMode: "file" });
        assert.equal(rawFork.sandboxes.length, 2);
        assert.equal(rawFork.snapshotId, "snap-fork-3");

        // Strict bounds validation (1 <= count <= 128)
        await assert.rejects(() => parent.fork(0), InvalidArgumentError);
        await assert.rejects(() => parent.fork(129), InvalidArgumentError);
        await assert.rejects(() => parent.fork(2.5), InvalidArgumentError);
        await assert.rejects(
          () => parent.fork({ count: 2, restoreMode: "bad-mode" }),
          InvalidArgumentError,
        );
      },
    );
  });
});

describe("Interactive Full-Duplex WebSocket PTY (PtySession)", () => {
  test("handles coalesced post-101 bytes, Ping->Pong, fragmented continuation frames, binary send, resize/signal/eof, AsyncIterable, and non-101 ApiError decoding", async () => {
    const recordedUpgrades = [];
    const recordedPongs = [];
    const recordedResizes = [];
    const recordedSignals = [];
    let sawEof = false;
    const recordedStdin = [];
    const knownSandboxId = "stratabox-edge-01-uvm-pty0001";

    const server = net.createServer(async (socket) => {
      const reader = createServerByteReader(socket);
      const rawHead = await reader.readHttpHeaders();
      if (!rawHead) {
        socket.destroy();
        return;
      }
      const lines = rawHead.split("\r\n");
      const [method, target] = lines[0].split(" ");
      const headers = {};
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(":");
        if (idx > 0) {
          headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
        }
      }

      if (headers.authorization !== "Bearer secret-pty-token") {
        const errJson = JSON.stringify({ code: "UNAUTHORIZED", message: "bad bearer token" });
        socket.end(
          `HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(errJson)}\r\n\r\n${errJson}`,
        );
        return;
      }

      const parsedUrl = new URL(target, "http://127.0.0.1");
      if (method === "POST" && parsedUrl.pathname === "/v1/sandboxes") {
        const bodyJson = JSON.stringify(
          makeSandboxWire({
            sandbox_id: knownSandboxId,
            edge_id: "edge-01",
            backend: "microvm",
            state: "RUNNING",
          }),
        );
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(bodyJson)}\r\n\r\n${bodyJson}`,
        );
        return;
      }

      if (method === "GET" && parsedUrl.pathname.endsWith("/pty")) {
        const sbxId = decodeURIComponent(parsedUrl.pathname.split("/")[3]);
        if (sbxId === "stratabox-edge-01-uvm-chunked403") {
          const errJson = JSON.stringify({
            code: "FORBIDDEN",
            message: "pty disabled by policy",
            edge_id: "edge-01",
          });
          const hex = Buffer.byteLength(errJson).toString(16);
          socket.end(
            `HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n${hex}\r\n${errJson}\r\n0\r\n\r\n`,
          );
          return;
        }
        if (sbxId !== knownSandboxId) {
          const errJson = JSON.stringify({
            code: "NOT_FOUND",
            message: `sandbox ${sbxId} not found`,
            edge_id: "edge-01",
          });
          socket.end(
            `HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(errJson)}\r\n\r\n${errJson}`,
          );
          return;
        }

        assert.equal(headers.upgrade?.toLowerCase(), "websocket");
        assert.equal(headers["sec-websocket-version"], "13");
        const accept = createHash("sha1")
          .update(`${headers["sec-websocket-key"]}${WS_GUID}`, "ascii")
          .digest("base64");

        recordedUpgrades.push({
          sandboxId: sbxId,
          query: Object.fromEntries(parsedUrl.searchParams.entries()),
        });

        // Coalesce HTTP 101 response + initial binary banner frame in a single TCP write
        const bannerFrame = encodeServerWsFrame(0x2, Buffer.from("banner-ready\n", "utf8"));
        const upgradeHead = Buffer.from(
          `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
          "ascii",
        );
        socket.write(Buffer.concat([upgradeHead, bannerFrame]));

        // Immediately send a server Ping frame
        socket.write(encodeServerWsFrame(0x9, Buffer.from("hb-ping-1", "utf8")));

        while (true) {
          const frame = await readMaskedClientFrame(reader);
          if (!frame) break;
          if (frame.opcode === 0x8) {
            socket.end(encodeServerWsFrame(0x8, Buffer.alloc(0)));
            break;
          }
          if (frame.opcode === 0xa) {
            recordedPongs.push(frame.payload.toString("utf8"));
            continue;
          }
          if (frame.opcode === 0x2) {
            recordedStdin.push(Buffer.from(frame.payload));
            const txt = frame.payload.toString("utf8");
            if (txt.includes("echo frag")) {
              // Fragmented binary message with an interleaved Ping frame mid-stream (RFC 6455 §5.4)
              socket.write(encodeServerWsFrame(0x2, Buffer.from("frag-", "utf8"), false));
              socket.write(encodeServerWsFrame(0x9, Buffer.from("hb-ping-2", "utf8"), true));
              socket.write(encodeServerWsFrame(0x0, Buffer.from("part-2\r\n", "utf8"), true));
            } else if (frame.payload.length === 300) {
              // Echo 16-bit extended length payload status
              socket.write(encodeServerWsFrame(0x2, Buffer.from("len:300\n", "utf8")));
            } else if (txt.includes("exit-now")) {
              const exitJson = JSON.stringify({ type: "exit", exit_code: 7 });
              socket.write(encodeServerWsFrame(0x1, Buffer.from(exitJson, "utf8")));
              socket.write(encodeServerWsFrame(0x8, Buffer.alloc(0)));
              break;
            }
          } else if (frame.opcode === 0x1) {
            const ctrl = JSON.parse(frame.payload.toString("utf8"));
            if (ctrl.type === "resize") {
              recordedResizes.push([ctrl.cols, ctrl.rows]);
              socket.write(
                encodeServerWsFrame(0x2, Buffer.from(`resized:${ctrl.cols}x${ctrl.rows}\n`)),
              );
            } else if (ctrl.type === "signal") {
              recordedSignals.push(ctrl.signal);
            } else if (ctrl.type === "eof") {
              sawEof = true;
              socket.write(encodeServerWsFrame(0x2, Buffer.from("eof-ack\n")));
            }
          }
        }
      }
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${server.address().port}`;

    try {
      const client = new StrataBoxClient({ endpoint, token: "secret-pty-token" });
      const sbx = await client.runMicroVm();

      const pty = await sbx.connectPty({
        cmd: "/bin/bash",
        cols: 100,
        rows: 30,
        cwd: "/workspace",
        pty: true,
        user: "root",
      });
      assert.ok(pty instanceof PtySession);
      assert.equal(pty.sandboxId, sbx.id);
      assert.equal(pty.exitCode, null);

      // 1. Coalesced post-101 bytes
      const ev1 = await pty.nextEvent({ timeoutMs: 5000 });
      assert.equal(ev1.type, "output");
      assert.equal(ev1.text, "banner-ready\n");

      // 2. Fragmented binary continuation + interleaved Ping
      await pty.send("echo frag\n");
      const ev2 = await pty.nextEvent({ timeoutMs: 5000 });
      assert.equal(ev2.type, "output");
      assert.equal(ev2.text, "frag-part-2\r\n");

      // 3. 16-bit extended payload (> 125 bytes) masked binary send
      await pty.send(new Uint8Array(300).fill(0x41));
      const ev3 = await pty.nextEvent({ timeoutMs: 5000 });
      assert.equal(ev3.text, "len:300\n");

      // 4. Control frames: resize, sendSignal, sendEof + AsyncIterable loop until exit
      await pty.resize(132, 43);
      await pty.sendSignal(2);
      await pty.sendEof();
      await pty.send(Buffer.from("exit-now\n", "utf8"));

      const restOutputs = [];
      let exitEvent = null;
      for await (const ev of pty) {
        if (ev.type === "output") {
          restOutputs.push(ev.text);
        } else if (ev.type === "exit") {
          exitEvent = ev;
        }
      }
      assert.ok(restOutputs.join("").includes("resized:132x43\n"));
      assert.ok(restOutputs.join("").includes("eof-ack\n"));
      assert.equal(exitEvent?.exitCode, 7);
      assert.equal(pty.exitCode, 7);
      await pty.close();
      assert.equal(pty.closed, true);

      assert.equal(recordedUpgrades.length, 1);
      assert.deepEqual(recordedUpgrades[0].query, {
        cmd: "/bin/bash",
        cols: "100",
        rows: "30",
        cwd: "/workspace",
        pty: "true",
        user: "root",
      });
      assert.deepEqual(recordedPongs, ["hb-ping-1", "hb-ping-2"]);
      assert.deepEqual(recordedResizes, [[132, 43]]);
      assert.deepEqual(recordedSignals, [2]);
      assert.equal(sawEof, true);

      // Non-101 typed HTTP ApiError decoding (404, chunked 403, 401)
      await assert.rejects(
        () => client.connectPty("stratabox-edge-01-uvm-missing"),
        (err) => {
          assert.ok(err instanceof NotFoundError);
          assert.ok(err instanceof ApiError);
          assert.equal(err.statusCode, 404);
          assert.equal(err.edgeId, "edge-01");
          return true;
        },
      );
      await assert.rejects(
        () => client.connectPty("stratabox-edge-01-uvm-chunked403"),
        (err) => {
          assert.ok(err instanceof ForbiddenError);
          assert.equal(err.statusCode, 403);
          return true;
        },
      );

      const badClient = new StrataBoxClient({ endpoint, token: "wrong-token" });
      await assert.rejects(() => badClient.connectPty(sbx.id), UnauthorizedError);

      await assert.rejects(() => sbx.connectPty({ cols: 0 }), InvalidArgumentError);
      await assert.rejects(() => sbx.connectPty({ rows: 70000 }), InvalidArgumentError);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("Stateless Preview URL, GPU Leasing & L7 Time-Machine Fields", () => {
  test("formats previewUrl with explicit domain, client previewDomain, STRATABOX_PREVIEW_DOMAIN, and scheme overrides", async () => {
    const savedPreviewEnv = process.env.STRATABOX_PREVIEW_DOMAIN;
    try {
      delete process.env.STRATABOX_PREVIEW_DOMAIN;

      await withRawMockServer(
        async ({ res }) =>
          sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: "stratabox-edge-01-uvm-prev01",
              backend: "microvm",
            }),
          ),
        async () => {
          const localClient = new StrataBoxClient({ endpoint: "http://127.0.0.1:18080" });
          assert.equal(localClient.previewDomain, "sandbox.localhost");
          const sbxId = "stratabox-edge-01-uvm-prev01";

          assert.equal(
            localClient.previewUrl(sbxId, 8000, "sandbox.yourdomain.com"),
            `https://8000-${sbxId}.sandbox.yourdomain.com`,
          );
          assert.equal(
            localClient.previewUrl(sbxId, 8000, { domain: "sandbox.yourdomain.com" }),
            `https://8000-${sbxId}.sandbox.yourdomain.com`,
          );
          assert.equal(
            localClient.previewUrl(sbxId, 8000),
            `http://8000-${sbxId}.sandbox.localhost:18080`,
          );
          assert.equal(
            localClient.previewUrl(sbxId, 3000, {
              domain: "sandbox.yourdomain.com",
              scheme: "http",
            }),
            `http://3000-${sbxId}.sandbox.yourdomain.com`,
          );

          const prodClient = new StrataBoxClient({
            endpoint: "https://api.yourdomain.com",
            previewDomain: "sandbox.yourdomain.com",
          });
          assert.equal(
            prodClient.previewUrl(sbxId, 8080),
            `https://8080-${sbxId}.sandbox.yourdomain.com`,
          );

          process.env.STRATABOX_PREVIEW_DOMAIN = "preview.internal";
          const envClient = new StrataBoxClient({ endpoint: "http://10.0.0.5:18080" });
          assert.equal(envClient.previewDomain, "preview.internal");
          assert.equal(
            envClient.previewUrl(sbxId, 5173),
            `http://5173-${sbxId}.preview.internal:18080`,
          );

          assert.throws(() => formatPreviewUrl(sbxId, 0), InvalidArgumentError);
          assert.throws(() => formatPreviewUrl(sbxId, 70000), InvalidArgumentError);
          assert.throws(() => formatPreviewUrl("", 8000), InvalidArgumentError);
        },
      );
    } finally {
      if (savedPreviewEnv === undefined) delete process.env.STRATABOX_PREVIEW_DOMAIN;
      else process.env.STRATABOX_PREVIEW_DOMAIN = savedPreviewEnv;
    }
  });

  test("wires gpuMode, gpuCount, allocatedGpus, knowledgeCutoff, and blockedRepos across camelCase & snake_case", async () => {
    const createPayloads = [];

    await withRawMockServer(
      async ({ res, url, method, body }) => {
        if (method === "POST" && url.pathname === "/v1/sandboxes") {
          createPayloads.push(body);
          const gpuMode = body.gpu_mode ?? "none";
          const gpuCount = body.gpu_count ?? (gpuMode !== "none" ? 1 : 0);
          const allocated =
            gpuMode === "exclusive_mig"
              ? Array.from({ length: gpuCount }, (_, i) => `MIG-GPU-0/${i}/0`)
              : gpuMode === "shared"
                ? Array.from({ length: gpuCount }, (_, i) => `GPU-${i}`)
                : [];
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: `stratabox-edge-01-ctr-gpu${createPayloads.length}`,
              backend: body.backend,
              gpu_mode: gpuMode,
              allocated_gpus: allocated,
              knowledge_cutoff: body.knowledge_cutoff,
              blocked_repos: body.blocked_repos ?? [],
            }),
          );
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: url.pathname });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint });

        const sbxCamel = await client.runContainer({
          baseLayer: "base:cuda12",
          gpuMode: GpuMode.EXCLUSIVE_MIG,
          gpuCount: 2,
          knowledgeCutoff: "2025-03-01",
          blockedRepos: ["django/django", " https://github.com/pallets/flask.git "],
        });
        assert.equal(createPayloads[0].gpu_mode, "exclusive_mig");
        assert.equal(createPayloads[0].gpu_count, 2);
        assert.equal(createPayloads[0].knowledge_cutoff, "2025-03-01");
        assert.deepEqual(createPayloads[0].blocked_repos, [
          "django/django",
          "https://github.com/pallets/flask.git",
        ]);
        assert.equal(sbxCamel.info.gpuMode, GpuMode.EXCLUSIVE_MIG);
        assert.equal(sbxCamel.info.gpu_mode, GpuMode.EXCLUSIVE_MIG);
        assert.deepEqual(sbxCamel.info.allocatedGpus, ["MIG-GPU-0/0/0", "MIG-GPU-0/1/0"]);
        assert.deepEqual(sbxCamel.info.allocated_gpus, ["MIG-GPU-0/0/0", "MIG-GPU-0/1/0"]);
        assert.equal(sbxCamel.info.knowledgeCutoff, "2025-03-01");
        assert.equal(sbxCamel.info.knowledge_cutoff, "2025-03-01");
        assert.deepEqual(sbxCamel.info.blockedRepos, [
          "django/django",
          "https://github.com/pallets/flask.git",
        ]);
        assert.deepEqual(sbxCamel.info.blocked_repos, [
          "django/django",
          "https://github.com/pallets/flask.git",
        ]);
        assert.equal(
          sbxCamel.previewUrl(8000, "sandbox.yourdomain.com"),
          `https://8000-${sbxCamel.id}.sandbox.yourdomain.com`,
        );

        // Snake_case aliases + createSandbox options override
        const sbxSnake = await client.createSandbox(
          { baseLayer: "base:default" },
          {
            gpu_mode: "shared",
            gpu_count: 1,
            knowledge_cutoff: "2024-12-31T23:59:59Z",
            blocked_repos: ["scikit-learn/scikit-learn"],
          },
        );
        assert.equal(sbxSnake.info.gpuMode, GpuMode.SHARED);
        assert.deepEqual(sbxSnake.info.allocatedGpus, ["GPU-0"]);
        assert.equal(sbxSnake.info.knowledgeCutoff, "2024-12-31T23:59:59Z");

        // Defaults omit optional fields
        await client.runMicroVm();
        assert.equal(createPayloads[2].gpu_mode, "none");
        assert.equal("gpu_count" in createPayloads[2], false);
        assert.equal("knowledge_cutoff" in createPayloads[2], false);
        assert.equal("blocked_repos" in createPayloads[2], false);

        // Validation errors
        await assert.rejects(() => client.runContainer({ gpuMode: "bad" }), InvalidArgumentError);
        await assert.rejects(() => client.runContainer({ gpuCount: 0 }), InvalidArgumentError);
        await assert.rejects(
          () => client.runContainer({ knowledgeCutoff: "   " }),
          InvalidArgumentError,
        );
        await assert.rejects(
          () => client.runContainer({ blockedRepos: "not-an-array" }),
          InvalidArgumentError,
        );
      },
    );
  });
});

describe("Two-Server Control + Direct-Edge Raw Binary Streaming & Zero-Wake Frozen I/O", () => {
  test("streams uploadFileStream, downloadFileStream, and downloadTarStream across Control and Direct-Edge HMAC tickets while preserving PAUSED container state", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "stratabox-js-rawstream-"));
    const sandboxes = new Map();
    const files = new Map();
    const tickets = new Map();
    const controlHits = [];
    const edgeHits = [];
    let mintedCount = 0;
    let ticketTtlMs = 60_000;

    function readHttpBody(req) {
      return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
      });
    }

    const edgeServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const rawBody = req.method === "PUT" ? await readHttpBody(req) : Buffer.alloc(0);
      edgeHits.push({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        ticket: req.headers[HEADER_TRANSFER_TICKET],
        bytes: rawBody.length,
      });

      const parts = url.pathname.replace(/^\/v1\/edge\/sandboxes\//, "").split("/");
      const sbxId = decodeURIComponent(parts[0]);
      const action = parts.slice(1).join("/");

      const ticketStr = String(req.headers[HEADER_TRANSFER_TICKET] ?? "");
      const claim = tickets.get(ticketStr);
      if (!claim || claim.sbxId !== sbxId || Date.now() >= claim.expiresAtMs) {
        return sendJson(res, 403, {
          code: "FORBIDDEN",
          message: "invalid or expired x-stratabox-transfer-ticket",
          edge_id: "edge-01",
        });
      }

      const sbx = sandboxes.get(sbxId);
      if (!sbx) {
        return sendJson(res, 404, { code: "NOT_FOUND", message: "unknown sandbox" });
      }
      const autoHdr =
        sbx.state === "PAUSED" && sbx.backend !== "container" ? "true" : "false";
      if (autoHdr === "true") sbx.state = "RUNNING";

      if (action === "files/raw" && req.method === "PUT") {
        const fpath = url.searchParams.get("path");
        const existing = files.get(`${sbxId}:${fpath}`) ?? Buffer.alloc(0);
        const nextBytes =
          url.searchParams.get("append") === "true"
            ? Buffer.concat([existing, rawBody])
            : rawBody;
        files.set(`${sbxId}:${fpath}`, nextBytes);
        return sendJson(
          res,
          200,
          { path: fpath, bytes_written: rawBody.length },
          { [HEADER_AUTO_RESUMED]: autoHdr },
        );
      }

      if (action === "files/raw" && req.method === "GET") {
        const fpath = url.searchParams.get("path");
        const data = files.get(`${sbxId}:${fpath}`);
        if (!data) {
          return sendJson(res, 404, { code: "NOT_FOUND", message: `missing ${fpath}` });
        }
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const maxBytes = url.searchParams.has("max_bytes")
          ? Number(url.searchParams.get("max_bytes"))
          : data.length - offset;
        const slice = data.subarray(offset, offset + maxBytes);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          [HEADER_AUTO_RESUMED]: autoHdr,
        });
        res.end(slice);
        return;
      }

      if (action === "files/tar_stream" && req.method === "GET") {
        const prefix = (url.searchParams.get("path") ?? "").replace(/\/+$/, "");
        const entries = [];
        for (const [k, v] of files.entries()) {
          if (k.startsWith(`${sbxId}:${prefix}`)) {
            const rel = k.slice(sbxId.length + 1).replace(/^\/+/, "");
            entries.push({ path: rel, data: v });
          }
        }
        const gz = await packEntriesToTarGz(entries);
        res.writeHead(200, {
          "Content-Type": "application/gzip",
          [HEADER_AUTO_RESUMED]: autoHdr,
        });
        res.end(Buffer.from(gz));
        return;
      }

      return sendJson(res, 404, { code: "NOT_FOUND", message: url.pathname });
    });

    await new Promise((resolve) => edgeServer.listen(0, "127.0.0.1", resolve));
    const edgeEndpoint = `http://127.0.0.1:${edgeServer.address().port}`;

    const controlServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const rawBody =
        req.method === "GET" || req.method === "HEAD" ? Buffer.alloc(0) : await readHttpBody(req);
      const isJson = String(req.headers["content-type"] ?? "").includes("application/json");
      const body = isJson && rawBody.length > 0 ? JSON.parse(rawBody.toString("utf8")) : undefined;

      controlHits.push({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        body,
      });

      if (req.method === "POST" && url.pathname === "/v1/sandboxes") {
        const short = body.backend === "microvm" ? "uvm" : "ctr";
        const sbxId = `stratabox-edge-01-${short}-${randomBytes(4).toString("hex")}`;
        const doc = makeSandboxWire({
          sandbox_id: sbxId,
          edge_id: "edge-01",
          backend: body.backend,
          state: "RUNNING",
        });
        sandboxes.set(sbxId, doc);
        return sendJson(res, 200, doc);
      }

      if (url.pathname.startsWith("/v1/sandboxes/")) {
        const parts = url.pathname.replace(/^\/v1\/sandboxes\//, "").split("/");
        const sbxId = decodeURIComponent(parts[0]);
        const sbx = sandboxes.get(sbxId);
        if (!sbx) return sendJson(res, 404, { code: "NOT_FOUND", message: "missing sandbox" });
        const action = parts.slice(1).join("/");

        if (parts.length === 1 && req.method === "DELETE") {
          sbx.state = "STOPPED";
          return sendJson(res, 200, { sandbox_id: sbxId, state: "STOPPED" });
        }
        if (action === "pause" && req.method === "POST") {
          sbx.state = "PAUSED";
          return sendJson(res, 200, { sandbox_id: sbxId, state: "PAUSED", reclaimed_bytes: 4096 });
        }
        if (action === "transfer_ticket" && req.method === "POST") {
          mintedCount += 1;
          const tok = `sbxt1.mock.${mintedCount}.${sbxId}`;
          const exp = Date.now() + ticketTtlMs;
          tickets.set(tok, { sbxId, expiresAtMs: exp });
          return sendJson(res, 200, {
            sandbox_id: sbxId,
            edge_endpoint: edgeEndpoint,
            ticket: tok,
            expires_at_ms: exp,
          });
        }

        const autoHdr =
          sbx.state === "PAUSED" && sbx.backend !== "container" ? "true" : "false";
        if (autoHdr === "true") sbx.state = "RUNNING";

        if (action === "files/raw" && req.method === "PUT") {
          const fpath = url.searchParams.get("path");
          files.set(`${sbxId}:${fpath}`, rawBody);
          return sendJson(
            res,
            200,
            { path: fpath, bytes_written: rawBody.length },
            { [HEADER_AUTO_RESUMED]: autoHdr },
          );
        }
        if (action === "files/raw" && req.method === "GET") {
          const fpath = url.searchParams.get("path");
          const data = files.get(`${sbxId}:${fpath}`);
          if (!data) return sendJson(res, 404, { code: "NOT_FOUND", message: "no such file" });
          const offset = Number(url.searchParams.get("offset") ?? 0);
          const maxBytes = url.searchParams.has("max_bytes")
            ? Number(url.searchParams.get("max_bytes"))
            : data.length - offset;
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            [HEADER_AUTO_RESUMED]: autoHdr,
          });
          res.end(data.subarray(offset, offset + maxBytes));
          return;
        }
      }

      return sendJson(res, 404, { code: "NOT_FOUND", message: url.pathname });
    });

    await new Promise((resolve) => controlServer.listen(0, "127.0.0.1", resolve));
    const controlEndpoint = `http://127.0.0.1:${controlServer.address().port}`;

    try {
      const binaryPayload = Buffer.allocUnsafe(64 * 1024);
      for (let i = 0; i < binaryPayload.length; i += 1) binaryPayload[i] = i & 0xff;
      const localWeights = path.join(tmpDir, "weights.bin");
      await writeFile(localWeights, binaryPayload);

      async function* chunkGenerator() {
        for (let off = 0; off < binaryPayload.length; off += 16384) {
          yield binaryPayload.subarray(off, off + 16384);
        }
      }

      const client = new StrataBoxClient({ endpoint: controlEndpoint });
      const sbx = await client.runContainer();

      // 1. Control-plane streaming upload & ranged download
      const wr1 = await sbx.uploadFileStream("/workspace/out/chunked.bin", chunkGenerator(), {
        mode: 0o640,
        createParents: true,
      });
      assert.equal(wr1.path, "/workspace/out/chunked.bin");
      assert.equal(wr1.bytesWritten, binaryPayload.length);

      const dlReader = await sbx.downloadFileStream("/workspace/out/chunked.bin", {
        offset: 100,
        maxBytes: 1024,
      });
      assert.ok(dlReader instanceof RawByteStream);
      assert.equal(dlReader.autoResumed, false);
      const sliceBytes = await dlReader.collectBytes();
      assert.deepEqual(Buffer.from(sliceBytes), binaryPayload.subarray(100, 1124));

      await assert.rejects(() => sbx.downloadFileStream("/workspace/missing.bin"), NotFoundError);

      // Pause container -> Direct-Edge zero-wake upload, download, and tar_stream stay PAUSED
      await sbx.pause();
      assert.equal(sbx.state, SandboxState.PAUSED);

      const wrDirect = await sbx.uploadFileStream(
        "/workspace/out/from_url.bin",
        pathToFileURL(localWeights),
        { directEdge: true },
      );
      assert.equal(wrDirect.bytesWritten, binaryPayload.length);
      assert.equal(sbx.state, SandboxState.PAUSED);
      assert.equal(mintedCount, 1);
      assert.equal(edgeHits.length, 1);
      assert.equal(edgeHits[0].method, "PUT");
      assert.equal(edgeHits[0].path, `/v1/edge/sandboxes/${sbx.id}/files/raw`);

      // Cached ticket reused on subsequent Direct-Edge download (mintedCount stays 1)
      const edgeStream = await sbx.downloadFileStream("/workspace/out/from_url.bin", {
        directEdge: true,
      });
      assert.equal(edgeStream.autoResumed, false);
      assert.equal(sbx.state, SandboxState.PAUSED);
      const savedCopy = path.join(tmpDir, "downloaded.bin");
      const writtenDisk = await edgeStream.writeToPath(savedCopy);
      assert.equal(writtenDisk, binaryPayload.length);
      assert.deepEqual(await readFile(savedCopy), binaryPayload);
      assert.equal(mintedCount, 1);
      assert.equal(edgeHits.length, 2);

      // Direct `for await` over downloadTarStream without extra control RTT
      const tarChunks = [];
      for await (const chunk of sbx.downloadTarStream("/workspace/out", { directEdge: true })) {
        tarChunks.push(chunk);
      }
      assert.equal(mintedCount, 1);
      assert.equal(edgeHits.length, 3);
      assert.equal(sbx.state, SandboxState.PAUSED);
      const parsedTar = await parseTarArchive(new Uint8Array(Buffer.concat(tarChunks)));
      assert.ok(parsedTar.some((e) => e.name === "workspace/out/from_url.bin"));

      // Tampered explicit ticket -> 403 ForbiddenError from Edge
      const badTicket = createTransferTicketObject({
        sandboxId: sbx.id,
        edgeEndpoint,
        ticket: "sbxt1.tampered.sig",
        expiresAtMs: Date.now() + 60_000,
      });
      await assert.rejects(
        () =>
          sbx.downloadFileStream("/workspace/out/from_url.bin", { transferTicket: badTicket }),
        ForbiddenError,
      );

      // Pre-expiry (< 5000ms skew) cached ticket triggers automatic refresh
      sbx.cachedTransferTicket = createTransferTicketObject({
        sandboxId: sbx.id,
        edgeEndpoint,
        ticket: "sbxt1.expiring.soon",
        expiresAtMs: Date.now() + 1500,
      });
      await sbx.uploadFileStream("/workspace/out/append.txt", "hello ", { directEdge: true });
      await sbx.uploadFileStream("/workspace/out/append.txt", "world", {
        directEdge: true,
        append: true,
      });
      assert.equal(mintedCount, 2);
      const txtReader = await sbx.downloadFileStream("/workspace/out/append.txt", {
        directEdge: true,
      });
      assert.equal(await txtReader.text(), "hello world");

      // Paused MicroVM auto-resumes (`x-stratabox-auto-resumed: true`) -> state transitions to RUNNING
      const uvm = await client.runMicroVm();
      await uvm.pause();
      assert.equal(uvm.state, SandboxState.PAUSED);
      await uvm.uploadFileStream("/workspace/wake.txt", "wake-up", { directEdge: true });
      assert.equal(uvm.state, SandboxState.RUNNING);
    } finally {
      await new Promise((resolve) => controlServer.close(resolve));
      await new Promise((resolve) => edgeServer.close(resolve));
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("PTY cancel-safety, env_b64, scoped tickets, and snapshot/placement parity", () => {
  test("preserves WS framing across read timeouts, encodes env_b64, and avoids scoped ticket poisoning", async () => {
    let seenUrl = "";
    const wsSrv = net.createServer((socket) => {
      let buf = Buffer.alloc(0);
      socket.on("data", async (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const idx = buf.indexOf("\r\n\r\n");
        if (idx === -1) return;
        socket.removeAllListeners("data");
        const head = buf.subarray(0, idx).toString("latin1");
        const lines = head.split("\r\n");
        seenUrl = lines[0].split(" ")[1];
        const keyLine = lines.find((l) => l.toLowerCase().startsWith("sec-websocket-key:"));
        const secKey = keyLine.split(":")[1].trim();
        const accept = createHash("sha1").update(`${secKey}${WS_GUID}`).digest("base64");
        socket.write(
          `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );

        const frame1 = Buffer.from([0x82, 126, 0x00, 0x06, ...Buffer.from("abcdef")]);
        socket.write(frame1.subarray(0, 3));
        await new Promise((r) => setTimeout(r, 40));
        socket.write(frame1.subarray(3, 7));
        await new Promise((r) => setTimeout(r, 40));
        socket.write(frame1.subarray(7));

        socket.write(encodeServerWsFrame(0x2, "part1-", false));
        await new Promise((r) => setTimeout(r, 45));
        socket.write(encodeServerWsFrame(0x0, "part2", true));
        socket.write(encodeServerWsFrame(0x1, JSON.stringify({ type: "exit", exit_code: 0 }), true));
      });
    });
    await new Promise((resolve) => wsSrv.listen(0, "127.0.0.1", resolve));
    const wsPort = wsSrv.address().port;

    try {
      const client = new StrataBoxClient({ endpoint: `http://127.0.0.1:${wsPort}` });
      const pty = await client.connectPty("stratabox-edge-01-uvm-canceljs", {
        cmd: "/bin/sh",
        env: { FOO: "bar" },
      });
      const parsedQuery = new URL(`http://localhost${seenUrl}`).searchParams;
      assert.deepEqual(
        JSON.parse(Buffer.from(parsedQuery.get("env_b64"), "base64url").toString("utf8")),
        { FOO: "bar" },
      );

      let ev1 = null;
      for (let i = 0; i < 20; i += 1) {
        try {
          ev1 = await pty.nextEvent({ timeoutMs: 12 });
          break;
        } catch {
          // Expected timeout mid-header / mid-payload; framing must remain intact.
        }
      }
      assert.equal(ev1?.type, "output");
      assert.equal(ev1?.text, "abcdef");

      let ev2 = null;
      for (let i = 0; i < 20; i += 1) {
        try {
          ev2 = await pty.nextEvent({ timeoutMs: 12 });
          break;
        } catch {
          // Expected timeout between fragment 1 and fragment 2.
        }
      }
      assert.equal(ev2?.type, "output");
      assert.equal(ev2?.text, "part1-part2");
      const ev3 = await pty.nextEvent({ timeoutMs: 1000 });
      assert.equal(ev3?.type, "exit");
      await pty.close();
    } finally {
      await new Promise((resolve) => wsSrv.close(resolve));
    }

    const mintedScopes = [];
    let placements = [];
    await withRawMockServer(
      async ({ req, res, url: u, method, body = {} }) => {
        if (method === "POST" && u.pathname === "/v1/sandboxes") {
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: "stratabox-edge-01-uvm-00000000000000000000000000000001",
              backend: "microvm",
            }),
          );
        }
        if (method === "POST" && u.pathname.endsWith("/transfer_ticket")) {
          const scope = body.scope ?? "read_write";
          mintedScopes.push(scope);
          return sendJson(res, 200, {
            sandbox_id: "stratabox-edge-01-uvm-00000000000000000000000000000001",
            edge_endpoint: `http://127.0.0.1:${res.socket.localPort}`,
            ticket: `tkt-${mintedScopes.length}-${scope}`,
            expires_at_ms: Date.now() + 60_000,
          });
        }
        if (method === "PUT" && u.pathname.includes("/v1/edge/sandboxes/")) {
          if (req.headers[HEADER_TRANSFER_TICKET] === "tkt-2-read_write" && mintedScopes.length === 2) {
            return sendJson(res, 401, { code: "UNAUTHORIZED", message: "revoked" });
          }
          return sendJson(res, 200, { path: u.searchParams.get("path"), bytes_written: 2 });
        }
        if (method === "POST" && u.pathname.endsWith("/snapshots")) {
          return sendJson(res, 200, {
            snapshot: {
              snapshot_id: "snap-js-1",
              source_sandbox_id: "stratabox-edge-01-uvm-00000000000000000000000000000001",
              edge_id: "edge-01",
              project_id: "proj-alpha",
              backend: "microvm",
              snapshot_kind: "full",
            },
            duration_ms: 11,
          });
        }
        if (method === "POST" && u.pathname === "/v1/placement/select") {
          placements.push(body);
          return sendJson(res, 200, { edge_id: "edge-01", endpoint: "http://edge-01:19090", effective_load: 0.1 });
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: "unhandled" });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint });
        const sbx = await client.runMicroVm();
        await sbx.createTransferTicket({ scope: "read" });
        await assert.rejects(
          () => sbx.uploadFileStream("/workspace/a", "hi", { directEdge: true }),
          UnauthorizedError,
        );
        await sbx.uploadFileStream("/workspace/a", "hi", { directEdge: true });
        assert.deepEqual(mintedScopes, ["read", "read_write", "read_write"]);

        const snapRes = await client.createSnapshot(sbx.id, { snapshotId: "snap-js-1" });
        assert.equal(snapRes.snapshot.projectId, "proj-alpha");

        await client.selectPlacement({
          backend: BackendKind.MICROVM,
          gpuMode: GpuMode.EXCLUSIVE_MIG,
          gpuCount: 1,
          requiredSnapshotId: "snap-js-1",
        });
        assert.equal(placements[0].gpu_mode, "exclusive_mig");
        assert.equal(placements[0].gpu_count, 1);
        assert.equal(placements[0].required_snapshot_id, "snap-js-1");
      },
    );
  });
});
