import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import {
  InvalidArgumentError,
  LayerKind,
  LayerUploadFormat,
  NotFoundError,
  StrataBoxClient,
  packEntriesToTarGz,
} from "../dist/esm/index.js";
import { makeSandboxWire, sendJson, withRawMockServer } from "./helpers/mock_server.mjs";

describe("Streaming Layer Upload (uploadLayerStream)", () => {
  test("streams file path (with retry), Uint8Array, ReadableStream, AsyncIterable, and Iterable to POST /v1/layers/upload", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "stratabox-upload-stream-"));
    const tarFile = path.join(tmpDir, "layer.tar.gz");
    const sampleBytes = await packEntriesToTarGz([
      { path: "workspace/a.txt", type: "file", data: "streamed-layer-data" },
    ]);
    await writeFile(tarFile, sampleBytes);

    let fileAttempts = 0;
    const received = [];

    try {
      await withRawMockServer(
        async ({ req, res, url, method, rawBody }) => {
          if (method === "POST" && url.pathname === "/v1/layers/upload") {
            const layerId = url.searchParams.get("layer_id");
            if (layerId === "ws/from-file:v1" && fileAttempts === 0) {
              fileAttempts += 1;
              return sendJson(res, 503, { code: "RESOURCE_EXHAUSTED", message: "retry" });
            }
            if (layerId === "ws/from-file:v1") {
              fileAttempts += 1;
            }
            received.push({
              layerId,
              kind: url.searchParams.get("kind"),
              format: url.searchParams.get("format"),
              overwrite: url.searchParams.get("overwrite"),
              contentType: req.headers["content-type"],
              bytes: new Uint8Array(rawBody),
            });
            return sendJson(res, 200, {
              layer_id: layerId,
              kind: url.searchParams.get("kind"),
              size_bytes: rawBody.length,
              sha256: "d".repeat(64),
              edge_ids: ["edge-01"],
            });
          }
          return sendJson(res, 404, { code: "NOT_FOUND", message: url.pathname });
        },
        async (endpoint) => {
          const client = new StrataBoxClient({
            endpoint,
            maxRetries: 2,
            retryBaseDelayMs: 1,
            retryMaxDelayMs: 5,
          });

          const rFile = await client.uploadLayerStream("ws/from-file:v1", tarFile, {
            kind: LayerKind.WORKSPACE,
            format: LayerUploadFormat.ROOTFS_TAR,
            overwrite: true,
          });
          assert.equal(fileAttempts, 2);
          assert.equal(rFile.sizeBytes, sampleBytes.length);

          const rBuf = await client.uploadLayerStream(
            "base/from-buf:v1",
            Buffer.from(sampleBytes),
            {
              kind: LayerKind.BASE,
              format: "oci_tar",
              overwrite: false,
            },
          );
          assert.equal(rBuf.kind, LayerKind.BASE);

          const webStream = new ReadableStream({
            start(controller) {
              controller.enqueue(sampleBytes.subarray(0, 10));
              controller.enqueue(sampleBytes.subarray(10));
              controller.close();
            },
          });
          const rWeb = await client.uploadLayerStream("tk/from-web:v1", webStream, {
            kind: LayerKind.TOOLKIT,
          });
          assert.equal(rWeb.sizeBytes, sampleBytes.length);

          async function* genChunks() {
            yield sampleBytes.subarray(0, 7);
            yield new Uint8Array(0);
            yield sampleBytes.subarray(7);
          }
          const rAsync = await client.uploadLayerStream("ws/from-async:v1", genChunks());
          assert.equal(rAsync.sizeBytes, sampleBytes.length);

          const rSync = await client.uploadLayerStream("ws/from-sync:v1", [
            sampleBytes.subarray(0, 5),
            sampleBytes.subarray(5),
          ]);
          assert.equal(rSync.sizeBytes, sampleBytes.length);

          assert.equal(received.length, 5);
          for (const rec of received) {
            assert.equal(rec.contentType, "application/octet-stream");
            assert.deepEqual(rec.bytes, sampleBytes);
          }
          assert.equal(received[1].format, "oci_tar");
          assert.equal(received[1].overwrite, "false");

          await assert.rejects(
            () => client.uploadLayerStream("ws/bad:v1", sampleBytes, { format: "zip" }),
            InvalidArgumentError,
          );
        },
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Stream Kill, Large-File Chunking, and Disk Streaming Helpers", () => {
  test("streamKill sends signal and streamShell invokes killOnCancel when broken early", async () => {
    const kills = [];

    await withRawMockServer(
      async ({ res, url, method, body }) => {
        if (method === "POST" && url.pathname === "/v1/sandboxes") {
          return sendJson(res, 200, makeSandboxWire());
        }
        if (method === "POST" && url.pathname.endsWith("/stream/start")) {
          return sendJson(res, 200, { stream_id: "str-cancel-1", session_id: "default" });
        }
        if (method === "POST" && url.pathname.endsWith("/stream/poll")) {
          return sendJson(res, 200, {
            stream_id: "str-cancel-1",
            frames: [
              {
                seq: 1,
                channel: "stdout",
                data_b64: Buffer.from("chunk1").toString("base64"),
                eof: false,
              },
            ],
            done: false,
            truncated: false,
          });
        }
        if (method === "POST" && url.pathname.endsWith("/stream/kill")) {
          kills.push(body);
          return sendJson(res, 200, { stream_id: body.stream_id, killed: true });
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: url.pathname });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint });
        const sbx = await client.runContainer();

        const kRes = await sbx.streamKill("str-direct", 15);
        assert.equal(kRes.streamId, "str-direct");
        assert.equal(kRes.killed, true);
        assert.deepEqual(kills[0], { stream_id: "str-direct", signal: 15 });

        const kAlias = await sbx.killStream("str-alias", { killSignal: 2 });
        assert.equal(kAlias.killed, true);
        assert.deepEqual(kills[1], { stream_id: "str-alias", signal: 2 });

        for await (const frame of sbx.streamShell("tail -f /dev/null")) {
          assert.equal(frame.text, "chunk1");
          break;
        }
        assert.equal(kills.length, 3);
        assert.deepEqual(kills[2], { stream_id: "str-cancel-1", signal: 9 });
      },
    );
  });

  test("auto-chunks writeFile, auto-paginates readFile, and streams uploadFilePath / downloadFilePath", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "stratabox-chunk-io-"));
    const remoteFiles = new Map();
    const writeCalls = [];

    try {
      await withRawMockServer(
        async ({ res, url, method, body }) => {
          if (method === "POST" && url.pathname === "/v1/sandboxes") {
            return sendJson(res, 200, makeSandboxWire());
          }
          if (method === "POST" && url.pathname.endsWith("/files/write")) {
            writeCalls.push({
              path: body.path,
              append: body.append,
              len: Buffer.from(body.content_b64, "base64").length,
            });
            const chunk = Buffer.from(body.content_b64, "base64");
            const existing = body.append
              ? (remoteFiles.get(body.path) ?? Buffer.alloc(0))
              : Buffer.alloc(0);
            remoteFiles.set(body.path, Buffer.concat([existing, chunk]));
            return sendJson(res, 200, { path: body.path, bytes_written: chunk.length });
          }
          if (method === "POST" && url.pathname.endsWith("/files/read")) {
            const full = remoteFiles.get(body.path);
            if (!full) {
              return sendJson(res, 404, { code: "NOT_FOUND", message: "no such file" });
            }
            const offset = body.offset ?? 0;
            const maxBytes = body.max_bytes ?? full.length;
            const slice = full.subarray(offset, offset + maxBytes);
            const truncated = offset + slice.length < full.length;
            return sendJson(res, 200, {
              path: body.path,
              content_b64: slice.toString("base64"),
              size_bytes: full.length,
              truncated,
            });
          }
          return sendJson(res, 404, { code: "NOT_FOUND", message: url.pathname });
        },
        async (endpoint) => {
          const client = new StrataBoxClient({ endpoint });
          const sbx = await client.runContainer();

          const wRes = await sbx.writeFile("/workspace/chunked.txt", "0123456789", {
            chunkSize: 4,
          });
          assert.equal(wRes.bytesWritten, 10);
          assert.deepEqual(
            writeCalls.map((c) => [c.append, c.len]),
            [
              [false, 4],
              [true, 4],
              [true, 2],
            ],
          );

          const readBack = await sbx.readFile("/workspace/chunked.txt", { chunkSize: 3 });
          assert.equal(Buffer.from(readBack).toString("utf8"), "0123456789");
          const sliced = await sbx.readFile("/workspace/chunked.txt", {
            offset: 2,
            maxBytes: 5,
            chunkSize: 2,
          });
          assert.equal(Buffer.from(sliced).toString("utf8"), "23456");
          assert.equal((await sbx.readFile("/workspace/chunked.txt", { maxBytes: 0 })).length, 0);

          const srcFile = path.join(tmpDir, "src.bin");
          const dstFile = path.join(tmpDir, "nested", "dst.bin");
          const payload = Buffer.from("ABCDEFGHIJKLMNO");
          await writeFile(srcFile, payload);

          const upRes = await sbx.uploadFilePath(srcFile, "/workspace/streamed.bin", {
            chunkSize: 6,
          });
          assert.equal(upRes.bytesWritten, payload.length);

          const dlBytes = await sbx.downloadFilePath("/workspace/streamed.bin", dstFile, {
            chunkSize: 5,
          });
          assert.equal(dlBytes, payload.length);
          assert.deepEqual(await readFile(dstFile), payload);

          const missingDst = path.join(tmpDir, "should_not_exist.bin");
          await assert.rejects(
            () => sbx.downloadFilePath("/missing.bin", missingDst),
            NotFoundError,
          );
          await assert.rejects(() => stat(missingDst));
        },
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
