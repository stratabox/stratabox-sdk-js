import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  FileChangeKind,
  InvalidArgumentError,
  NotFoundError,
  SandboxGroup,
  StrataBoxClient,
  StrataBoxError,
} from "../dist/esm/index.js";
import {
  makeSandboxWire,
  sendJson,
  withMockServer,
  withRawMockServer,
} from "./helpers/mock_server.mjs";

describe("SandboxGroup concurrency, lifecycle, and rollback", () => {
  test("bounds creation concurrency, preserves order, and supports pauseAll/resumeAll/stopAll/asyncDispose", async () => {
    let activeCreates = 0;
    let peakCreates = 0;
    let seq = 0;
    const stopped = [];
    const paused = [];
    const resumed = [];

    await withMockServer(
      async ({ res, url, method, body }) => {
        if (method === "POST" && url.pathname === "/v1/sandboxes") {
          activeCreates += 1;
          peakCreates = Math.max(peakCreates, activeCreates);
          const mySeq = seq;
          seq += 1;
          await new Promise((r) => setTimeout(r, 15));
          activeCreates -= 1;
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: `stratabox-edge-01-ctr-g${mySeq}`,
              task_id: body.task_id ?? `idx-${mySeq}`,
            }),
          );
        }
        if (method === "POST" && url.pathname.endsWith("/pause")) {
          const id = url.pathname.split("/")[3];
          paused.push(id);
          return sendJson(res, 200, { sandbox_id: id, state: "PAUSED", reclaimed_bytes: 1024 });
        }
        if (method === "POST" && url.pathname.endsWith("/resume")) {
          const id = url.pathname.split("/")[3];
          resumed.push(id);
          return sendJson(res, 200, {
            sandbox_id: id,
            state: "RUNNING",
            auto_resumed: false,
            duration_ms: 5,
          });
        }
        if (method === "DELETE" && url.pathname.startsWith("/v1/sandboxes/")) {
          const id = url.pathname.split("/")[3];
          stopped.push(id);
          return sendJson(res, 200, { sandbox_id: id, state: "STOPPED" });
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: "missing" });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint });
        const specs = [0, 1, 2, 3, 4, 5].map((i) => ({
          taskId: `rollout-${i}`,
          memoryLimitMb: 256,
        }));
        const group = await client.runContainerGroup(specs, { concurrency: 2 });

        assert.ok(group instanceof SandboxGroup);
        assert.ok(Array.isArray(group));
        assert.equal(group.length, 6);
        assert.ok(peakCreates <= 2, `expected peak concurrency <= 2, got ${peakCreates}`);
        assert.deepEqual(
          group.map((s) => s.info.taskId),
          specs.map((s) => s.taskId),
        );
        assert.equal(group.map((s) => s.id) instanceof SandboxGroup, false);

        const pRes = await group.pauseAll({ concurrency: 3 });
        assert.equal(pRes.length, 6);
        assert.equal(paused.length, 6);

        const rRes = await group.resumeAll({ concurrency: 3 });
        assert.equal(rRes.length, 6);
        assert.equal(resumed.length, 6);

        await group[Symbol.asyncDispose]();
        assert.equal(stopped.length, 6);
        await group.stopAll();
        assert.equal(stopped.length, 6);
      },
    );
  });

  test("rolls back already-created sandboxes on partial group failure when cleanupOnError is true", async () => {
    let createdCount = 0;
    const deletedIds = [];

    await withMockServer(
      async ({ res, url, method, body }) => {
        if (method === "POST" && url.pathname === "/v1/sandboxes") {
          if (body.task_id === "fail-me") {
            return sendJson(res, 400, { code: "INVALID_ARGUMENT", message: "bad spec" });
          }
          createdCount += 1;
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: `stratabox-edge-01-ctr-ok${createdCount}`,
              task_id: body.task_id,
            }),
          );
        }
        if (method === "DELETE" && url.pathname.startsWith("/v1/sandboxes/")) {
          const id = url.pathname.split("/")[3];
          deletedIds.push(id);
          return sendJson(res, 200, { sandbox_id: id, state: "STOPPED" });
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: "missing" });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint, maxRetries: 0 });
        await assert.rejects(
          () =>
            client.runContainerGroup(
              [{ taskId: "ok-1" }, { taskId: "ok-2" }, { taskId: "fail-me" }, { taskId: "never" }],
              { concurrency: 1, cleanupOnError: true },
            ),
          InvalidArgumentError,
        );
        assert.deepEqual(deletedIds.sort(), [
          "stratabox-edge-01-ctr-ok1",
          "stratabox-edge-01-ctr-ok2",
        ]);
      },
    );
  });
});

describe("SandboxGroup Batch Operations & Error Isolation", () => {
  test("runShellAll, writeFileAll, refreshAll, updateNetworkRulesAll, listModifiedFilesAll, and close()", async () => {
    const execBodies = new Map();
    const writeBodies = new Map();
    const fwBodies = new Map();
    let activeExecs = 0;
    let peakExecs = 0;
    let createSeq = 0;
    const stopped = [];

    await withRawMockServer(
      async ({ res, url, method, body }) => {
        const p = url.pathname;
        if (method === "POST" && p === "/v1/sandboxes") {
          const idx = createSeq;
          createSeq += 1;
          return sendJson(
            res,
            200,
            makeSandboxWire({ sandbox_id: `stratabox-edge-01-ctr-b${idx}` }),
          );
        }
        if (method === "POST" && p.endsWith("/exec")) {
          const id = p.split("/")[3];
          activeExecs += 1;
          peakExecs = Math.max(peakExecs, activeExecs);
          await new Promise((r) => setTimeout(r, 10));
          activeExecs -= 1;
          execBodies.set(id, body);
          if (id.endsWith("b1") && body.cmd === "FAIL_ME") {
            return sendJson(res, 502, { code: "SANDBOX_FAILED", message: "boom" });
          }
          return sendJson(res, 200, {
            exit_code: 0,
            stdout: `${id}:${body.cmd}:${body.rollout_id ?? ""}:${body.step_seq ?? ""}`,
            stderr: "",
            truncated: false,
            duration_ms: 3,
          });
        }
        if (method === "POST" && p.endsWith("/files/write")) {
          const id = p.split("/")[3];
          writeBodies.set(id, body);
          return sendJson(res, 200, {
            path: body.path,
            bytes_written: Buffer.from(body.content_b64, "base64").length,
          });
        }
        if (method === "GET" && p.startsWith("/v1/sandboxes/") && !p.endsWith("/diff_files")) {
          const id = p.split("/")[3];
          if (id.endsWith("b2")) {
            return sendJson(res, 404, { code: "NOT_FOUND", message: "gone" });
          }
          return sendJson(res, 200, makeSandboxWire({ sandbox_id: id, state: "RUNNING" }));
        }
        if (method === "PATCH" && p.endsWith("/network_rules")) {
          const id = p.split("/")[3];
          fwBodies.set(id, body);
          return sendJson(res, 200, {
            sandbox_id: id,
            network_rules: body.network_rules,
            custom_network_allowlist: body.custom_network_allowlist,
          });
        }
        if (method === "GET" && p.endsWith("/diff_files")) {
          const id = p.split("/")[3];
          return sendJson(res, 200, {
            files: [{ path: `/workspace/${id}.txt`, change: "added", size_bytes: 5 }],
          });
        }
        if (method === "DELETE" && p.startsWith("/v1/sandboxes/")) {
          const id = p.split("/")[3];
          stopped.push(id);
          return sendJson(res, 200, { sandbox_id: id, state: "STOPPED" });
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: p });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint, maxRetries: 0 });
        const group = await client.runContainerGroup({ memoryLimitMb: 256 }, 3);
        assert.ok(group instanceof SandboxGroup);
        assert.equal(group.length, 3);

        const shellRes = await group.runShellAll(["cmd0", "cmd1", "cmd2"], {
          sessionId: ["s0", "s1", "s2"],
          cwd: "/workspace",
          env: { GLOBAL: "1" },
          user: "root",
          timeoutMs: [1000, 2000, 3000],
          maxOutputBytes: 4096,
          rolloutId: ["r0", "r1", "r2"],
          stepSeq: [10, 11, 12],
          idempotencyKey: ["k0", "k1", "k2"],
          stdin: ["in0", "in1", "in2"],
          background: false,
          concurrency: 2,
          returnExceptions: false,
        });
        assert.ok(peakExecs <= 2, `expected peak concurrency <= 2, got ${peakExecs}`);
        assert.equal(shellRes.length, 3);
        assert.equal(shellRes[0].stdout, "stratabox-edge-01-ctr-b0:cmd0:r0:10");
        assert.equal(shellRes[2].stdout, "stratabox-edge-01-ctr-b2:cmd2:r2:12");

        const b1Req = execBodies.get("stratabox-edge-01-ctr-b1");
        assert.equal(b1Req.session_id, "s1");
        assert.equal(b1Req.cwd, "/workspace");
        assert.equal(b1Req.env.GLOBAL, "1");
        assert.equal(b1Req.user, "root");
        assert.equal(b1Req.timeout_ms, 2000);
        assert.equal(b1Req.max_output_bytes, 4096);
        assert.equal(b1Req.rollout_id, "r1");
        assert.equal(b1Req.step_seq, 11);
        assert.equal(b1Req.idempotency_key, "k1");
        assert.equal(b1Req.stdin, "in1");

        const isolated = await group.runShellAll(["ok", "FAIL_ME", "ok"]);
        assert.equal(isolated[0].ok, true);
        assert.ok(isolated[1] instanceof StrataBoxError);
        assert.equal(isolated[2].ok, true);

        await assert.rejects(() => group.runShellAll(["only-one"]), InvalidArgumentError);

        const wAll = await group.writeFileAll(
          ["/workspace/0.txt", "/workspace/1.txt", "/workspace/2.txt"],
          ["a", "bb", "ccc"],
          { mode: 0o640, append: true, returnExceptions: false },
        );
        assert.deepEqual(
          wAll.map((w) => w.bytesWritten),
          [1, 2, 3],
        );
        assert.equal(writeBodies.get("stratabox-edge-01-ctr-b1").append, true);
        assert.equal(writeBodies.get("stratabox-edge-01-ctr-b1").mode, 0o640);

        const refreshed = await group.refreshAll();
        assert.equal(refreshed[0].sandboxId, "stratabox-edge-01-ctr-b0");
        assert.equal(refreshed[1].sandboxId, "stratabox-edge-01-ctr-b1");
        assert.ok(refreshed[2] instanceof NotFoundError);

        const fwBroadcast = await group.updateNetworkRulesAll(
          { pypi: true, npm: false },
          { customNetworkAllowlist: ["10.0.0.1:443"], returnExceptions: false },
        );
        assert.equal(fwBroadcast.length, 3);
        assert.deepEqual(fwBodies.get("stratabox-edge-01-ctr-b0").custom_network_allowlist, [
          "10.0.0.1:443",
        ]);

        const fwPer = await group.updateNetworkRulesAll(
          [{ pypi: true }, { pypi: false }, { npm: true }],
          { customNetworkAllowlist: [["a:443"], [], ["c:443"]], returnExceptions: false },
        );
        assert.deepEqual(fwPer[0].customNetworkAllowlist, ["a:443"]);
        assert.deepEqual(fwPer[1].customNetworkAllowlist, []);
        assert.deepEqual(fwPer[2].customNetworkAllowlist, ["c:443"]);

        const diffsAll = await group.listModifiedFilesAll({ returnExceptions: false });
        assert.equal(diffsAll.length, 3);
        assert.equal(diffsAll[0][0].change, FileChangeKind.ADDED);
        assert.equal(diffsAll[2][0].path, "/workspace/stratabox-edge-01-ctr-b2.txt");

        await group.close();
        assert.equal(stopped.length, 3);
      },
    );
  });
});
