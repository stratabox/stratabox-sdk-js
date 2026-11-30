import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AlreadyExistsError,
  BackendKind,
  LayerKind,
  Permission,
  SandboxState,
  StrataBoxClient,
} from "../dist/esm/index.js";
import { makeSandboxWire, sendJson, withMockServer } from "./helpers/mock_server.mjs";

describe("Control-plane, layer, IAM, and fleet endpoints", () => {
  test("exercises healthz, sandbox catalog, layers CRUD, IAM projects/tokens, fleet, and placement", async () => {
    await withMockServer(
      async ({ res, url, method, body }) => {
        const p = url.pathname;

        if (method === "GET" && p === "/healthz") {
          return sendJson(res, 200, { status: "ok", version: "0.1.0" });
        }
        if (method === "GET" && p === "/v1/sandboxes") {
          return sendJson(res, 200, { sandboxes: [makeSandboxWire()] });
        }
        if (method === "DELETE" && p === "/v1/sandboxes") {
          return sendJson(res, 200, {
            stopped_ids: ["stratabox-edge-02-ctr-112233"],
            failed: {},
          });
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
        if (method === "POST" && p === "/v1/layers") {
          if (body.overwrite === false) {
            return sendJson(res, 409, { code: "ALREADY_EXISTS", message: "layer already exists" });
          }
          return sendJson(res, 200, {
            layer_id: body.layer_id,
            kind: body.kind,
            size_bytes: Buffer.from(body.archive_b64, "base64").length,
            sha256: "a".repeat(64),
            edge_ids: ["edge-01"],
          });
        }
        if (method === "GET" && p === "/v1/layers") {
          return sendJson(res, 200, {
            layers: [
              {
                layer_id: "ws/repo:v1",
                kind: "workspace",
                size_bytes: 512,
                sha256: "b".repeat(64),
                edge_ids: ["edge-01", "edge-02"],
              },
            ],
          });
        }
        if (method === "HEAD" && p === "/v1/layers/ws/repo:v1") {
          res.writeHead(200);
          return res.end();
        }
        if (method === "HEAD" && p === "/v1/layers/ws/missing:v1") {
          res.writeHead(404);
          return res.end();
        }
        if (method === "GET" && p === "/v1/layers/ws/repo:v1") {
          return sendJson(res, 200, {
            layer_id: "ws/repo:v1",
            kind: "workspace",
            size_bytes: 512,
            sha256: "b".repeat(64),
            edge_ids: ["edge-01"],
          });
        }
        if (method === "DELETE" && p === "/v1/layers/ws/repo:v1") {
          return sendJson(res, 200, {
            layer_id: "ws/repo:v1",
            deleted: true,
            deleted_edges: ["edge-01"],
          });
        }
        if (method === "POST" && p === "/v1/iam/projects") {
          return sendJson(res, 200, {
            project: {
              project_id: body.project_id ?? "proj-1",
              name: body.name,
              parent_project_id: body.parent_project_id ?? "root",
              children_ids: [],
              permissions: body.permissions ?? ["create", "delete"],
              quotas: body.quotas,
              self_usage: {
                cpu_cores_used: 0,
                memory_mb_used: 0,
                sandboxes_total: 0,
                sandboxes_per_backend: {},
              },
              created_at_ms: 1700000000000,
            },
            initial_token: body.issue_initial_token ? "tok-secret" : null,
          });
        }
        if (method === "GET" && p === "/v1/iam/projects/proj-1") {
          return sendJson(res, 200, {
            project_id: "proj-1",
            name: "Team",
            parent_project_id: "root",
            children_ids: [],
            permissions: ["create"],
            quotas: {
              max_cpu_cores: 8,
              max_memory_mb: 8192,
              max_sandboxes_total: 4,
              max_sandboxes_per_backend: { container: 4 },
            },
            self_usage: {
              cpu_cores_used: 1,
              memory_mb_used: 256,
              sandboxes_total: 1,
              sandboxes_per_backend: { container: 1 },
            },
            created_at_ms: 1700000000000,
          });
        }
        if (method === "PATCH" && p === "/v1/iam/projects/proj-1/quotas") {
          return sendJson(res, 200, {
            project_id: "proj-1",
            name: "Team",
            parent_project_id: "root",
            children_ids: [],
            permissions: ["create"],
            quotas: body.quotas,
            self_usage: {
              cpu_cores_used: 0,
              memory_mb_used: 0,
              sandboxes_total: 0,
              sandboxes_per_backend: {},
            },
            created_at_ms: 1700000000000,
          });
        }
        if (method === "POST" && p === "/v1/iam/tokens") {
          return sendJson(res, 200, {
            token: "tok-issued",
            token_id: "tid-1",
            auth: {
              token_id: "tid-1",
              principal: body.principal,
              project_id: body.project_id,
              permissions: body.permissions ?? ["create"],
              expires_at_ms: 1700003600000,
            },
          });
        }
        if (method === "GET" && p === "/v1/watcher/fleet") {
          return sendJson(res, 200, {
            version: 5,
            timestamp_ms: 1700000000000,
            on_prem_utilization: 0.25,
            edges: [
              {
                edge_id: "edge-01",
                healthy: true,
                endpoint: "http://127.0.0.1:9001",
                is_cloud: false,
                supported_backends: ["container", "microvm", "fncall"],
                hardware_tags: ["cpu", "kvm"],
                cached_layers: ["base:default"],
                cpu_utilization: 0.2,
                cpu_cores_total: 32,
                memory_used_mb: 1024,
                memory_total_mb: 65536,
                active_sandboxes: 2,
                max_sandboxes: 64,
                counts_by_group: [
                  { backend: "container", edge_id: "edge-01", project_id: "root", count: 2 },
                ],
                timestamp_ms: 1700000000000,
              },
            ],
          });
        }
        if (method === "POST" && p === "/v1/watcher/edges/register") {
          return sendJson(res, 200, { registered: true, fleet_size: 2 });
        }
        if (method === "POST" && p === "/v1/placement/select") {
          return sendJson(res, 200, {
            edge_id: "edge-01",
            endpoint: "http://127.0.0.1:9001",
            is_cloud: false,
            effective_load: 0.1,
          });
        }

        return sendJson(res, 404, { code: "NOT_FOUND", message: `unhandled ${method} ${p}` });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint, token: "my-token" });
        try {
          const health = await client.healthz();
          assert.equal(health.status, "ok");

          const listedSbx = await client.listSandboxes({
            projectId: "root",
            state: SandboxState.RUNNING,
            backend: BackendKind.CONTAINER,
            taskId: "task-1",
            includeStopped: true,
          });
          assert.equal(listedSbx.length, 1);

          const batchStopped = await client.stopProjectSandboxes("root");
          assert.deepEqual(batchStopped.stoppedIds, ["stratabox-edge-02-ctr-112233"]);
          assert.equal(batchStopped.stoppedCount, 1);

          const fetched = await client.getSandbox("stratabox-edge-02-ctr-112233");
          assert.equal(fetched.id, "stratabox-edge-02-ctr-112233");
          const directStop = await client.stopSandbox("stratabox-edge-02-ctr-112233");
          assert.equal(directStop.state, SandboxState.STOPPED);

          const uploaded = await client.uploadLayer("ws/repo:v1", new Uint8Array([1, 2, 3]), {
            kind: LayerKind.WORKSPACE,
          });
          assert.equal(uploaded.layerId, "ws/repo:v1");
          await assert.rejects(
            () => client.uploadLayer("ws/repo:v1", new Uint8Array([1, 2, 3]), { overwrite: false }),
            AlreadyExistsError,
          );
          assert.equal(await client.layerExists("ws/repo:v1"), true);
          assert.equal(await client.layerExists("ws/missing:v1"), false);
          const gotLayer = await client.getLayer("ws/repo:v1");
          assert.equal(gotLayer.layerId, "ws/repo:v1");
          const allLayers = await client.listLayers({ kind: LayerKind.WORKSPACE, prefix: "ws/" });
          assert.equal(allLayers.length, 1);
          const delLayer = await client.deleteLayer("ws/repo:v1");
          assert.equal(delLayer.deleted, true);

          const createdProj = await client.createProject({
            projectId: "proj-1",
            name: "Team",
            quotas: {
              maxCpuCores: 8,
              maxMemoryMb: 8192,
              maxSandboxesTotal: 4,
              maxSandboxesPerBackend: { container: 4 },
            },
            permissions: [Permission.CREATE, Permission.DELETE, Permission.FN_CALL],
            issueInitialToken: true,
          });
          assert.equal(createdProj.initialToken, "tok-secret");
          const proj = await client.getProject("proj-1");
          assert.equal(proj.selfUsage.sandboxesTotal, 1);
          const updatedProj = await client.updateProjectQuotas("proj-1", {
            maxCpuCores: 16,
            maxMemoryMb: 16384,
            maxSandboxesTotal: 8,
          });
          assert.equal(updatedProj.quotas.maxCpuCores, 16);
          const tok = await client.issueToken({
            projectId: "proj-1",
            principal: "runner",
            permissions: [Permission.CREATE],
            ttlSecs: 3600,
          });
          assert.equal(tok.token, "tok-issued");

          const fleet = await client.getFleet();
          assert.equal(fleet.edges.length, 1);
          assert.equal(fleet.edges[0].edgeId, "edge-01");
          assert.equal(fleet.edges[0].pausedSandboxes, 0);
          assert.equal(fleet.edges[0].autoPauseCount, 0);
          assert.equal(fleet.edges[0].autoResumeCount, 0);
          assert.equal(fleet.edges[0].reclaimedBytesTotal, 0);
          assert.equal(fleet.edges[0].pausedGibHoursSaved, 0);
          assert.equal(fleet.totalPausedSandboxes, 0);
          assert.equal(fleet.totalAutoPauseCount, 0);
          assert.equal(fleet.totalAutoResumeCount, 0);
          assert.equal(fleet.totalReclaimedBytes, 0);
          assert.equal(fleet.totalPausedGibHoursSaved, 0);
          const reg = await client.registerEdge({
            edgeId: "edge-02",
            endpoint: "http://127.0.0.1:9002",
          });
          assert.equal(reg.fleetSize, 2);
          const placed = await client.selectPlacement({
            backend: BackendKind.CONTAINER,
            cpuCoresLimit: 2,
          });
          assert.equal(placed.edgeId, "edge-01");
        } finally {
          await client[Symbol.asyncDispose]();
        }
      },
    );
  });
});
