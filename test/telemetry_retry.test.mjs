import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  ErrorCode,
  FileChangeKind,
  ForbiddenError,
  ResourceExhaustedError,
  StrataBoxClient,
  TimeoutError,
  TransportError,
  TransportTimeoutError,
} from "../dist/esm/index.js";
import { makeSandboxWire, sendJson, withMockServer } from "./helpers/mock_server.mjs";

describe("Retry, backoff, Retry-After, Timeout, and AbortSignal", () => {
  test("retries 429/503 with Retry-After header and succeeds", async () => {
    let attempts = 0;
    await withMockServer(
      async ({ res }) => {
        attempts += 1;
        if (attempts === 1) {
          return sendJson(
            res,
            429,
            { code: "QUOTA_EXCEEDED", message: "rate limited" },
            { "Retry-After": "0.02" },
          );
        }
        if (attempts === 2) {
          return sendJson(res, 503, {
            code: "RESOURCE_EXHAUSTED",
            message: "edge busy",
            edge_id: "edge-busy",
          });
        }
        return sendJson(res, 200, { status: "ok" });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({
          endpoint,
          maxRetries: 3,
          retryBaseDelayMs: 5,
          retryMaxDelayMs: 50,
        });
        const t0 = Date.now();
        const res = await client.healthz();
        const elapsed = Date.now() - t0;
        assert.equal(res.status, "ok");
        assert.equal(attempts, 3);
        assert.ok(elapsed >= 15, `expected Retry-After delay >= 15ms, got ${elapsed}ms`);
      },
    );
  });

  test("stops immediately on non-retryable 403 and raises typed error when 503 retries exhaust", async () => {
    let forbiddenAttempts = 0;
    let exhaustedAttempts = 0;
    await withMockServer(
      async ({ res, url }) => {
        if (url.pathname === "/v1/watcher/fleet") {
          forbiddenAttempts += 1;
          return sendJson(res, 403, { code: "FORBIDDEN", message: "denied" });
        }
        exhaustedAttempts += 1;
        return sendJson(res, 503, { code: "RESOURCE_EXHAUSTED", message: "still full" });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({
          endpoint,
          maxRetries: 2,
          retryBaseDelayMs: 1,
          retryMaxDelayMs: 5,
        });
        await assert.rejects(() => client.getFleet(), ForbiddenError);
        assert.equal(forbiddenAttempts, 1);

        await assert.rejects(() => client.healthz(), ResourceExhaustedError);
        assert.equal(exhaustedAttempts, 3);
      },
    );
  });

  test("supports AbortSignal cancellation during Retry-After sleep and enforces per-request timeoutMs", async () => {
    await withMockServer(
      async ({ res, url }) => {
        if (url.pathname === "/healthz") {
          return sendJson(
            res,
            503,
            { code: "RESOURCE_EXHAUSTED", message: "retry later" },
            { "Retry-After": "10" },
          );
        }
        setTimeout(
          () =>
            sendJson(res, 200, {
              version: 1,
              timestamp_ms: 0,
              edges: [],
              on_prem_utilization: 0,
            }),
          500,
        );
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint, maxRetries: 2, retryBaseDelayMs: 10 });

        const ac = new AbortController();
        setTimeout(() => ac.abort(new Error("user cancelled")), 25);
        const t0 = Date.now();
        await assert.rejects(() => client.healthz({ signal: ac.signal }), /user cancelled/);
        assert.ok(Date.now() - t0 < 500, "abort should cancel retry sleep immediately");

        await assert.rejects(
          () => client.getFleet({ timeoutMs: 40, maxRetries: 0 }),
          (err) => {
            assert.ok(err instanceof TransportTimeoutError);
            assert.ok(err instanceof TransportError);
            assert.equal(err instanceof TimeoutError, false);
            assert.equal(err.code, ErrorCode.TIMEOUT);
            assert.equal(err.statusCode, 504);
            return true;
          },
        );
      },
    );
  });
});

describe("P99 latency telemetry, auto-pause telemetry, and ergonomic helpers", () => {
  test("captures X-StrataBox-Placement-Retries, client retryCount, and SandboxInfo auto-pause telemetry", async () => {
    let createAttempts = 0;
    let refreshAttempts = 0;

    await withMockServer(
      async ({ res, url, method }) => {
        if (method === "POST" && url.pathname === "/v1/sandboxes") {
          createAttempts += 1;
          if (createAttempts <= 2) {
            return sendJson(res, 503, {
              code: "RESOURCE_EXHAUSTED",
              message: "temporary edge saturation",
            });
          }
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: "stratabox-edge-02-ctr-obs1",
              edge_id: "edge-02",
              pause_count: 1,
              auto_pause_count: 1,
              resume_count: 0,
              auto_resume_count: 0,
              reclaimed_bytes: 16_777_216,
              total_paused_ms: 4200,
            }),
            { "X-StrataBox-Placement-Retries": "3" },
          );
        }
        if (method === "GET" && url.pathname === "/v1/sandboxes/stratabox-edge-02-ctr-obs1") {
          refreshAttempts += 1;
          if (refreshAttempts === 1) {
            return sendJson(res, 503, { code: "RESOURCE_EXHAUSTED", message: "retry refresh" });
          }
          return sendJson(
            res,
            200,
            makeSandboxWire({
              sandbox_id: "stratabox-edge-02-ctr-obs1",
              edge_id: "edge-02",
              state: "RUNNING",
              pause_count: 3,
              auto_pause_count: 2,
              resume_count: 3,
              auto_resume_count: 2,
              reclaimed_bytes: 67_108_864,
              total_paused_ms: 15_500,
            }),
          );
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: "missing" });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({
          endpoint,
          maxRetries: 4,
          retryBaseDelayMs: 1,
          retryMaxDelayMs: 5,
        });
        const sbx = await client.runContainer({ idleAutoPauseMs: 1000 });
        assert.equal(createAttempts, 3);
        assert.equal(sbx.info.retryCount, 2);
        assert.equal(sbx.info.placementRetries, 3);
        assert.equal(client.lastRetryCount, 2);
        assert.equal(sbx.info.pauseCount, 1);
        assert.equal(sbx.info.autoPauseCount, 1);
        assert.equal(sbx.info.resumeCount, 0);
        assert.equal(sbx.info.autoResumeCount, 0);
        assert.equal(sbx.info.reclaimedBytes, 16_777_216);
        assert.equal(sbx.info.totalPausedMs, 4200);

        const refreshed = await sbx.refresh();
        assert.equal(refreshAttempts, 2);
        assert.equal(refreshed.retryCount, 1);
        assert.equal(refreshed.placementRetries, 3);
        assert.equal(refreshed.pauseCount, 3);
        assert.equal(refreshed.autoPauseCount, 2);
        assert.equal(refreshed.resumeCount, 3);
        assert.equal(refreshed.autoResumeCount, 2);
        assert.equal(refreshed.reclaimedBytes, 67_108_864);
        assert.equal(refreshed.totalPausedMs, 15_500);
      },
    );
  });

  test("captures ExecResult autoResumed/autoResumeMs from body and header fallback plus client retryCount", async () => {
    let execCall = 0;
    let bodyCallAttempts = 0;

    await withMockServer(
      async ({ res, url, method }) => {
        if (method === "POST" && url.pathname === "/v1/sandboxes") {
          return sendJson(
            res,
            200,
            makeSandboxWire({ sandbox_id: "stratabox-edge-01-ctr-exec1", edge_id: "edge-01" }),
          );
        }
        if (method === "POST" && url.pathname === "/v1/sandboxes/stratabox-edge-01-ctr-exec1/exec") {
          execCall += 1;
          if (execCall <= 2) {
            bodyCallAttempts += 1;
            if (bodyCallAttempts === 1) {
              return sendJson(res, 503, { code: "RESOURCE_EXHAUSTED", message: "transient" });
            }
            return sendJson(
              res,
              200,
              {
                exit_code: 0,
                stdout: "from-body\n",
                stderr: "",
                truncated: false,
                duration_ms: 55,
                replayed_from_log: false,
                auto_resumed: true,
                auto_resume_ms: 37,
              },
              {
                "X-StrataBox-Auto-Resumed": "true",
                "X-StrataBox-Auto-Resume-Ms": "37",
              },
            );
          }
          if (execCall === 3) {
            return sendJson(
              res,
              200,
              {
                exit_code: 0,
                stdout: "from-headers\n",
                stderr: "",
                truncated: false,
                duration_ms: 21,
                replayed_from_log: false,
              },
              {
                "X-StrataBox-Auto-Resumed": "true",
                "X-StrataBox-Auto-Resume-Ms": "19",
              },
            );
          }
          return sendJson(
            res,
            200,
            {
              exit_code: 0,
              stdout: "warm\n",
              stderr: "",
              truncated: false,
              duration_ms: 4,
              replayed_from_log: false,
              auto_resumed: false,
              auto_resume_ms: 0,
            },
            {
              "X-StrataBox-Auto-Resumed": "false",
              "X-StrataBox-Auto-Resume-Ms": "0",
            },
          );
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: "missing" });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({
          endpoint,
          maxRetries: 3,
          retryBaseDelayMs: 1,
          retryMaxDelayMs: 5,
        });
        const sbx = await client.runContainer();

        const resBody = await sbx.runShell("echo body");
        assert.equal(resBody.ok, true);
        assert.equal(resBody.autoResumed, true);
        assert.equal(resBody.autoResumeMs, 37);
        assert.equal(resBody.retryCount, 1);

        const resHeader = await sbx.runShell("echo header");
        assert.equal(resHeader.ok, true);
        assert.equal(resHeader.autoResumed, true);
        assert.equal(resHeader.autoResumeMs, 19);
        assert.equal(resHeader.retryCount, 0);

        const resWarm = await sbx.runShell("echo warm");
        assert.equal(resWarm.ok, true);
        assert.equal(resWarm.autoResumed, false);
        assert.equal(resWarm.autoResumeMs, 0);
        assert.equal(resWarm.retryCount, 0);
      },
    );
  });

  test("captures FnCallResult retryCount and X-StrataBox-Placement-Retries", async () => {
    let fnAttempts = 0;

    await withMockServer(
      async ({ res, url, method }) => {
        if (method === "POST" && url.pathname === "/v1/fncall/invoke") {
          fnAttempts += 1;
          if (fnAttempts === 1) {
            return sendJson(
              res,
              429,
              { code: "QUOTA_EXCEEDED", message: "burst throttle" },
              { "Retry-After": "0.001" },
            );
          }
          return sendJson(
            res,
            200,
            {
              exit_code: 0,
              stdout: "ok\n",
              stderr: "",
              truncated: false,
              compile_duration_ms: 1,
              run_duration_ms: 2,
              warm_hit: true,
              edge_id: "edge-02",
            },
            { "X-StrataBox-Placement-Retries": "2" },
          );
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: "missing" });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({
          endpoint,
          maxRetries: 3,
          retryBaseDelayMs: 1,
          retryMaxDelayMs: 5,
        });
        const fnRes = await client.runFnCall({ language: "python", code: "print('ok')" });
        assert.equal(fnAttempts, 2);
        assert.equal(fnRes.ok, true);
        assert.equal(fnRes.retryCount, 1);
        assert.equal(fnRes.placementRetries, 2);
        assert.equal(fnRes.edgeId, "edge-02");
      },
    );
  });

  test("parses FleetSnapshot & EdgeHeartbeatSnapshot auto-pause savings and BatchStopResult.stoppedCount + ModifiedFileEntry.kind", async () => {
    await withMockServer(
      async ({ res, url, method }) => {
        if (method === "GET" && url.pathname === "/v1/watcher/fleet") {
          return sendJson(res, 200, {
            version: 12,
            timestamp_ms: 1700000100000,
            on_prem_utilization: 0.4,
            total_paused_sandboxes: 5,
            total_auto_pause_count: 14,
            total_auto_resume_count: 9,
            total_reclaimed_bytes: 536_870_912,
            total_paused_gib_hours_saved: 1.75,
            edges: [
              {
                edge_id: "edge-01",
                healthy: true,
                endpoint: "http://127.0.0.1:9001",
                is_cloud: false,
                supported_backends: ["container"],
                hardware_tags: ["cpu"],
                cached_layers: ["base:default"],
                cpu_utilization: 0.3,
                cpu_cores_total: 16,
                memory_used_mb: 2048,
                memory_total_mb: 32768,
                active_sandboxes: 3,
                max_sandboxes: 64,
                counts_by_group: [],
                timestamp_ms: 1700000100000,
                paused_sandboxes: 2,
                auto_pause_count: 6,
                auto_resume_count: 4,
                reclaimed_bytes_total: 201_326_592,
                paused_gib_hours_saved: 0.5,
              },
              {
                edge_id: "edge-02",
                healthy: true,
                endpoint: "http://127.0.0.1:9002",
                is_cloud: false,
                supported_backends: ["container"],
                hardware_tags: ["cpu"],
                cached_layers: ["base:default"],
                cpu_utilization: 0.5,
                cpu_cores_total: 16,
                memory_used_mb: 4096,
                memory_total_mb: 32768,
                active_sandboxes: 4,
                max_sandboxes: 64,
                counts_by_group: [],
                timestamp_ms: 1700000100000,
                paused_sandboxes: 3,
                auto_pause_count: 8,
                auto_resume_count: 5,
                reclaimed_bytes_total: 335_544_320,
                paused_gib_hours_saved: 1.25,
              },
            ],
          });
        }
        if (method === "DELETE" && url.pathname === "/v1/sandboxes") {
          const proj = url.searchParams.get("project_id");
          if (proj === "empty-proj") {
            return sendJson(res, 200, { stopped_ids: [], failed: {} });
          }
          return sendJson(res, 200, {
            stopped_ids: ["stratabox-edge-01-ctr-a1", "stratabox-edge-02-ctr-b2"],
            failed: {},
          });
        }
        if (method === "POST" && url.pathname === "/v1/sandboxes") {
          return sendJson(
            res,
            200,
            makeSandboxWire({ sandbox_id: "stratabox-edge-01-ctr-diff1", edge_id: "edge-01" }),
          );
        }
        if (
          method === "GET" &&
          url.pathname === "/v1/sandboxes/stratabox-edge-01-ctr-diff1/diff_files"
        ) {
          return sendJson(res, 200, {
            files: [
              { path: "/workspace/new.py", change: "added", size_bytes: 12 },
              { path: "/workspace/edit.py", change: "modified", size_bytes: 34 },
              { path: "/workspace/rm.py", change: "deleted", size_bytes: 0 },
              { path: "/workspace/dir", change: "opaque_dir", size_bytes: 0 },
            ],
          });
        }
        return sendJson(res, 404, { code: "NOT_FOUND", message: "missing" });
      },
      async (endpoint) => {
        const client = new StrataBoxClient({ endpoint });

        const fleet = await client.getFleet();
        assert.equal(fleet.totalPausedSandboxes, 5);
        assert.equal(fleet.totalAutoPauseCount, 14);
        assert.equal(fleet.totalAutoResumeCount, 9);
        assert.equal(fleet.totalReclaimedBytes, 536_870_912);
        assert.equal(fleet.totalPausedGibHoursSaved, 1.75);

        assert.equal(fleet.edges[0].pausedSandboxes, 2);
        assert.equal(fleet.edges[0].autoPauseCount, 6);
        assert.equal(fleet.edges[0].autoResumeCount, 4);
        assert.equal(fleet.edges[0].reclaimedBytesTotal, 201_326_592);
        assert.equal(fleet.edges[0].pausedGibHoursSaved, 0.5);

        assert.equal(fleet.edges[1].pausedSandboxes, 3);
        assert.equal(fleet.edges[1].autoPauseCount, 8);
        assert.equal(fleet.edges[1].autoResumeCount, 5);
        assert.equal(fleet.edges[1].reclaimedBytesTotal, 335_544_320);
        assert.equal(fleet.edges[1].pausedGibHoursSaved, 1.25);

        const stoppedTwo = await client.stopProjectSandboxes("proj-two");
        assert.equal(stoppedTwo.stoppedCount, 2);
        assert.equal(stoppedTwo.stoppedCount, stoppedTwo.stoppedIds.length);

        const stoppedZero = await client.stopProjectSandboxes("empty-proj");
        assert.equal(stoppedZero.stoppedCount, 0);
        assert.deepEqual(stoppedZero.stoppedIds, []);

        const sbx = await client.runContainer();
        const diffs = await sbx.listModifiedFiles();
        assert.equal(diffs.length, 4);
        for (const m of diffs) {
          assert.equal(m.kind, m.change);
        }
        assert.deepEqual(
          diffs.map((m) => m.kind),
          [
            FileChangeKind.ADDED,
            FileChangeKind.MODIFIED,
            FileChangeKind.DELETED,
            FileChangeKind.OPAQUE_DIR,
          ],
        );
      },
    );
  });
});
