# StrataBox JavaScript / TypeScript SDK (`@stratabox/sdk`)

**Official zero-dependency TypeScript/JavaScript SDK for [StrataBox](https://github.com/stratabox/stratabox) — high-density composable elastic sandboxes for agentic RL and large-scale evaluation.**

[![License: MIT OR Apache-2.0](https://img.shields.io/badge/License-MIT%20OR%20Apache--2.0-blue.svg)](LICENSE-MIT)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B%20%7C%2022%2B-339933.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-ESM%20%2B%20CJS%20%2B%20.d.ts-3178C6.svg)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)

[English](README.md) | [简体中文](README_CN.md)

---

## Highlights

- **Zero Runtime Dependencies**: Built purely on native Node 20+ `fetch` (including `duplex: "half"` request streaming), `node:net` / `node:tls` / `node:crypto` (pure-stdlib RFC 6455 WebSocket PTY client), `node:zlib`, `node:fs/promises`, and a built-in pure-TypeScript POSIX USTAR + PAX `.tar.gz` packer & security-hardened two-pass safe extractor.
- **Dual ESM + CJS with Full `.d.ts` Declarations**: Ships native ESM (`dist/esm/index.js`), CommonJS (`dist/cjs/index.cjs`), and strict TypeScript declarations (`index.d.ts` / `index.d.cts`).
- **Zero-Arg Env Resolution & Managed Local Clusters**: `new StrataBoxClient()` automatically resolves `STRATABOX_ENDPOINT` (default `http://127.0.0.1:18080`), `STRATABOX_TOKEN` (default `"stratabox-root-token"`), and `STRATABOX_PREVIEW_DOMAIN` (default `"sandbox.localhost"`). Use `await localCluster()` to auto-discover `stratabox-daemon` / static musl `stratabox-agent` and spin up a local multi-edge cluster in one line.
- **Native Explicit Resource Management (`await using`)**: `StrataBoxClient`, `Sandbox`, `SandboxGroup` / `ForkSandboxGroup`, `PtySession`, `RawByteStream`, and `LocalCluster` all implement `[Symbol.asyncDispose]()` for deterministic automatic teardown in TypeScript 5.2+ and modern Node runtimes.
- **Complete Control & Data Plane Coverage**:
  - Unified `runSandbox` / `createSandbox` plus backend-specific `runContainer`, `runMicroVm`, `runVm`, VM snapshots & cloning (`createSnapshot`, `listSnapshots`, `getSnapshot`, `deleteSnapshot`, `cloneSnapshot`), **Parallel Universe Fork (`sandbox.fork(count)` / `client.forkSandbox(...)` returning `ForkSandboxGroup`)**, and stateless `runFnCall` (with `env`, `returnWorkspaceFiles`, and decoded `outputFiles`).
  - Full sandbox policy & resource controls: **NVIDIA GPU / MIG leasing (`gpuMode`: `"none" | "shared" | "exclusive_mig"`, `gpuCount`, `SandboxInfo.allocatedGpus`)**, **L7 Time-Machine contamination guards (`knowledgeCutoff`, `blockedRepos`)**, `initDirs`, `cpuMillicores`, `scratchQuotaMb`, `dnsServers`, `applyOciConfig`, `idleAutoPauseMs`, `fromSnapshotId`, and `snapshotRestoreMode` (`SandboxInfo.restoreMode`).
  - **Interactive Full-Duplex WebSocket PTY (`sandbox.connectPty` / `client.connectPty`)**: Pure-stdlib RFC 6455 `PtySession` with binary `stdin`/`stdout`, fragmented continuation reassembly, automatic `Ping`/`Pong`, JSON `resize` / `sendSignal` / `sendEof`, `nextEvent()`, and `for await (const ev of pty)`.
  - **Stateless Wildcard Subdomain Preview URLs (`sandbox.previewUrl(port, domain?)`)**: Instant `{scheme}://{port}-{sandbox.id}.{domain}` routing for live web apps inside sandboxes.
  - **Zero-Copy Raw Binary File/Tar Streaming & Direct-Edge HMAC Transfer Tickets**: `createTransferTicket()`, `uploadFileStream()`, `downloadFileStream()` (with `offset`, `maxBytes`, `collectBytes()`, `writeToPath()`, and `autoResumed`), and `downloadTarStream()` — supporting `directEdge: true` (`x-stratabox-transfer-ticket` with automatic caching & pre-expiry refresh) and preserving `PAUSED` state on zero-wake frozen container I/O (`x-stratabox-auto-resumed: false`).
  - Bounded-concurrency `SandboxGroup` rollouts (`runContainerGroup`, `runMicroVmGroup`, `runVmGroup`, `runSandboxGroup`) with automatic rollback (`cleanupOnError: true`) and batch `runShellAll` (forwarding full exec metadata with broadcast or per-sandbox arrays), `writeFileAll`, `refreshAll`, `updateNetworkRulesAll`, `listModifiedFilesAll`, `pauseAll`, `resumeAll`, `stopAll` / `close`.
  - Composable immutable layer management (`uploadLayer`, streaming O(1)-RAM `uploadLayerStream`, `importOciLayer`, `listLayers`, `getLayer`, `layerExists`, `deleteLayer`) with `LayerInfo.ociConfig`.
  - Full sandbox data-plane API: multi-session stateful `runShell` with idempotent replay, `AsyncGenerator` `streamShell` + `streamKill`, auto-chunked `writeFile` / auto-paginated `readFile`, disk-streaming `uploadFilePath` / `downloadFilePath`, `writeFiles`, `uploadTar`, Zip-Slip-safe `downloadTar` / `downloadDir`, `listFiles`, `statFile`, `deleteFile`, `listModifiedFiles`, in-sandbox `httpRequest`, `pause`/`resume`, `packDiff`, and hot `updateNetworkRules`.
  - Hierarchical IAM & fleet control APIs (`createProject`, `getProject`, `updateProjectQuotas`, `issueToken`, `getFleet` / `getFleetSnapshot` with FnCall & host resource telemetry, `registerEdge`, `selectPlacement`).
- **Production Resilience**: Equal-jitter exponential backoff on `429` / `503` + `Retry-After` (seconds and HTTP-date) + `AbortSignal` cancellation + typed `StrataBoxError` subclasses (including distinct `TransportTimeoutError` vs server-side `TimeoutError`, `UnsafeArchiveError`, and `StrataBox*Error` aliases).

---

## Installation

```bash
npm install @stratabox/sdk
```

Requires **Node.js `>= 20.0.0`**.

---

## Quick Start

### 1. Run a Stateful Container Sandbox (Zero-Arg Client + `await using`)

```ts
import { StrataBoxClient, QoSClass } from "@stratabox/sdk";

// Automatically reads STRATABOX_ENDPOINT (default http://127.0.0.1:18080)
// and STRATABOX_TOKEN (default "stratabox-root-token")
await using client = new StrataBoxClient();

await using sbx = await client.runContainer({
  baseLayer: "base:default",
  workspaceLayers: ["ws/swe-repo:v1"],
  memoryLimitMb: 512,
  cpuMillicores: 1500,
  scratchQuotaMb: 2048,
  qosClass: QoSClass.LS,
  idleAutoPauseMs: 30_000,
  initDirs: ["/logs/agent", "/artifacts"],
});

// Multi-session stateful shell execution
await sbx.runShell("cd /workspace && export MODE=eval", { sessionId: "agent" });
const res = await sbx.runShell("pwd && echo $MODE", { sessionId: "agent" });
console.log(res.ok, res.stdout);

// Batch file write + OverlayFS upperdir diff audit
await sbx.writeFiles({
  "/workspace/patch.py": "print('patched')\n",
  "/logs/agent/run.log": "step 1 ok\n",
});
const modified = await sbx.listModifiedFiles();
console.log(modified); // [{ path: "/workspace/patch.py", change: "added", ... }, ...]

// Download & safely extract directory (strict Zip-Slip / symlink / FIFO protection)
await sbx.downloadDir("/logs/agent", "./local-agent-logs");

// Pause to reclaim memory; next runShell transparently auto-resumes
await sbx.pause();
const afterPause = await sbx.runShell("python3 /workspace/patch.py");
console.log(afterPause.autoResumed, afterPause.stdout);
// `sbx` is automatically stopped when leaving scope
```

### 2. Zero-Boilerplate Local Cluster (`localCluster()`)

```ts
import { localCluster } from "@stratabox/sdk";

// Auto-discovers stratabox-daemon and static musl stratabox-agent, binds an ephemeral port,
// and cleanly terminates the daemon + temp files on scope exit.
await using cluster = await localCluster({ edges: 2 });
await using sbx = await cluster.client.runContainer({ memoryLimitMb: 256, cpuCoresLimit: 1 });
const out = await sbx.runShell("echo hello from local cluster");
console.log(out.stdout.trim());
```

### 3. Batch RL Rollouts with `SandboxGroup`

```ts
import { StrataBoxClient } from "@stratabox/sdk";

await using client = new StrataBoxClient();

// Homogeneous group of 16 sandboxes with bounded concurrency & rollback on partial error
await using group = await client.runContainerGroup(
  { baseLayer: "base:default", memoryLimitMb: 256, cpuCoresLimit: 1 },
  16,
  { concurrency: 8, cleanupOnError: true },
);

// Broadcast or per-sandbox files, shell exec with rollout metadata, and firewall updates
await group.writeFileAll("/workspace/task.txt", "eval-input", { concurrency: 8 });
const results = await group.runShellAll(
  group.map((_, i) => `echo rollout-${i}`),
  {
    rolloutId: group.map((_, i) => `rollout-${i}`),
    stepSeq: 1,
    concurrency: 8,
    returnExceptions: true,
  },
);
await group.updateNetworkRulesAll({ pypi: false, npm: false });
const diffs = await group.listModifiedFilesAll();
await group.pauseAll({ concurrency: 8 });
// `group.stopAll()` / `group.close()` runs automatically on scope exit
```

### 4. Stateless `FnCall` Fast Path

```ts
const out = await client.runFnCall({
  language: "python",
  code: "import helper, os, sys\nopen('out.txt', 'w').write(os.environ['TAG'])\nprint(helper.mul(int(sys.stdin.read()), 7))",
  files: { "helper.py": "def mul(a, b): return a * b\n" },
  env: { TAG: "v1" },
  stdin: "6\n",
  useWarmPython: true,
  returnWorkspaceFiles: true,
});
console.log(out.stdout.trim(), out.warmHit, out.outputFiles["out.txt"]);
```

### 5. Immutable Layer Streaming Upload & OCI Import

```ts
import { LayerKind } from "@stratabox/sdk";

if (!(await client.layerExists("ws/my-repo:v1"))) {
  // Packs local directory directly in pure TypeScript (zero dependencies)
  const layer = await client.uploadLayer("ws/my-repo:v1", "./local-repo-dir", {
    kind: LayerKind.WORKSPACE,
    overwrite: false,
  });
  console.log(layer.layerId, layer.sha256, layer.sizeBytes);
}

// Stream large `.tar.gz` files, ReadableStreams, or AsyncIterables in O(1) RAM
const streamed = await client.uploadLayerStream("ws/large:v1", "./large-rootfs.tar.gz", {
  kind: LayerKind.WORKSPACE,
  format: "rootfs_tar",
});

// Import an OCI image directly on edge nodes
const base = await client.importOciLayer("base/python:3.12", "docker:python:3.12-slim");
console.log(base.ociConfig?.workingDir, streamed.sizeBytes);
```

### 6. Interactive Streaming Shell (`AsyncGenerator`) & Cancellation

```ts
import { StreamChannel } from "@stratabox/sdk";

for await (const frame of sbx.streamShell("python3 -u script.py", {
  stdin: "hello\n",
  stdinEof: true,
  killOnCancel: true, // automatically calls streamKill() if loop breaks early or times out
})) {
  if (frame.channel === StreamChannel.STDOUT) process.stdout.write(frame.text);
  if (frame.channel === StreamChannel.STDERR) process.stderr.write(frame.text);
  if (frame.channel === StreamChannel.EXIT) console.log("exit:", frame.exitCode);
}
```

### 7. Parallel Universe Fork, WebSocket PTY & Stateless Preview URLs

```ts
import { SnapshotRestoreMode } from "@stratabox/sdk";

// Fork 8 CoW clones from a live MicroVM or Container for MCTS / Best-of-N rollouts
await using clones = await sbx.fork(8, {
  restoreMode: SnapshotRestoreMode.UFFD,
  ttlSecs: 180,
  labels: { stage: "mcts-branch" },
});
console.log(clones.parentId, clones.snapshotId, clones.durationMs, clones[0]?.info.restoreMode);
const branchResults = await clones.runShellAll("pytest -q");

// Full-duplex interactive WebSocket PTY (pure Node stdlib RFC 6455)
await using pty = await sbx.connectPty({ cmd: "/bin/bash", cols: 120, rows: 40, cwd: "/workspace" });
await pty.resize(132, 43);
await pty.send("echo interactive-pty-ok && exit 0\n");
for await (const ev of pty) {
  if (ev.type === "output") process.stdout.write(ev.text);
  if (ev.type === "exit") console.log("PTY exit code:", ev.exitCode);
}

// Stateless wildcard subdomain preview URL
console.log(sbx.previewUrl(8000, "sandbox.yourdomain.com"));
// => "https://8000-stratabox-edge-01-ctr-....sandbox.yourdomain.com"
```

### 8. GPU/MIG Leasing, L7 Time-Machine & Direct-Edge Raw Binary Streaming

```ts
import { GpuMode } from "@stratabox/sdk";

await using gpuSbx = await client.runContainer({
  baseLayer: "base:cuda12",
  gpuMode: GpuMode.EXCLUSIVE_MIG,
  gpuCount: 2,
  knowledgeCutoff: "2025-03-01",
  blockedRepos: ["django/django", "https://github.com/pallets/flask.git"],
});
console.log(gpuSbx.info.allocatedGpus, gpuSbx.info.knowledgeCutoff);

// Zero-copy raw binary upload & download bypassing ApiServer directly to Edge via HMAC ticket
await gpuSbx.uploadFileStream("/workspace/ckpt/weights.bin", weightsReadableStream, {
  mode: 0o640,
  createParents: true,
  directEdge: true, // auto-mints & caches x-stratabox-transfer-ticket with pre-expiry refresh
});

const reader = await gpuSbx.downloadFileStream("/workspace/ckpt/weights.bin", {
  offset: 0,
  maxBytes: 1024 * 1024,
  directEdge: true,
});
console.log("Auto-resumed:", reader.autoResumed);
const firstMiB = await reader.collectBytes();

// Stream entire directory as raw .tar.gz in O(1) memory
const tarReader = await gpuSbx.downloadTarStream("/workspace/ckpt", { directEdge: true });
await tarReader.writeToPath("./ckpt-backup.tar.gz");
```

### 9. CommonJS Usage

```cjs
const { StrataBoxClient, parseSandboxId } = require("@stratabox/sdk");

async function main() {
  const client = new StrataBoxClient(); // http://127.0.0.1:18080 by default
  const health = await client.healthz();
  console.log(health, parseSandboxId("stratabox-edge-01-ctr-abc123"));
  await client.close();
}
main();
```

---

## Configuration & Error Handling

### `StrataBoxClient` Options

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `endpoint` | `string` | `STRATABOX_ENDPOINT` or `"http://127.0.0.1:18080"` | Control-plane ingress base URL |
| `token` | `string` | `STRATABOX_TOKEN` or `"stratabox-root-token"` | Bearer token (`""` disables `Authorization` header) |
| `previewDomain` | `string` | `STRATABOX_PREVIEW_DOMAIN` or `"sandbox.localhost"` | Default wildcard preview domain for `previewUrl()` |
| `timeoutMs` | `number` | `60000` | Default HTTP request timeout (ms) |
| `maxRetries` | `number` | `4` | Max retry attempts for retryable statuses / transport errors |
| `retryBaseDelayMs` | `number` | `50` | Equal-jitter exponential backoff base delay (ms) |
| `retryMaxDelayMs` | `number` | `2000` | Equal-jitter exponential backoff max cap (ms) |
| `retryStatuses` | `readonly number[]` | `[429, 503]` | HTTP status codes retried automatically (`Retry-After` honored) |
| `fetch` | `typeof fetch` | `globalThis.fetch` | Optional custom `fetch` implementation |
| `headers` | `Record<string, string>` | `{}` | Extra default headers merged into all requests |

### Typed `StrataBoxError` Hierarchy

All error classes also export `StrataBox*Error` aliases (e.g. `StrataBoxTransportTimeoutError`, `StrataBoxNotFoundError`).

| Error Class | Wire `ErrorCode` | HTTP Status | Notes |
| :--- | :--- | :--- | :--- |
| `InvalidArgumentError` | `INVALID_ARGUMENT` | `400` | Malformed request or argument |
| `InvalidSandboxIdError` | `INVALID_ARGUMENT` | `400` | Subclass of `InvalidArgumentError` |
| `UnsafeArchiveError` | `INVALID_ARGUMENT` | `400` | Subclass of `InvalidArgumentError` (Zip-Slip / unsafe tar member) |
| `UnauthorizedError` | `UNAUTHORIZED` | `401` | Missing, invalid, or expired token |
| `ForbiddenError` | `FORBIDDEN` | `403` | Insufficient IAM permission or scope |
| `NotFoundError` | `NOT_FOUND` | `404` | Unknown sandbox, layer, snapshot, project, or path |
| `AlreadyExistsError` | `ALREADY_EXISTS` | `409` | Layer/resource conflict (`overwrite: false`) |
| `QuotaExceededError` | `QUOTA_EXCEEDED` | `429` | Hierarchical IAM quota exceeded |
| `InternalError` | `INTERNAL` | `500` | Internal server error |
| `TransportError` | `INTERNAL` | `503` | Subclass of `InternalError` (client network failure) |
| `TransportTimeoutError` | `TIMEOUT` | `504` | Subclass of `TransportError` (client HTTP timeout; distinct from `TimeoutError`) |
| `SandboxFailedError` | `SANDBOX_FAILED` | `502` | Sandbox crashed or channel disconnected |
| `ResourceExhaustedError` | `RESOURCE_EXHAUSTED` | `503` | Edge capacity saturated (`isPlacementRetryable === true`) |
| `TimeoutError` | `TIMEOUT` | `504` | Server-side command/boot/proxy timeout exceeded |

---

## Development & Testing

```bash
# Install TypeScript devDependencies
npm install

# Build dual ESM + CJS + .d.ts outputs
npm run build

# Run offline unit, mock-server, tar security, LocalCluster, and CJS smoke tests
npm test

# Run live E2E tests against a running StrataBox cluster
STRATABOX_ENDPOINT=http://127.0.0.1:18080 STRATABOX_TOKEN=stratabox-root-token npm run test:live
```

---

## License

Dual-licensed under either of:

- [MIT License](LICENSE-MIT)
- [Apache License, Version 2.0](LICENSE-APACHE)

at your option. Copyright (c) 2026 `veralbor <openstrata@gmail.com>`.
