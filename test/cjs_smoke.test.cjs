"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { describe, test } = require("node:test");

const sdk = require("../dist/cjs/index.cjs");

describe("CommonJS bundle smoke test", () => {
  test("exports classes, enums, codecs, LocalCluster, tar extractor, and talks to a local HTTP server via CJS require()", async () => {
    assert.equal(typeof sdk.StrataBoxClient, "function");
    assert.equal(typeof sdk.Sandbox, "function");
    assert.equal(typeof sdk.SandboxGroup, "function");
    assert.equal(typeof sdk.ForkSandboxGroup, "function");
    assert.equal(typeof sdk.PtySession, "function");
    assert.equal(typeof sdk.RawByteStream, "function");
    assert.equal(typeof sdk.formatPreviewUrl, "function");
    assert.equal(typeof sdk.ApiError, "function");
    assert.equal(typeof sdk.LocalCluster, "function");
    assert.equal(typeof sdk.localCluster, "function");
    assert.equal(typeof sdk.discoverDaemonBinary, "function");
    assert.equal(typeof sdk.discoverAgentBinary, "function");
    assert.equal(typeof sdk.parseSandboxId, "function");
    assert.equal(typeof sdk.extractEdgeId, "function");
    assert.equal(typeof sdk.packDirectoryToTarGz, "function");
    assert.equal(typeof sdk.safeExtractTarBytes, "function");
    assert.equal(typeof sdk.parseTarArchive, "function");
    assert.equal(sdk.DEFAULT_STRATABOX_ENDPOINT, "http://127.0.0.1:18080");
    assert.equal(sdk.DEFAULT_STRATABOX_TOKEN, "stratabox-root-token");
    assert.equal(sdk.DEFAULT_PREVIEW_DOMAIN, "sandbox.localhost");
    assert.equal(sdk.HEADER_TRANSFER_TICKET, "x-stratabox-transfer-ticket");
    assert.equal(sdk.BackendKind.CONTAINER, "container");
    assert.equal(sdk.GpuMode.EXCLUSIVE_MIG, "exclusive_mig");
    assert.equal(sdk.TransferTicketScope.READ_WRITE, "read_write");
    assert.equal(sdk.SnapshotKind.FULL, "full");
    assert.equal(sdk.SnapshotRestoreMode.UFFD, "uffd");
    assert.equal(sdk.ErrorCode.RESOURCE_EXHAUSTED, "RESOURCE_EXHAUSTED");
    assert.equal(
      sdk.formatPreviewUrl("stratabox-edge-01-ctr-abc123", 8080, {
        domain: "sandbox.yourdomain.com",
      }),
      "https://8080-stratabox-edge-01-ctr-abc123.sandbox.yourdomain.com",
    );

    // Zero-arg constructor works in CJS
    const prevEndpoint = process.env.STRATABOX_ENDPOINT;
    const prevToken = process.env.STRATABOX_TOKEN;
    delete process.env.STRATABOX_ENDPOINT;
    delete process.env.STRATABOX_TOKEN;
    try {
      const zeroArg = new sdk.StrataBoxClient();
      assert.equal(zeroArg.endpoint, "http://127.0.0.1:18080");
      assert.equal(zeroArg.token, "stratabox-root-token");
      await zeroArg.close();
    } finally {
      if (prevEndpoint !== undefined) process.env.STRATABOX_ENDPOINT = prevEndpoint;
      if (prevToken !== undefined) process.env.STRATABOX_TOKEN = prevToken;
    }

    const parsed = sdk.parseSandboxId("stratabox-edge-09-uvm-abc123");
    assert.equal(parsed.edgeId, "edge-09");
    assert.equal(parsed.backend, "microvm");
    assert.equal(sdk.extractEdgeId("stratabox-edge-09-uvm-abc123"), "edge-09");

    const err = sdk.errorFromWire(409, { code: "ALREADY_EXISTS", message: "dup" });
    assert.ok(err instanceof sdk.AlreadyExistsError);
    assert.ok(err instanceof sdk.StrataBoxAlreadyExistsError);
    assert.ok(err instanceof sdk.StrataBoxError);

    const tt = new sdk.StrataBoxTransportTimeoutError("client read timed out");
    assert.ok(tt instanceof sdk.TransportTimeoutError);
    assert.ok(tt instanceof sdk.TransportError);
    assert.equal(tt instanceof sdk.TimeoutError, false);
    assert.equal(tt.statusCode, 504);

    const server = http.createServer((req, res) => {
      if (req.url === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: "NOT_FOUND", message: "not found" }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    try {
      const client = new sdk.StrataBoxClient({ endpoint: `http://127.0.0.1:${port}` });
      const health = await client.healthz();
      assert.equal(health.status, "ok");
      await assert.rejects(() => client.getLayer("ws/none:v1"), sdk.NotFoundError);
      await client.close();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
