import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AlreadyExistsError,
  BackendKind,
  DEFAULT_FILE_READ_CHUNK_BYTES,
  DEFAULT_FILE_WRITE_CHUNK_BYTES,
  DEFAULT_STRATABOX_ENDPOINT,
  DEFAULT_STRATABOX_TOKEN,
  ENV_STRATABOX_ENDPOINT,
  ENV_STRATABOX_TOKEN,
  ErrorCode,
  ForbiddenError,
  InternalError,
  InvalidArgumentError,
  InvalidSandboxIdError,
  NotFoundError,
  QuotaExceededError,
  ResourceExhaustedError,
  SandboxFailedError,
  StrataBoxClient,
  StrataBoxError,
  StrataBoxNotFoundError,
  StrataBoxTimeoutError,
  StrataBoxTransportError,
  StrataBoxTransportTimeoutError,
  TimeoutError,
  TransportError,
  TransportTimeoutError,
  UnauthorizedError,
  errorFromWire,
  extractEdgeId,
  formatSandboxId,
  parseSandboxId,
} from "../dist/esm/index.js";
import { sendJson, withRawMockServer } from "./helpers/mock_server.mjs";

describe("SandboxId codec", () => {
  test("parses all backends including hyphenated and dotted edge IDs", () => {
    const cases = [
      ["stratabox-edge-01-fn-abc123", "edge-01", BackendKind.FNCALL, "fn", "abc123"],
      [
        "stratabox-edge-node-01-ctr-deadbeef01",
        "edge-node-01",
        BackendKind.CONTAINER,
        "ctr",
        "deadbeef01",
      ],
      ["stratabox-gpu.node_9-uvm-99ff00", "gpu.node_9", BackendKind.MICROVM, "uvm", "99ff00"],
      ["stratabox-gpu.node_9-vm-77aa_1", "gpu.node_9", BackendKind.FULLVM, "vm", "77aa_1"],
    ];

    for (const [raw, edgeId, backend, backendCode, uid] of cases) {
      const parts = parseSandboxId(raw);
      assert.equal(parts.raw, raw);
      assert.equal(parts.edgeId, edgeId);
      assert.equal(parts.backend, backend);
      assert.equal(parts.backendCode, backendCode);
      assert.equal(parts.uid, uid);
      assert.equal(extractEdgeId(raw), edgeId);
      assert.equal(formatSandboxId(edgeId, backend, uid), raw);
    }
  });

  test("rejects malformed sandbox IDs with InvalidSandboxIdError", () => {
    const invalid = [
      "other-edge-ctr-123",
      "stratabox-onlyone",
      "stratabox--ctr-123",
      "stratabox-edge1-unknown-123",
      "stratabox-edge1-ctr-",
      "stratabox-edge/1-ctr-123",
      "stratabox-edge1-ctr-bad!uid",
    ];
    for (const raw of invalid) {
      assert.throws(
        () => parseSandboxId(raw),
        (err) => {
          assert.ok(err instanceof InvalidSandboxIdError);
          assert.ok(err instanceof InvalidArgumentError);
          assert.ok(err instanceof StrataBoxError);
          assert.equal(err.statusCode, 400);
          return true;
        },
      );
    }
    assert.throws(() => formatSandboxId("edge-1", "container", "bad-uid"), InvalidSandboxIdError);
  });
});

describe("Typed StrataBoxError hierarchy", () => {
  test("maps all 10 ErrorCodes and aliases to exact subclasses", () => {
    const expected = [
      [400, ErrorCode.INVALID_ARGUMENT, InvalidArgumentError, false],
      [401, ErrorCode.UNAUTHORIZED, UnauthorizedError, false],
      [403, ErrorCode.FORBIDDEN, ForbiddenError, false],
      [404, ErrorCode.NOT_FOUND, NotFoundError, false],
      [409, ErrorCode.ALREADY_EXISTS, AlreadyExistsError, false],
      [429, ErrorCode.QUOTA_EXCEEDED, QuotaExceededError, false],
      [500, ErrorCode.INTERNAL, InternalError, false],
      [502, ErrorCode.SANDBOX_FAILED, SandboxFailedError, false],
      [503, ErrorCode.RESOURCE_EXHAUSTED, ResourceExhaustedError, true],
      [504, ErrorCode.TIMEOUT, TimeoutError, false],
    ];

    for (const [status, code, Ctor, retryable] of expected) {
      const err = errorFromWire(status, {
        code,
        message: `msg-${code}`,
        edge_id: "edge-7",
        details: { k: 1 },
      });
      assert.ok(err instanceof Ctor);
      assert.ok(err instanceof StrataBoxError);
      assert.equal(err.code, code);
      assert.equal(err.statusCode, status);
      assert.equal(err.edgeId, "edge-7");
      assert.deepEqual(err.details, { k: 1 });
      assert.equal(err.isPlacementRetryable, retryable);
      assert.match(err.message, new RegExp(`\\[${code} @ edge-7\\]`));
    }

    const conflict = errorFromWire(409, { code: "conflict", message: "layer exists" });
    assert.ok(conflict instanceof AlreadyExistsError);
    assert.equal(conflict.code, ErrorCode.ALREADY_EXISTS);

    const rawFallback = errorFromWire(503, undefined, "upstream unavailable", "edge-fallback");
    assert.ok(rawFallback instanceof ResourceExhaustedError);
    assert.equal(rawFallback.edgeId, "edge-fallback");
    assert.equal(rawFallback.isPlacementRetryable, true);

    const transport = new TransportError("ECONNREFUSED", { statusCode: 503 });
    assert.ok(transport instanceof InternalError);
    assert.ok(transport instanceof StrataBoxError);
  });
});

describe("Defaults, Zero-Arg Client, Env Resolution, and Error Aliases", () => {
  test("resolves explicit > env > defaults and preserves explicit empty token disabling auth", async () => {
    assert.equal(DEFAULT_STRATABOX_ENDPOINT, "http://127.0.0.1:18080");
    assert.equal(DEFAULT_STRATABOX_TOKEN, "stratabox-root-token");
    assert.equal(ENV_STRATABOX_ENDPOINT, "STRATABOX_ENDPOINT");
    assert.equal(ENV_STRATABOX_TOKEN, "STRATABOX_TOKEN");
    assert.equal(DEFAULT_FILE_WRITE_CHUNK_BYTES, 16 * 1024 * 1024);
    assert.equal(DEFAULT_FILE_READ_CHUNK_BYTES, 16 * 1024 * 1024);

    const savedEndpoint = process.env.STRATABOX_ENDPOINT;
    const savedToken = process.env.STRATABOX_TOKEN;
    try {
      delete process.env.STRATABOX_ENDPOINT;
      delete process.env.STRATABOX_TOKEN;

      const cDefault = new StrataBoxClient();
      assert.equal(cDefault.endpoint, "http://127.0.0.1:18080");
      assert.equal(cDefault.token, "stratabox-root-token");

      process.env.STRATABOX_ENDPOINT = "  http://10.0.0.5:18080///  ";
      process.env.STRATABOX_TOKEN = "  env-secret-tok  ";

      const cEnv = new StrataBoxClient();
      assert.equal(cEnv.endpoint, "http://10.0.0.5:18080");
      assert.equal(cEnv.token, "env-secret-tok");

      const cExplicit = new StrataBoxClient({
        endpoint: "http://127.0.0.1:19999/",
        token: "explicit-tok",
      });
      assert.equal(cExplicit.endpoint, "http://127.0.0.1:19999");
      assert.equal(cExplicit.token, "explicit-tok");

      let seenAuth;
      await withRawMockServer(
        async ({ req, res }) => {
          seenAuth = req.headers.authorization;
          sendJson(res, 200, { status: "ok" });
        },
        async (endpoint) => {
          const cNoAuth = new StrataBoxClient({ endpoint, token: "" });
          assert.equal(cNoAuth.token, "");
          await cNoAuth.healthz();
          assert.equal(seenAuth, undefined);
        },
      );
    } finally {
      if (savedEndpoint === undefined) delete process.env.STRATABOX_ENDPOINT;
      else process.env.STRATABOX_ENDPOINT = savedEndpoint;
      if (savedToken === undefined) delete process.env.STRATABOX_TOKEN;
      else process.env.STRATABOX_TOKEN = savedToken;
    }
  });

  test("distinguishes client-side TransportTimeoutError from server-side TimeoutError", async () => {
    const serverTimeout = errorFromWire(504, { code: "TIMEOUT", message: "exec timed out" });
    assert.ok(serverTimeout instanceof TimeoutError);
    assert.ok(serverTimeout instanceof StrataBoxTimeoutError);
    assert.equal(serverTimeout instanceof TransportTimeoutError, false);
    assert.equal(serverTimeout instanceof TransportError, false);

    const clientTimeout = new TransportTimeoutError("socket read timeout");
    assert.ok(clientTimeout instanceof TransportTimeoutError);
    assert.ok(clientTimeout instanceof StrataBoxTransportTimeoutError);
    assert.ok(clientTimeout instanceof TransportError);
    assert.ok(clientTimeout instanceof StrataBoxTransportError);
    assert.ok(clientTimeout instanceof StrataBoxError);
    assert.equal(clientTimeout instanceof TimeoutError, false);
    assert.equal(clientTimeout.code, ErrorCode.TIMEOUT);
    assert.equal(clientTimeout.statusCode, 504);

    assert.equal(StrataBoxNotFoundError, NotFoundError);
  });
});
