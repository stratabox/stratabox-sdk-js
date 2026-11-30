import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import {
  ENV_STRATABOX_AGENT_BIN,
  ENV_STRATABOX_DAEMON_BIN,
  LocalCluster,
  TimeoutError,
  discoverAgentBinary,
  discoverDaemonBinary,
  localCluster,
} from "../dist/esm/index.js";

describe("LocalCluster Discovery and Subprocess Lifecycle", () => {
  test("discovers daemon & agent binaries honoring explicit > env > repo/musl precedence", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "stratabox-discover-"));
    const savedDaemon = process.env[ENV_STRATABOX_DAEMON_BIN];
    const savedAgent = process.env[ENV_STRATABOX_AGENT_BIN];

    try {
      const repoDir = path.join(tmpRoot, "fake-repo");
      const daemonFile = path.join(repoDir, "target", "release", "stratabox-daemon");
      const muslAgent = path.join(
        repoDir,
        "target",
        "x86_64-unknown-linux-musl",
        "release",
        "stratabox-agent",
      );
      const envDaemon = path.join(tmpRoot, "env-daemon");

      await mkdir(path.dirname(daemonFile), { recursive: true });
      await mkdir(path.dirname(muslAgent), { recursive: true });
      await writeFile(daemonFile, "#!/bin/sh\nexit 0\n");
      await writeFile(muslAgent, "#!/bin/sh\nexit 0\n");
      await writeFile(envDaemon, "#!/bin/sh\nexit 0\n");
      await chmod(daemonFile, 0o755);
      await chmod(muslAgent, 0o755);
      await chmod(envDaemon, 0o755);

      process.env[ENV_STRATABOX_DAEMON_BIN] = envDaemon;
      assert.equal(discoverDaemonBinary(daemonFile), daemonFile);
      assert.equal(discoverDaemonBinary(), envDaemon);

      delete process.env[ENV_STRATABOX_AGENT_BIN];
      assert.equal(discoverAgentBinary(undefined, { daemonPath: daemonFile }), muslAgent);

      assert.throws(() => discoverDaemonBinary(path.join(tmpRoot, "missing")));
      assert.throws(() => discoverAgentBinary(path.join(tmpRoot, "missing-agent")));
    } finally {
      if (savedDaemon === undefined) delete process.env[ENV_STRATABOX_DAEMON_BIN];
      else process.env[ENV_STRATABOX_DAEMON_BIN] = savedDaemon;
      if (savedAgent === undefined) delete process.env[ENV_STRATABOX_AGENT_BIN];
      else process.env[ENV_STRATABOX_AGENT_BIN] = savedAgent;
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  test("spawns mock daemon, polls ready.json, exposes client, handles close/asyncDispose, and reports startup errors", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "stratabox-localcluster-"));
    const mockDaemon = path.join(tmpRoot, "mock-daemon.mjs");
    const crashDaemon = path.join(tmpRoot, "crash-daemon.mjs");
    const hangDaemon = path.join(tmpRoot, "hang-daemon.mjs");

    const mockScript = `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import http from "node:http";

const args = process.argv.slice(2);
const readyIdx = args.indexOf("--ready-file");
const readyFile = readyIdx >= 0 ? args[readyIdx + 1] : null;
const tokenIdx = args.indexOf("--root-token");
const rootToken = tokenIdx >= 0 ? args[tokenIdx + 1] : "stratabox-root-token";

const server = http.createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", auth: req.headers.authorization }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(0, "127.0.0.1", () => {
  const port = server.address().port;
  if (readyFile) {
    writeFileSync(
      readyFile,
      JSON.stringify({
        endpoint: \`http://127.0.0.1:\${port}\`,
        listen_addr: \`127.0.0.1:\${port}\`,
        root_token: rootToken,
        edges: [{ edge_id: "edge-01" }],
      }),
    );
  }
});

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
});
`;

    await writeFile(mockDaemon, mockScript, "utf8");
    await writeFile(
      crashDaemon,
      `#!/usr/bin/env node\nconsole.error("BOOM_CRASH_LOG");\nprocess.exit(2);\n`,
      "utf8",
    );
    await writeFile(hangDaemon, `#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n`, "utf8");
    await chmod(mockDaemon, 0o755);
    await chmod(crashDaemon, 0o755);
    await chmod(hangDaemon, 0o755);

    try {
      const cluster = await localCluster({
        edges: 1,
        rootToken: "custom-cluster-tok",
        daemonBin: mockDaemon,
        startupTimeoutMs: 5000,
      });
      try {
        assert.ok(cluster instanceof LocalCluster);
        assert.equal(cluster.isRunning, true);
        assert.ok(typeof cluster.pid === "number" && cluster.pid > 0);
        assert.match(cluster.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
        assert.equal(cluster.token, "custom-cluster-tok");
        assert.equal(cluster.readyManifest.edges.length, 1);

        const health = await cluster.client.healthz();
        assert.equal(health.status, "ok");
        assert.equal(health.auth, "Bearer custom-cluster-tok");

        const customClient = cluster.createClient({ maxRetries: 0 });
        assert.equal((await customClient.healthz()).status, "ok");
        await customClient.close();
      } finally {
        await cluster[Symbol.asyncDispose]();
      }
      assert.equal(cluster.isRunning, false);

      await assert.rejects(
        () => localCluster({ daemonBin: crashDaemon, startupTimeoutMs: 2000 }),
        /BOOM_CRASH_LOG/,
      );

      await assert.rejects(
        () => localCluster({ daemonBin: hangDaemon, startupTimeoutMs: 150 }),
        TimeoutError,
      );
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
