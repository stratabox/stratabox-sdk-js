import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  BackendKind,
  FileChangeKind,
  GpuMode,
  LayerKind,
  QoSClass,
  Sandbox,
  SandboxState,
  StrataBoxClient,
  StreamChannel,
} from "../dist/esm/index.js";
import { makeSandboxWire, sendJson, withMockServer } from "./helpers/mock_server.mjs";

describe("Sandbox data-plane and execution endpoints", () => {
  test("exercises sandbox creation, FnCall, exec, files, HTTP proxy, streaming, pause/resume, packDiff, and firewall rules", async () => {
    const seen = [];
    let pollCalls = 0;

    await withMockServer(
      async ({ req, res, url, method, body }) => {
        seen.push({
          method,
          path: url.pathname,
          query: url.search,
          body,
          auth: req.headers.authorization,
        });
        const p = url.pathname;

        if (method === "POST" && p === "/v1/sandboxes") {
          const backend = body.backend ?? "container";
          const code = backend === "microvm" ? "uvm" : backend === "fullvm" ? "vm" : "ctr";
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: `stratabox-edge-02-${code}-112233`,
              edge_id: "edge-02",
              backend,
              task_id: body.task_id ?? null,
              qos_class: body.qos_class ?? "BE",
              idle_auto_pause_ms: body.idle_auto_pause_ms ?? null,
              network_rules: body.network_rules ?? {},
              custom_network_allowlist: body.custom_network_allowlist ?? [],
            }),
          );
        }
        if (method === "GET" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233") {
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: "stratabox-edge-02-ctr-112233",
              edge_id: "edge-02",
              state: "RUNNING",
            }),
          );
        }
        if (method === "DELETE" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233") {
          return sendJson(res, 200, {
            sandbox_id: "stratabox-edge-02-ctr-112233",
            state: "STOPPED",
          });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/exec") {
          return sendJson(res, 200, {
            exit_code: 0,
            stdout: `ran:${body.cmd}\n`,
            stderr: "",
            truncated: false,
            duration_ms: 12,
            replayed_from_log: Boolean(body.idempotency_key),
            background_pid: body.background ? 4242 : null,
          });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/files/write") {
          const decoded = Buffer.from(body.content_b64, "base64");
          return sendJson(res, 200, { path: body.path, bytes_written: decoded.length });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/files/read") {
          const content = Buffer.from("file-contents");
          return sendJson(res, 200, {
            path: body.path,
            content_b64: content.toString("base64"),
            size_bytes: content.length,
            truncated: false,
          });
        }
        if (
          method === "POST" &&
          p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/files/batch_write"
        ) {
          const count = body.tar_b64 ? 3 : body.files.length;
          return sendJson(res, 200, { files_written: count, bytes_written: 128 });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/files/list") {
          return sendJson(res, 200, {
            path: body.path,
            entries: [
              {
                name: "main.py",
                path: `${body.path}/main.py`,
                is_dir: false,
                is_symlink: false,
                size_bytes: 10,
                mode: 0o644,
                modified_at_ms: 1700000000000,
              },
            ],
          });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/files/stat") {
          return sendJson(res, 200, {
            path: body.path,
            exists: true,
            is_dir: false,
            is_file: true,
            is_symlink: false,
            size_bytes: 13,
            mode: 0o644,
            uid: 0,
            gid: 0,
            modified_at_ms: 1700000000000,
          });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/files/delete") {
          return sendJson(res, 200, { path: body.path, deleted: true });
        }
        if (method === "GET" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/diff_files") {
          return sendJson(res, 200, {
            files: [
              { path: "/workspace/a.py", change: "added", size_bytes: 10 },
              { path: "/workspace/b.py", change: "modified", size_bytes: 20 },
              { path: "/etc/old", change: "deleted", size_bytes: 0 },
              { path: "/tmp/opq", change: "opaque_dir", size_bytes: 0 },
            ],
          });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/http") {
          return sendJson(res, 200, {
            status: 200,
            headers: { "x-stratabox": "1" },
            body_b64: Buffer.from('{"ok":true}').toString("base64"),
          });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/stream/start") {
          return sendJson(res, 200, { stream_id: "str-1", session_id: body.session_id });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/stream/input") {
          return sendJson(res, 200, { accepted: true });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/stream/poll") {
          pollCalls += 1;
          if (pollCalls === 1) {
            return sendJson(res, 200, {
              stream_id: "str-1",
              frames: [
                {
                  seq: 1,
                  channel: "stdout",
                  data_b64: Buffer.from("hello ").toString("base64"),
                  eof: false,
                },
                {
                  seq: 2,
                  channel: "stderr",
                  data_b64: Buffer.from("warn").toString("base64"),
                  eof: false,
                },
              ],
              done: false,
              truncated: false,
            });
          }
          return sendJson(res, 200, {
            stream_id: "str-1",
            frames: [
              {
                seq: 2,
                channel: "stderr",
                data_b64: Buffer.from("warn").toString("base64"),
                eof: false,
              },
              {
                seq: 3,
                channel: "stdout",
                data_b64: Buffer.from("world").toString("base64"),
                eof: false,
              },
              { seq: 4, channel: "exit", exit_code: 0, eof: true },
            ],
            done: true,
            truncated: false,
          });
        }
        if (
          method === "POST" &&
          p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/sessions/s1/close"
        ) {
          return sendJson(res, 200, { session_id: "s1", closed: true, killed_processes: 2 });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/pause") {
          return sendJson(res, 200, {
            sandbox_id: "stratabox-edge-02-ctr-112233",
            state: "PAUSED",
            reclaimed_bytes: 8192,
            cgroup_reclaimed_bytes: 4096,
            advised_vma_bytes: 4096,
          });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/resume") {
          return sendJson(res, 200, {
            sandbox_id: "stratabox-edge-02-ctr-112233",
            state: "RUNNING",
            auto_resumed: false,
            duration_ms: 9,
          });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/pack_diff") {
          return sendJson(res, 200, {
            layer_id: body.layer_id ?? "ws/snap:v1",
            layer_kind: body.layer_kind,
            size_bytes: 4096,
            scrubbed_entries: 1,
          });
        }
        if (
          method === "PATCH" &&
          p === "/v1/sandboxes/stratabox-edge-02-ctr-112233/network_rules"
        ) {
          return sendJson(res, 200, {
            sandbox_id: "stratabox-edge-02-ctr-112233",
            network_rules: body.network_rules,
            custom_network_allowlist: body.custom_network_allowlist,
          });
        }
        if (method === "POST" && p === "/v1/fncall/invoke") {
          return sendJson(res, 200, {
            exit_code: 0,
            stdout: "42\n",
            stderr: "",
            truncated: false,
            compile_duration_ms: 2,
            run_duration_ms: 3,
            warm_hit: true,
            edge_id: "edge-01",
          });
        }

        return sendJson(res, 404, { code: "NOT_FOUND", message: `unhandled ${method} ${p}` });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint, token: "my-token" });
        try {
          const sbx = await client.runContainer({
            containerImage: "base:default",
            workspaceLayers: ["ws/repo:v1"],
            toolkitLayers: ["tk/harness:v1"],
            memoryLimitMb: 512,
            cpuCoresLimit: 1.5,
            qosClass: QoSClass.LS,
            idleAutoPauseMs: 5000,
            networkRules: { pypi: true, npm: false },
            taskId: "t-1",
            env: { FOO: "bar" },
          });
          assert.equal(sbx.id, "stratabox-edge-02-ctr-112233");
          assert.equal(sbx.edgeId, "edge-02");
          assert.equal(sbx.backend, BackendKind.CONTAINER);
          assert.equal(sbx.info.idleAutoPauseMs, 5000);

          const createReq = seen.find((r) => r.method === "POST" && r.path === "/v1/sandboxes");
          assert.equal(createReq.auth, "Bearer my-token");
          assert.equal(createReq.body.cpu_cores_limit, 2);
          assert.equal(createReq.body.idle_auto_pause_ms, 5000);

          const uvm = await client.runMicroVm({ enableDockerDisk: true });
          assert.equal(uvm.backend, BackendKind.MICROVM);
          const vm = await client.runVm({ vmImage: "base:ubuntu" });
          assert.equal(vm.backend, BackendKind.FULLVM);
          const anySbx = await client.runSandbox({ backend: "microvm", baseLayer: "base:default" });
          assert.equal(anySbx.backend, BackendKind.MICROVM);

          const fnRes = await client.runFnCall({
            language: "python",
            code: "print(42)",
            files: { "a.txt": "hello", "bin.dat": new Uint8Array([1, 2, 3]) },
            stdin: "input",
            useWarmPython: true,
            gpuMode: GpuMode.SHARED,
          });
          assert.equal(fnRes.ok, true);
          assert.equal(fnRes.durationMs, 5);
          assert.equal(fnRes.warmHit, true);
          const fnReq = seen.find((r) => r.path === "/v1/fncall/invoke");
          assert.equal(fnReq.body.files["a.txt"], "hello");
          assert.equal(
            fnReq.body.files_b64["bin.dat"],
            Buffer.from([1, 2, 3]).toString("base64"),
          );

          await sbx.refresh();
          const execRes = await sbx.runShell("echo hi", {
            sessionId: "s1",
            cwd: "/workspace",
            rolloutId: "r1",
            stepSeq: 1,
            idempotencyKey: "k1",
            background: true,
          });
          assert.equal(execRes.ok, true);
          assert.equal(execRes.replayedFromLog, true);
          assert.equal(execRes.backgroundPid, 4242);

          const wRes = await sbx.writeFile("/workspace/x.txt", "abc", { mode: 0o600 });
          assert.equal(wRes.bytesWritten, 3);
          assert.equal(await sbx.readText("/workspace/x.txt"), "file-contents");
          const rawBytes = await sbx.readFile("/workspace/x.txt", { offset: 0, maxBytes: 100 });
          assert.equal(Buffer.from(rawBytes).toString("utf8"), "file-contents");

          const bwRes = await sbx.writeFiles({
            "/workspace/a.py": "print(1)",
            "/workspace/b.bin": new Uint8Array([9, 8]),
          });
          assert.equal(bwRes.filesWritten, 2);

          const tarRes = await sbx.uploadTar(
            new Uint8Array([0x1f, 0x8b, 0x08]),
            "/workspace/unpacked",
          );
          assert.equal(tarRes.filesWritten, 3);

          const listedFiles = await sbx.listFiles("/workspace");
          assert.equal(listedFiles.entries.length, 1);
          assert.equal(listedFiles.entries[0].name, "main.py");

          const st = await sbx.statFile("/workspace/x.txt");
          assert.equal(st.exists, true);
          assert.equal(st.isFile, true);

          const del = await sbx.deleteFile("/workspace/x.txt", true);
          assert.equal(del.deleted, true);

          const diffs = await sbx.listModifiedFiles();
          assert.deepEqual(
            diffs.map((d) => [d.path, d.change, d.kind]),
            [
              ["/workspace/a.py", FileChangeKind.ADDED, FileChangeKind.ADDED],
              ["/workspace/b.py", FileChangeKind.MODIFIED, FileChangeKind.MODIFIED],
              ["/etc/old", FileChangeKind.DELETED, FileChangeKind.DELETED],
              ["/tmp/opq", FileChangeKind.OPAQUE_DIR, FileChangeKind.OPAQUE_DIR],
            ],
          );

          const httpRes = await sbx.httpRequest("GET", "http://127.0.0.1:8080/health");
          assert.equal(httpRes.status, 200);
          assert.deepEqual(httpRes.json(), { ok: true });

          const frames = [];
          for await (const frame of sbx.streamShell("cat", { stdin: "hi\n", waitMs: 50 })) {
            frames.push(frame);
          }
          assert.deepEqual(
            frames.map((f) => [f.seq, f.channel, f.text, f.exitCode]),
            [
              [1, StreamChannel.STDOUT, "hello ", undefined],
              [2, StreamChannel.STDERR, "warn", undefined],
              [3, StreamChannel.STDOUT, "world", undefined],
              [4, StreamChannel.EXIT, "", 0],
            ],
          );

          const closed = await sbx.closeSession("s1");
          assert.equal(closed.closed, true);
          assert.equal(closed.killedProcesses, 2);

          const paused = await sbx.pause();
          assert.equal(paused.state, SandboxState.PAUSED);
          assert.equal(paused.reclaimedBytes, 8192);
          assert.equal(sbx.state, SandboxState.PAUSED);

          await sbx.runShell("echo auto-resume");
          assert.equal(sbx.state, SandboxState.RUNNING);

          const resumed = await sbx.resume();
          assert.equal(resumed.state, SandboxState.RUNNING);

          const packed = await sbx.packDiff({
            layerId: "ws/snap:v2",
            layerKind: LayerKind.WORKSPACE,
            scrubPaths: ["/root/.bash_history"],
            scrubBuilderUid: 1000,
          });
          assert.equal(packed.layerId, "ws/snap:v2");
          assert.equal(packed.scrubbedEntries, 1);

          const fw = await sbx.updateNetworkRules(
            { pypi: false, npm: true },
            { customNetworkAllowlist: ["10.0.0.1:443"] },
          );
          assert.equal(fw.networkRules.npm, true);
          assert.deepEqual(sbx.info.customNetworkAllowlist, ["10.0.0.1:443"]);

          await sbx[Symbol.asyncDispose]();
          assert.equal(sbx.state, SandboxState.STOPPED);
        } finally {
          await client[Symbol.asyncDispose]();
          assert.equal(client.isClosed, true);
        }
      },
    );
  });

  test("server-first edgeId and backend resolution with O(1) ID fallback", () => {
    const dummyTransport = {
      async requestJson() {
        return {};
      },
    };

    const serverFirst = new Sandbox(dummyTransport, {
      sandboxId: "custom-opaque-id",
      edgeId: "edge-server",
      backend: BackendKind.MICROVM,
      state: SandboxState.RUNNING,
      projectId: "root",
      qosClass: QoSClass.BE,
      memoryLimitMb: 512,
      cpuCoresLimit: 2,
      ttlRunningStop: 300,
      ttlMaxLifetime: 14400,
      initUser: "root",
      workspaceLayers: [],
      toolkitLayers: [],
      networkRules: {},
      customNetworkAllowlist: [],
      createdAtMs: 0,
      lastActiveAtMs: 0,
    });
    assert.equal(serverFirst.edgeId, "edge-server");
    assert.equal(serverFirst.backend, BackendKind.MICROVM);

    const fallback = new Sandbox(dummyTransport, {
      sandboxId: "stratabox-edge-fallback-uvm-99aa",
      edgeId: "",
      backend: BackendKind.MICROVM,
      state: SandboxState.RUNNING,
      projectId: "root",
      qosClass: QoSClass.BE,
      memoryLimitMb: 512,
      cpuCoresLimit: 2,
      ttlRunningStop: 300,
      ttlMaxLifetime: 14400,
      initUser: "root",
      workspaceLayers: [],
      toolkitLayers: [],
      networkRules: {},
      customNetworkAllowlist: [],
      createdAtMs: 0,
      lastActiveAtMs: 0,
    });
    assert.equal(fallback.edgeId, "edge-fallback");
  });
});
