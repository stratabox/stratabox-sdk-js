import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  BackendKind,
  QoSClass,
  SnapshotKind,
  SnapshotRestoreMode,
  StrataBoxClient,
  unlimitedProjectQuotas,
} from "../dist/esm/index.js";
import { makeSandboxWire, sendJson, withRawMockServer } from "./helpers/mock_server.mjs";

describe("Wire Models: RunArgs, FnCall, OCI Config, Snapshots, Fleet Telemetry", () => {
  test("serializes initDirs, cpuMillicores, scratchQuotaMb, dnsServers, applyOciConfig, snapshot fields, FnCall env/outputFiles, OCI layers, and Fleet telemetry", async () => {
    const requests = [];

    await withRawMockServer(
      async ({ res, url, method, body }) => {
        requests.push({ method, path: url.pathname, body });
        const p = url.pathname;

        if (method === "POST" && p === "/v1/sandboxes") {
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: "stratabox-edge-01-ctr-snap1",
              backend: body.backend,
            }),
          );
        }
        if (method === "POST" && p === "/v1/fncall/invoke") {
          return sendJson(res, 200, {
            exit_code: 0,
            stdout: "ok",
            stderr: "",
            truncated: false,
            compile_duration_ms: 1,
            run_duration_ms: 2,
            warm_hit: true,
            edge_id: "edge-01",
            output_files_b64: {
              "result.bin": Buffer.from([0xde, 0xad, 0xbe, 0xef]).toString("base64"),
            },
          });
        }
        if (method === "POST" && p === "/v1/layers/import_oci") {
          return sendJson(res, 200, {
            layer_id: body.layer_id,
            kind: "base",
            size_bytes: 102400,
            sha256: "c".repeat(64),
            edge_ids: ["edge-01"],
            oci_config: {
              env: ["PATH=/usr/bin:/bin", "APP_ENV=prod"],
              working_dir: "/app",
              user: "appuser",
              entrypoint: ["/bin/sh", "-c"],
              cmd: ["python3", "main.py"],
              labels: { "org.example": "1" },
              architecture: "amd64",
              os: "linux",
            },
          });
        }
        if (method === "GET" && p === "/v1/watcher/fleet") {
          return sendJson(res, 200, {
            version: 9,
            timestamp_ms: 1700000000000,
            on_prem_utilization: 0.35,
            total_fncall_warm_hits: 42,
            total_fncall_invocations: 50,
            edges: [
              {
                edge_id: "edge-01",
                healthy: true,
                endpoint: "http://127.0.0.1:9001",
                is_cloud: false,
                supported_backends: ["container", "fncall"],
                cpu_utilization: 0.25,
                memory_used_mb: 512,
                memory_total_mb: 16384,
                active_sandboxes: 1,
                max_sandboxes: 64,
                fncall_warm_pool: 4,
                fncall_warm_hits: 42,
                fncall_invocations: 50,
                host_resources: {
                  host_cpu_utilization: 0.22,
                  mem_available_mb: 12000,
                  mem_total_mb: 16384,
                  swap_free_mb: 1024,
                  swap_total_mb: 2048,
                  disk_available_mb: 50000,
                  disk_total_mb: 100000,
                  inode_free_pct: 98.5,
                },
              },
            ],
          });
        }
        if (method === "POST" && p === "/v1/sandboxes/stratabox-edge-01-ctr-snap1/snapshots") {
          return sendJson(res, 200, {
            snapshot: {
              snapshot_id: body.snapshot_id ?? "snap-1",
              source_sandbox_id: "stratabox-edge-01-ctr-snap1",
              edge_id: "edge-01",
              backend: "microvm",
              snapshot_kind: body.snapshot_kind,
              mem_size_bytes: 134217728,
              dirty_bytes: 4096,
              memory_limit_mb: 512,
              cpu_cores_limit: 2,
              created_at_ms: 1700000000000,
              labels: body.labels ?? {},
            },
            duration_ms: 18,
          });
        }
        if (method === "GET" && p === "/v1/snapshots") {
          return sendJson(res, 200, {
            snapshots: [
              {
                snapshot_id: "snap-1",
                source_sandbox_id: "stratabox-edge-01-ctr-snap1",
                edge_id: "edge-01",
                backend: "microvm",
                snapshot_kind: "full",
                mem_size_bytes: 134217728,
                dirty_bytes: 0,
                memory_limit_mb: 512,
                cpu_cores_limit: 2,
                created_at_ms: 1700000000000,
                labels: { step: "1" },
              },
            ],
          });
        }
        if (method === "GET" && p === "/v1/snapshots/snap-1") {
          return sendJson(res, 200, {
            snapshot_id: "snap-1",
            source_sandbox_id: "stratabox-edge-01-ctr-snap1",
            edge_id: "edge-01",
            backend: "microvm",
            snapshot_kind: "full",
            mem_size_bytes: 134217728,
            dirty_bytes: 0,
            memory_limit_mb: 512,
            cpu_cores_limit: 2,
            created_at_ms: 1700000000000,
            labels: {},
          });
        }
        if (method === "POST" && p === "/v1/snapshots/snap-1/clone") {
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: "stratabox-edge-01-uvm-cloned1",
              backend: "microvm",
              qos_class: body.qos_class ?? "BE",
            }),
          );
        }
        if (method === "DELETE" && p === "/v1/snapshots/snap-1") {
          return sendJson(res, 200, { snapshot_id: "snap-1", deleted: true });
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: p });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint });

        const sbx = await client.runContainer({
          baseLayer: "base:default",
          cpuMillicores: 1500,
          scratchQuotaMb: 2048,
          dnsServers: ["1.1.1.1", "8.8.8.8"],
          applyOciConfig: false,
          initDirs: [" /logs/agent ", "", "/artifacts"],
          fromSnapshotId: "snap-base",
          snapshotRestoreMode: SnapshotRestoreMode.UFFD,
        });
        const createBody = requests[0].body;
        assert.equal(createBody.cpu_millicores, 1500);
        assert.equal(createBody.cpu_cores_limit, 2);
        assert.equal(createBody.scratch_quota_mb, 2048);
        assert.deepEqual(createBody.dns_servers, ["1.1.1.1", "8.8.8.8"]);
        assert.equal(createBody.apply_oci_config, false);
        assert.deepEqual(createBody.init_dirs, ["/logs/agent", "/artifacts"]);
        assert.equal(createBody.from_snapshot_id, "snap-base");
        assert.equal(createBody.snapshot_restore_mode, "uffd");

        await client.runMicroVm({ cpuCoresLimit: 0.5 }, { initDirs: ["/custom/dir"] });
        const uvmBody = requests[1].body;
        assert.equal(uvmBody.cpu_cores_limit, 1);
        assert.equal(uvmBody.cpu_millicores, 500);
        assert.equal(uvmBody.apply_oci_config, true);
        assert.deepEqual(uvmBody.init_dirs, ["/custom/dir"]);

        const fnRes = await client.runFnCall({
          language: "python",
          code: "print('hi')",
          env: { MY_VAR: "123" },
          returnWorkspaceFiles: true,
        });
        const fnBody = requests.find((r) => r.path === "/v1/fncall/invoke").body;
        assert.deepEqual(fnBody.env, { MY_VAR: "123" });
        assert.equal(fnBody.return_workspace_files, true);
        assert.deepEqual(Array.from(fnRes.outputFiles["result.bin"]), [0xde, 0xad, 0xbe, 0xef]);

        const ociLayer = await client.importOciLayer("base/app:v1", "docker:python:3.12-slim", {
          imageRef: "python:3.12-slim",
          multiDevice: true,
          overwrite: true,
          pullIfMissing: false,
        });
        assert.equal(ociLayer.layerId, "base/app:v1");
        assert.equal(ociLayer.ociConfig.workingDir, "/app");
        assert.equal(ociLayer.ociConfig.user, "appuser");
        assert.equal(ociLayer.ociConfig.env.APP_ENV, "prod");
        assert.deepEqual(ociLayer.ociConfig.entrypoint, ["/bin/sh", "-c"]);
        assert.equal(ociLayer.ociConfig.architecture, "amd64");

        const fleet = await client.getFleetSnapshot();
        assert.equal(fleet.totalFncallWarmHits, 42);
        assert.equal(fleet.totalFncallInvocations, 50);
        assert.equal(fleet.edges[0].fncallWarmPool, 4);
        assert.equal(fleet.edges[0].fncallWarmHits, 42);
        assert.equal(fleet.edges[0].fncallInvocations, 50);
        assert.equal(fleet.edges[0].hostResources.memAvailableMb, 12000);
        assert.equal(fleet.edges[0].hostResources.inodeFreePct, 98.5);

        const snapRes = await sbx.createSnapshot({
          snapshotId: "snap-1",
          snapshotKind: SnapshotKind.DIFF,
          keepRunning: false,
          labels: { step: "1" },
        });
        assert.equal(snapRes.snapshot.snapshotId, "snap-1");
        assert.equal(snapRes.snapshot.snapshotKind, SnapshotKind.DIFF);
        assert.equal(snapRes.durationMs, 18);

        const snaps = await client.listSnapshots();
        assert.equal(snaps.length, 1);
        const gotSnap = await client.getSnapshot("snap-1");
        assert.equal(gotSnap.snapshotId, "snap-1");

        const cloned = await client.cloneSnapshot("snap-1", {
          restoreMode: SnapshotRestoreMode.UFFD,
          qosClass: QoSClass.LS,
          ttlRunningStop: 600,
        });
        assert.equal(cloned.id, "stratabox-edge-01-uvm-cloned1");
        assert.equal(cloned.backend, BackendKind.MICROVM);

        const delSnap = await client.deleteSnapshot("snap-1");
        assert.equal(delSnap.deleted, true);

        const unlim = unlimitedProjectQuotas();
        assert.equal(unlim.maxCpuCores, 0x7fffffff);
        assert.equal(unlim.maxMemoryMb, Number.MAX_SAFE_INTEGER);
        assert.equal(unlim.maxSandboxesPerBackend[BackendKind.CONTAINER], 0x7fffffff);
      },
    );
  });
});
