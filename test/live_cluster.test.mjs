import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import {
  AlreadyExistsError,
  BackendKind,
  ErrorCode,
  FileChangeKind,
  LayerKind,
  Permission,
  QoSClass,
  QuotaExceededError,
  SandboxState,
  StrataBoxClient,
  StreamChannel,
  discoverDaemonBinary,
  extractEdgeId,
  localCluster,
  packDirectoryToTarGz,
} from "../dist/esm/index.js";

const ENDPOINT = process.env.STRATABOX_ENDPOINT;
const TOKEN = process.env.STRATABOX_TOKEN ?? "stratabox-root-token";
const SKIP = !ENDPOINT;

function uniqueSuffix() {
  return randomBytes(4).toString("hex");
}

describe("Live StrataBox Cluster E2E (STRATABOX_ENDPOINT)", { skip: SKIP }, () => {
  test("healthz, fleet snapshot (including FnCall telemetry), and stateless FnCall (env + outputFiles + warm Python)", async () => {
    const client = new StrataBoxClient({ endpoint: ENDPOINT, token: TOKEN });
    try {
      const health = await client.healthz();
      assert.equal(health.status, "ok");

      const warm1 = await client.runFnCall({
        language: "python",
        code: "import math\nopen('js_dirty.txt', 'w').write('x')\nprint(math.factorial(8))",
        useWarmPython: true,
        taskId: "js-e2e-fncall",
      });
      assert.equal(warm1.ok, true, warm1.stderr);
      assert.equal(warm1.stdout.trim(), "40320");
      assert.equal(warm1.warmHit, true);
      assert.ok(warm1.edgeId.length > 0);
      assert.equal(warm1.retryCount, 0);
      assert.ok(warm1.placementRetries >= 0);

      const warm2 = await client.runFnCall({
        language: "python",
        code: "import os\nprint(os.path.exists('js_dirty.txt'))",
        useWarmPython: true,
      });
      assert.equal(warm2.ok, true, warm2.stderr);
      assert.equal(warm2.stdout.trim(), "False");

      const sub = await client.runFnCall({
        language: "python",
        code:
          "import os, sys; sys.path.insert(0, '.')\n" +
          "import helper\n" +
          "open('artifact.txt', 'w').write(os.environ.get('E2E_ENV', 'missing'))\n" +
          "print(helper.mul(int(sys.stdin.read().strip()), 7))",
        files: { "helper.py": "def mul(a, b):\n    return a * b\n" },
        env: { E2E_ENV: "ENV_OK" },
        stdin: "6\n",
        useWarmPython: false,
        returnWorkspaceFiles: true,
      });
      assert.equal(sub.ok, true, sub.stderr);
      assert.equal(sub.stdout.trim(), "42");
      if (sub.outputFiles["artifact.txt"]) {
        assert.equal(Buffer.from(sub.outputFiles["artifact.txt"]).toString("utf8"), "ENV_OK");
      }

      const fleet = await client.getFleet();
      assert.ok(fleet.edges.length >= 1, "expected at least one registered edge");
      assert.ok(fleet.edges.some((e) => e.healthy), "expected at least one healthy edge");
      assert.ok(fleet.totalPausedSandboxes >= 0);
      assert.ok(fleet.totalAutoPauseCount >= 0);
      assert.ok(fleet.totalAutoResumeCount >= 0);
      assert.ok(fleet.totalReclaimedBytes >= 0);
      assert.ok(fleet.totalPausedGibHoursSaved >= 0);
      assert.ok(fleet.totalFncallInvocations >= 0);
      assert.ok(fleet.totalFncallWarmHits >= 0);
    } finally {
      await client[Symbol.asyncDispose]();
    }
  });

  test("layer CRUD + uploadLayerStream + SandboxGroup batch operations", async () => {
    const client = new StrataBoxClient({ endpoint: ENDPOINT, token: TOKEN });
    const suffix = uniqueSuffix();
    const layerId = `ws/js-e2e-${suffix}:v1`;
    const streamLayerId = `ws/js-e2e-stream-${suffix}:v1`;
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "stratabox-js-layer-"));

    try {
      await mkdir(path.join(tmpDir, "workspace", "js_uploaded", "bin"), { recursive: true });
      await writeFile(
        path.join(tmpDir, "workspace", "js_uploaded", "hello.txt"),
        `JS_LAYER_OK_${suffix}\n`,
        "utf8",
      );
      const toolPath = path.join(tmpDir, "workspace", "js_uploaded", "bin", "check.sh");
      await writeFile(toolPath, "#!/bin/sh\necho JS_SCRIPT_EXEC_OK\n", "utf8");
      await chmod(toolPath, 0o755);

      assert.equal(await client.layerExists(layerId), false);

      const uploaded = await client.uploadLayer(layerId, tmpDir, { kind: LayerKind.WORKSPACE });
      assert.equal(uploaded.layerId, layerId);
      assert.equal(uploaded.kind, LayerKind.WORKSPACE);
      assert.ok(uploaded.sizeBytes > 0);
      assert.equal(uploaded.sha256.length, 64);

      // Streaming upload via AsyncIterable
      const gzBytes = await packDirectoryToTarGz(tmpDir);
      async function* chunkGen() {
        const mid = Math.floor(gzBytes.length / 2);
        yield gzBytes.subarray(0, mid);
        yield gzBytes.subarray(mid);
      }
      const streamed = await client.uploadLayerStream(streamLayerId, chunkGen(), {
        kind: LayerKind.WORKSPACE,
        format: "rootfs_tar",
      });
      assert.equal(streamed.layerId, streamLayerId);
      assert.ok(streamed.sizeBytes > 0);

      assert.equal(await client.layerExists(layerId), true);

      await assert.rejects(
        () => client.uploadLayer(layerId, tmpDir, { kind: LayerKind.WORKSPACE, overwrite: false }),
        (err) => {
          assert.ok(err instanceof AlreadyExistsError);
          assert.equal(err.statusCode, 409);
          assert.equal(err.code, ErrorCode.ALREADY_EXISTS);
          return true;
        },
      );

      const fetched = await client.getLayer(layerId);
      assert.equal(fetched.layerId, layerId);

      const listed = await client.listLayers({ prefix: `ws/js-e2e-${suffix}` });
      assert.ok(listed.some((l) => l.layerId === layerId));

      const group = await client.runContainerGroup(
        {
          baseLayer: "base:default",
          workspaceLayers: [layerId],
          memoryLimitMb: 256,
          cpuCoresLimit: 1,
          qosClass: QoSClass.LS,
          initDirs: ["/logs/js_agent", "/artifacts/js_out"],
          taskId: `js-e2e-group-${suffix}`,
        },
        2,
      );
      try {
        assert.equal(group.length, 2);

        const writeAll = await group.writeFileAll(
          "/logs/js_agent/note.txt",
          ["note-0", "note-1"],
          { returnExceptions: false },
        );
        assert.equal(writeAll.length, 2);

        const outputs = await group.runShellAll(
          "cat /workspace/js_uploaded/hello.txt && /workspace/js_uploaded/bin/check.sh && cat /logs/js_agent/note.txt",
          {
            rolloutId: ["r0", "r1"],
            stepSeq: [1, 2],
            returnExceptions: false,
          },
        );
        for (let i = 0; i < outputs.length; i += 1) {
          assert.equal(group[i].backend, BackendKind.CONTAINER);
          assert.equal(group[i].edgeId, extractEdgeId(group[i].id));
          assert.equal(outputs[i].ok, true, outputs[i].stderr);
          assert.match(outputs[i].stdout, new RegExp(`JS_LAYER_OK_${suffix}`));
          assert.match(outputs[i].stdout, /JS_SCRIPT_EXEC_OK/);
          assert.match(outputs[i].stdout, new RegExp(`note-${i}`));
        }

        const refreshedAll = await group.refreshAll({ returnExceptions: false });
        assert.equal(refreshedAll.length, 2);

        const diffsAll = await group.listModifiedFilesAll({ returnExceptions: false });
        assert.equal(diffsAll.length, 2);
        assert.ok(diffsAll[0].some((d) => d.path === "/logs/js_agent/note.txt"));

        const fwAll = await group.updateNetworkRulesAll(
          { pypi: false },
          { returnExceptions: false },
        );
        assert.equal(fwAll.length, 2);
      } finally {
        await group[Symbol.asyncDispose]();
      }

      const deleted = await client.deleteLayer(layerId);
      assert.equal(deleted.layerId, layerId);
      assert.equal(deleted.deleted, true);
      assert.equal(await client.layerExists(layerId), false);
      await client.deleteLayer(streamLayerId);
    } finally {
      for (const id of [layerId, streamLayerId]) {
        try {
          await client.deleteLayer(id);
        } catch {
          // Best-effort cleanup
        }
      }
      await rm(tmpDir, { recursive: true, force: true });
      await client[Symbol.asyncDispose]();
    }
  });

  test("container writeFiles, uploadTar, downloadTar/downloadDir, listModifiedFiles, streamShell, streamKill, pause + auto-resume", async () => {
    const client = new StrataBoxClient({ endpoint: ENDPOINT, token: TOKEN });
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "stratabox-js-tar-"));

    try {
      await mkdir(path.join(tmpDir, "pkg"), { recursive: true });
      await writeFile(path.join(tmpDir, "main.py"), "print('TAR_MAIN_OK')\n", "utf8");
      await writeFile(path.join(tmpDir, "pkg", "util.py"), "VAL = 99\n", "utf8");

      const sbx = await client.runContainer({
        baseLayer: "base:default",
        memoryLimitMb: 256,
        cpuCoresLimit: 1,
        initDirs: ["/logs/dl_test"],
        taskId: `js-e2e-data-${uniqueSuffix()}`,
      });

      try {
        const bw = await sbx.writeFiles({
          "/workspace/a.py": "print('A_OK')\n",
          "/workspace/sub/b.py": "print('B_OK')\n",
          "/logs/dl_test/trace.txt": "TRACE_OK\n",
        });
        assert.equal(bw.filesWritten, 3);
        assert.ok(bw.bytesWritten > 0);

        const ut = await sbx.uploadTar(tmpDir, "/workspace/tar_repo");
        assert.ok(ut.filesWritten >= 2);

        // downloadDir safe extraction
        const dlOut = path.join(tmpDir, "downloaded_logs");
        const dlMeta = await sbx.downloadDir("/logs/dl_test", dlOut);
        assert.ok(dlMeta.fileCount >= 1);
        assert.equal(await readFile(path.join(dlOut, "trace.txt"), "utf8"), "TRACE_OK\n");

        const runRes = await sbx.runShell(
          "python3 /workspace/a.py && python3 /workspace/sub/b.py && python3 /workspace/tar_repo/main.py",
        );
        assert.equal(runRes.ok, true, runRes.stderr);
        assert.match(runRes.stdout, /A_OK/);
        assert.match(runRes.stdout, /B_OK/);
        assert.match(runRes.stdout, /TAR_MAIN_OK/);

        const diffs = await sbx.listModifiedFiles();
        const byPath = new Map(diffs.map((d) => [d.path, d]));
        assert.equal(byPath.get("/workspace/a.py")?.change, FileChangeKind.ADDED);
        assert.equal(byPath.get("/workspace/a.py")?.kind, FileChangeKind.ADDED);
        assert.equal(byPath.get("/workspace/sub/b.py")?.change, FileChangeKind.ADDED);
        assert.equal(byPath.get("/workspace/tar_repo/main.py")?.change, FileChangeKind.ADDED);
        assert.equal(byPath.get("/workspace/tar_repo/pkg/util.py")?.change, FileChangeKind.ADDED);

        // Interactive streaming shell
        let streamedStdout = "";
        let exitCode = null;
        for await (const frame of sbx.streamShell(
          "python3 -c \"import sys; print('JS_STREAM:' + sys.stdin.read().strip().upper())\"",
          { stdin: "hello_stratabox\n", stdinEof: true },
        )) {
          if (frame.channel === StreamChannel.STDOUT) {
            streamedStdout += frame.text;
          } else if (frame.channel === StreamChannel.EXIT) {
            exitCode = frame.exitCode;
          }
        }
        assert.match(streamedStdout, /JS_STREAM:HELLO_STRATABOX/);
        assert.equal(exitCode, 0);

        // streamKill on a long-running stream
        const longStream = await sbx.streamStart("sleep 30");
        const killed = await sbx.streamKill(longStream.streamId, 9);
        assert.equal(killed.streamId, longStream.streamId);
        assert.equal(killed.killed, true);

        // Pause + transparent auto-resume on runShell
        await sbx.writeFile("/tmp/pause_marker.txt", "SURVIVED_PAUSE");
        const paused = await sbx.pause();
        assert.equal(paused.state, SandboxState.PAUSED);
        assert.equal(sbx.state, SandboxState.PAUSED);

        const resumedOut = await sbx.runShell("cat /tmp/pause_marker.txt && echo AUTO_RESUMED_OK");
        assert.equal(resumedOut.ok, true, resumedOut.stderr);
        assert.match(resumedOut.stdout, /SURVIVED_PAUSE/);
        assert.match(resumedOut.stdout, /AUTO_RESUMED_OK/);
        assert.equal(resumedOut.autoResumed, true);
        assert.ok(resumedOut.autoResumeMs >= 0);
        assert.equal(resumedOut.retryCount, 0);
        assert.equal(sbx.state, SandboxState.RUNNING);

        const refreshed = await sbx.refresh();
        assert.ok(refreshed.pauseCount >= 1);
        assert.ok(refreshed.resumeCount >= 1);
        assert.ok(refreshed.autoResumeCount >= 1);
        assert.ok(refreshed.reclaimedBytes >= 0);
        assert.ok(refreshed.totalPausedMs >= 0);
      } finally {
        await sbx[Symbol.asyncDispose]();
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
      await client[Symbol.asyncDispose]();
    }
  });

  test("IAM project quotas, listSandboxes, and stopProjectSandboxes", async () => {
    const rootClient = new StrataBoxClient({ endpoint: ENDPOINT, token: TOKEN });
    const projectId = `proj-js-e2e-${uniqueSuffix()}`;

    try {
      const created = await rootClient.createProject({
        name: "JS SDK E2E Project",
        projectId,
        quotas: {
          maxSandboxesTotal: 2,
          maxCpuCores: 4,
          maxMemoryMb: 1024,
          maxSandboxesPerBackend: { container: 2 },
        },
        permissions: [Permission.CREATE, Permission.DELETE, Permission.PAUSE],
        issueInitialToken: true,
      });
      assert.ok(created.initialToken, "expected initial token for subproject");

      const projClient = new StrataBoxClient({
        endpoint: ENDPOINT,
        token: created.initialToken,
        maxRetries: 0,
      });

      try {
        const s1 = await projClient.runContainer({ memoryLimitMb: 256, cpuCoresLimit: 1, taskId: "js-ops" });
        const s2 = await projClient.runContainer({ memoryLimitMb: 256, cpuCoresLimit: 1, taskId: "js-ops" });

        await assert.rejects(
          () => projClient.runContainer({ memoryLimitMb: 256, cpuCoresLimit: 1 }),
          QuotaExceededError,
        );

        const listed = await rootClient.listSandboxes({ projectId });
        assert.deepEqual(
          listed.map((s) => s.sandboxId).sort(),
          [s1.id, s2.id].sort(),
        );

        const stopped = await rootClient.stopProjectSandboxes(projectId);
        assert.deepEqual([...stopped.stoppedIds].sort(), [s1.id, s2.id].sort());
        assert.equal(stopped.stoppedCount, 2);
        assert.deepEqual(stopped.failed, {});

        const listedAfter = await rootClient.listSandboxes({ projectId });
        assert.equal(listedAfter.length, 0);

        const s3 = await projClient.runContainer({ memoryLimitMb: 256, cpuCoresLimit: 1 });
        try {
          const chk = await s3.runShell("echo QUOTA_RELEASED_OK");
          assert.equal(chk.ok, true);
          assert.equal(chk.stdout.trim(), "QUOTA_RELEASED_OK");
        } finally {
          await s3[Symbol.asyncDispose]();
        }
      } finally {
        await rootClient.stopProjectSandboxes(projectId);
        await projClient[Symbol.asyncDispose]();
      }
    } finally {
      await rootClient[Symbol.asyncDispose]();
    }
  });

  test("localCluster() spawns and cleanly tears down a real local daemon cluster", async (t) => {
    try {
      discoverDaemonBinary();
    } catch {
      t.skip("stratabox-daemon binary not available");
      return;
    }
    const cluster = await localCluster({ edges: 1 });
    try {
      const health = await cluster.client.healthz();
      assert.equal(health.status, "ok");
      const sbx = await cluster.client.runContainer({ memoryLimitMb: 256, cpuCoresLimit: 1 });
      try {
        const out = await sbx.runShell("echo LOCAL_CLUSTER_JS_OK");
        assert.equal(out.ok, true, out.stderr);
        assert.equal(out.stdout.trim(), "LOCAL_CLUSTER_JS_OK");
      } finally {
        await sbx[Symbol.asyncDispose]();
      }
    } finally {
      await cluster[Symbol.asyncDispose]();
    }
  });

  test("fork, connectPty, previewUrl, knowledgeCutoff, and Direct-Edge raw streams", async () => {
    const client = new StrataBoxClient({ endpoint: ENDPOINT, token: TOKEN });
    try {
      const sbx = await client.runContainer({
        baseLayer: "base:default",
        memoryLimitMb: 256,
        cpuCoresLimit: 1,
        knowledgeCutoff: "2025-03-01",
        blockedRepos: ["django/django"],
        taskId: `js-e2e-stream-${uniqueSuffix()}`,
      });
      try {
        assert.equal(sbx.info.knowledgeCutoff, "2025-03-01");
        assert.deepEqual(sbx.info.blockedRepos, ["django/django"]);
        assert.equal(
          sbx.previewUrl(8000, "sandbox.yourdomain.com"),
          `https://8000-${sbx.id}.sandbox.yourdomain.com`,
        );

        // Interactive WebSocket PTY
        const pty = await sbx.connectPty({ cmd: "/bin/sh", cols: 80, rows: 24 });
        try {
          await pty.resize(120, 40);
          await pty.send("echo LIVE_PTY_JS_OK\nexit 0\n");
          let ptyOut = "";
          for await (const ev of pty) {
            if (ev.type === "output") ptyOut += ev.text;
          }
          assert.match(ptyOut, /LIVE_PTY_JS_OK/);
          assert.equal(pty.exitCode, 0);
        } finally {
          await pty[Symbol.asyncDispose]();
        }

        // Direct-Edge HMAC transfer ticket + zero-copy raw binary stream + frozen zero-wake
        const rawBytes = new Uint8Array(32768);
        for (let i = 0; i < rawBytes.length; i += 1) rawBytes[i] = (i * 7) & 0xff;
        const ticket = await sbx.createTransferTicket({ ttlSecs: 120 });
        assert.equal(ticket.sandboxId, sbx.id);
        assert.ok(ticket.ticket.length > 0);

        await sbx.pause();
        assert.equal(sbx.state, SandboxState.PAUSED);

        const wr = await sbx.uploadFileStream("/workspace/raw_dir/blob.bin", rawBytes, {
          directEdge: true,
        });
        assert.equal(wr.bytesWritten, rawBytes.length);
        assert.equal(sbx.state, SandboxState.PAUSED);

        const dl = await sbx.downloadFileStream("/workspace/raw_dir/blob.bin", {
          directEdge: true,
        });
        assert.equal(dl.autoResumed, false);
        assert.deepEqual(Buffer.from(await dl.collectBytes()), Buffer.from(rawBytes));
        assert.equal(sbx.state, SandboxState.PAUSED);

        const tarStream = await sbx.downloadTarStream("/workspace/raw_dir", { directEdge: true });
        const tarBytes = await tarStream.collectBytes();
        assert.ok(tarBytes.byteLength > 0);

        await sbx.resume();

        // Parallel Universe Fork
        await sbx.writeFile("/workspace/seed.txt", "fork-parent-seed");
        const clones = await sbx.fork(2);
        try {
          assert.equal(clones.length, 2);
          assert.equal(clones.parentId, sbx.id);
          await clones[0].writeFile("/workspace/seed.txt", "clone-0-mutated");
          assert.equal(await clones[0].readText("/workspace/seed.txt"), "clone-0-mutated");
          assert.equal(await clones[1].readText("/workspace/seed.txt"), "fork-parent-seed");
        } finally {
          await clones[Symbol.asyncDispose]();
        }
      } finally {
        await sbx[Symbol.asyncDispose]();
      }
    } finally {
      await client[Symbol.asyncDispose]();
    }
  });
});
