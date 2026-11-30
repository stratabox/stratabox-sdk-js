# StrataBox JavaScript / TypeScript SDK (`@stratabox/sdk`)

**[StrataBox](https://github.com/stratabox/stratabox) 官方零依赖 TypeScript / JavaScript SDK —— 面向大规模智能体强化学习（Agentic RL）与评测的高密度可组合弹性沙箱客户端。**

[![License: MIT OR Apache-2.0](https://img.shields.io/badge/License-MIT%20OR%20Apache--2.0-blue.svg)](LICENSE-MIT)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B%20%7C%2022%2B-339933.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-ESM%20%2B%20CJS%20%2B%20.d.ts-3178C6.svg)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)

[English](README.md) | [简体中文](README_CN.md)

---

## 核心特性

- **零运行时依赖（Zero Runtime Dependencies）**：完全基于 Node 20+ 原生 `fetch`（含 `duplex: "half"` 流式上传）、`node:net` / `node:tls` / `node:crypto`（纯标准库 RFC 6455 WebSocket PTY 客户端）、`node:zlib`、`node:fs/promises`，内置纯 TypeScript 实现的 POSIX USTAR + PAX `.tar.gz` 打包器以及两阶段安全防逃逸解压器。
- **ESM + CJS 双格式构建与完整 `.d.ts` 类型声明**：同时提供原生 ESM（`dist/esm/index.js`）、CommonJS（`dist/cjs/index.cjs`）及严格 TypeScript 类型声明（`index.d.ts` / `index.d.cts`）。
- **零参数环境变量解析 & 本地一键集群**：`new StrataBoxClient()` 自动读取 `STRATABOX_ENDPOINT`（默认 `http://127.0.0.1:18080`）、`STRATABOX_TOKEN`（默认 `"stratabox-root-token"`）和 `STRATABOX_PREVIEW_DOMAIN`（默认 `"sandbox.localhost"`）；通过 `await localCluster()` 自动发现 `stratabox-daemon` 与静态 musl `stratabox-agent`，一行代码拉起本地多节点集群。
- **原生支持 `await using` 显式资源管理**：`StrataBoxClient`、`Sandbox`、`SandboxGroup` / `ForkSandboxGroup`、`PtySession`、`RawByteStream` 与 `LocalCluster` 均实现了 `[Symbol.asyncDispose]()`，离开作用域自动回收全部资源。
- **完备的控制面与数据面接口**：
  - 统一 `runSandbox` / `createSandbox` 以及分后端 `runContainer`、`runMicroVm`、`runVm`、VM 快照与克隆（`createSnapshot`、`listSnapshots`、`getSnapshot`、`deleteSnapshot`、`cloneSnapshot`）、**平行宇宙分支克隆（`sandbox.fork(count)` / `client.forkSandbox(...)` 返回 `ForkSandboxGroup`）** 与无状态快路径 `runFnCall`（支持 `env`、`returnWorkspaceFiles` 及自动解码 `outputFiles`）。
  - 完整的沙箱资源与安全策略参数：**NVIDIA GPU / MIG 租约分配（`gpuMode`: `"none" | "shared" | "exclusive_mig"`、`gpuCount`、`SandboxInfo.allocatedGpus`）**、**L7 时光机防评测污染网关（`knowledgeCutoff`、`blockedRepos`）**、`initDirs`、`cpuMillicores`、`scratchQuotaMb`、`dnsServers`、`applyOciConfig`、`idleAutoPauseMs`、`fromSnapshotId`、`snapshotRestoreMode`（`SandboxInfo.restoreMode`）。
  - **全双工交互式 WebSocket PTY（`sandbox.connectPty` / `client.connectPty`）**：纯标准库 RFC 6455 `PtySession`，支持二进制 `stdin`/`stdout`、分片延续帧重组、自动 `Ping`/`Pong`、JSON 控制帧（`resize` / `sendSignal` / `sendEof`）、`nextEvent()` 与 `for await (const ev of pty)`。
  - **无状态泛域名端口预览 URL（`sandbox.previewUrl(port, domain?)`）**：即时格式化 `{scheme}://{port}-{sandbox.id}.{domain}` 预览地址。
  - **零拷贝原始二进制文件/Tar 流式传输 & Direct-Edge HMAC 旁路票据**：支持 `createTransferTicket()`、`uploadFileStream()`、`downloadFileStream()`（含 `offset`、`maxBytes`、`collectBytes()`、`writeToPath()` 与 `autoResumed`）及 `downloadTarStream()`；开启 `directEdge: true` 时自动签发、缓存并在临近过期前刷新 `x-stratabox-transfer-ticket` 直连 Edge 节点，且在冻结容器零唤醒读写（`x-stratabox-auto-resumed: false`）下保持本地 `PAUSED` 状态不变。
  - 有界并发 `SandboxGroup` 批量编排（`runContainerGroup`、`runMicroVmGroup`、`runVmGroup`、`runSandboxGroup`），支持失败自动回滚（`cleanupOnError: true`）以及批量 `runShellAll`（完整透传执行元数据并支持广播/按沙箱数组）、`writeFileAll`、`refreshAll`、`updateNetworkRulesAll`、`listModifiedFilesAll`、`pauseAll`、`resumeAll`、`stopAll` / `close`。
  - 不可变镜像层管理（`uploadLayer`、O(1) 内存流式 `uploadLayerStream`、`importOciLayer`、`listLayers`、`getLayer`、`layerExists`、`deleteLayer`），完整解析 `LayerInfo.ociConfig`。
  - 完备沙箱数据面能力：多会话有状态 `runShell`（含幂等日志重放）、异步生成器 `streamShell` + `streamKill`、大文件自动分片 `writeFile` / 分页 `readFile`、磁盘流式 `uploadFilePath` / `downloadFilePath`、`writeFiles`、`uploadTar`、防 Zip-Slip 安全解压 `downloadTar` / `downloadDir`、`listFiles`、`statFile`、`deleteFile`、`listModifiedFiles`、沙箱内 `httpRequest`、`pause`/`resume`、`packDiff` 与热更新防火墙 `updateNetworkRules`。
  - 多级嵌套 IAM 与集群调度接口（`createProject`、`getProject`、`updateProjectQuotas`、`issueToken`、`getFleet` / `getFleetSnapshot` 含 FnCall 命中与宿主机资源遥测、`registerEdge`、`selectPlacement`）。
- **生产级稳定性**：针对 `429` / `503` 的等抖动指数退避重试 + `Retry-After`（秒数与 HTTP 日期）支持 + `AbortSignal` 取消传播 + 类型化 `StrataBoxError` 异常体系（区分客户端 `TransportTimeoutError` 与服务端 `TimeoutError`，并内置 `UnsafeArchiveError` 与 `StrataBox*Error` 别名）。

---

## 安装

```bash
npm install @stratabox/sdk
```

环境要求：**Node.js `>= 20.0.0`**。

---

## 快速开始

### 1. 启动有状态容器沙箱（零参数客户端 + `await using`）

```ts
import { StrataBoxClient, QoSClass } from "@stratabox/sdk";

// 自动读取 STRATABOX_ENDPOINT（默认 http://127.0.0.1:18080）
// 与 STRATABOX_TOKEN（默认 "stratabox-root-token"）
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

// 多会话有状态 Shell 执行
await sbx.runShell("cd /workspace && export MODE=eval", { sessionId: "agent" });
const res = await sbx.runShell("pwd && echo $MODE", { sessionId: "agent" });
console.log(res.ok, res.stdout);

// 批量写入文件并审计 OverlayFS upperdir 变更
await sbx.writeFiles({
  "/workspace/patch.py": "print('patched')\n",
  "/logs/agent/run.log": "step 1 ok\n",
});
const modified = await sbx.listModifiedFiles();
console.log(modified); // [{ path: "/workspace/patch.py", change: "added", ... }, ...]

// 打包下载目录并安全解压（严格拦截 Zip-Slip / 符号链接逃逸 / FIFO / 设备文件）
await sbx.downloadDir("/logs/agent", "./local-agent-logs");

// 暂停回收内存；下一次 runShell 会透明自动唤醒
await sbx.pause();
const afterPause = await sbx.runShell("python3 /workspace/patch.py");
console.log(afterPause.autoResumed, afterPause.stdout);
// 离开作用域时自动调用 stop() 释放资源
```

### 2. 零样板本地多节点集群（`localCluster()`）

```ts
import { localCluster } from "@stratabox/sdk";

// 自动发现 stratabox-daemon 与静态 musl stratabox-agent，随机端口启动并在退出作用域时干净清理
await using cluster = await localCluster({ edges: 2 });
await using sbx = await cluster.client.runContainer({ memoryLimitMb: 256, cpuCoresLimit: 1 });
const out = await sbx.runShell("echo hello from local cluster");
console.log(out.stdout.trim());
```

### 3. 使用 `SandboxGroup` 进行批量 RL Rollout

```ts
import { StrataBoxClient } from "@stratabox/sdk";

await using client = new StrataBoxClient();

// 有界并发创建 16 个沙箱，部分失败时自动回滚已创建实例
await using group = await client.runContainerGroup(
  { baseLayer: "base:default", memoryLimitMb: 256, cpuCoresLimit: 1 },
  16,
  { concurrency: 8, cleanupOnError: true },
);

// 广播或按沙箱批量写文件、并发执行带 rollout 元数据的 Shell 命令、批量切换防火墙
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
// 离开作用域时自动并发执行 group.stopAll() / group.close()
```

### 4. 无状态 `FnCall` 极速快路径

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

### 5. 不可变镜像层流式上传与 OCI 导入

```ts
import { LayerKind } from "@stratabox/sdk";

if (!(await client.layerExists("ws/my-repo:v1"))) {
  // 纯 TypeScript 内置 tar.gz 打包，直接上传本地目录（零外部依赖）
  const layer = await client.uploadLayer("ws/my-repo:v1", "./local-repo-dir", {
    kind: LayerKind.WORKSPACE,
    overwrite: false,
  });
  console.log(layer.layerId, layer.sha256, layer.sizeBytes);
}

// O(1) 内存流式上传大型 .tar.gz、ReadableStream 或 AsyncIterable
const streamed = await client.uploadLayerStream("ws/large:v1", "./large-rootfs.tar.gz", {
  kind: LayerKind.WORKSPACE,
  format: "rootfs_tar",
});

// 直接在 Edge 节点导入 OCI 镜像为不可变基础层
const base = await client.importOciLayer("base/python:3.12", "docker:python:3.12-slim");
console.log(base.ociConfig?.workingDir, streamed.sizeBytes);
```

### 6. 交互式流式 Shell（`AsyncGenerator`）与取消终止

```ts
import { StreamChannel } from "@stratabox/sdk";

for await (const frame of sbx.streamShell("python3 -u script.py", {
  stdin: "hello\n",
  stdinEof: true,
  killOnCancel: true, // 提前 break 或超时时自动调用 streamKill() 清理进程组
})) {
  if (frame.channel === StreamChannel.STDOUT) process.stdout.write(frame.text);
  if (frame.channel === StreamChannel.STDERR) process.stderr.write(frame.text);
  if (frame.channel === StreamChannel.EXIT) console.log("exit:", frame.exitCode);
}
```

### 7. 平行宇宙分支 Fork、交互式 WebSocket PTY 与无状态端口预览 URL

```ts
import { SnapshotRestoreMode } from "@stratabox/sdk";

// 从运行中的沙箱一键并行克隆 8 个 CoW 分支（适用于 MCTS 树搜索 / Best-of-N Rollout）
await using clones = await sbx.fork(8, {
  restoreMode: SnapshotRestoreMode.UFFD,
  ttlSecs: 180,
  labels: { stage: "mcts-branch" },
});
console.log(clones.parentId, clones.snapshotId, clones.durationMs, clones[0]?.info.restoreMode);
const branchResults = await clones.runShellAll("pytest -q");

// 全双工交互式 WebSocket PTY（纯 Node 标准库 RFC 6455 实现）
await using pty = await sbx.connectPty({ cmd: "/bin/bash", cols: 120, rows: 40, cwd: "/workspace" });
await pty.resize(132, 43);
await pty.send("echo interactive-pty-ok && exit 0\n");
for await (const ev of pty) {
  if (ev.type === "output") process.stdout.write(ev.text);
  if (ev.type === "exit") console.log("PTY exit code:", ev.exitCode);
}

// 无状态泛域名端口预览 URL
console.log(sbx.previewUrl(8000, "sandbox.yourdomain.com"));
// => "https://8000-stratabox-edge-01-ctr-....sandbox.yourdomain.com"
```

### 8. GPU/MIG 租约分配、L7 时光机防污染与 Direct-Edge 原始二进制流式传输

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

// 零拷贝原始二进制流式上传与下载：通过 HMAC 票据旁路 ApiServer 直连 Edge 节点
await gpuSbx.uploadFileStream("/workspace/ckpt/weights.bin", weightsReadableStream, {
  mode: 0o640,
  createParents: true,
  directEdge: true, // 自动签发、缓存并在临近过期前刷新 x-stratabox-transfer-ticket
});

const reader = await gpuSbx.downloadFileStream("/workspace/ckpt/weights.bin", {
  offset: 0,
  maxBytes: 1024 * 1024,
  directEdge: true,
});
console.log("Auto-resumed:", reader.autoResumed);
const firstMiB = await reader.collectBytes();

// O(1) 内存流式导出整个目录为原始 .tar.gz 流
const tarReader = await gpuSbx.downloadTarStream("/workspace/ckpt", { directEdge: true });
await tarReader.writeToPath("./ckpt-backup.tar.gz");
```

### 9. CommonJS 用法

```cjs
const { StrataBoxClient, parseSandboxId } = require("@stratabox/sdk");

async function main() {
  const client = new StrataBoxClient(); // 默认连接 http://127.0.0.1:18080
  const health = await client.healthz();
  console.log(health, parseSandboxId("stratabox-edge-01-ctr-abc123"));
  await client.close();
}
main();
```

---

## 配置项与异常体系

### `StrataBoxClient` 配置项

| 配置项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `endpoint` | `string` | `STRATABOX_ENDPOINT` 或 `"http://127.0.0.1:18080"` | 控制面入口基础 URL |
| `token` | `string` | `STRATABOX_TOKEN` 或 `"stratabox-root-token"` | Bearer 鉴权令牌（传 `""` 禁用请求头） |
| `previewDomain` | `string` | `STRATABOX_PREVIEW_DOMAIN` 或 `"sandbox.localhost"` | `previewUrl()` 默认泛域名后缀 |
| `timeoutMs` | `number` | `60000` | 默认单次 HTTP 请求超时时间（毫秒） |
| `maxRetries` | `number` | `4` | 可重试状态码与瞬时网络错误最大重试次数 |
| `retryBaseDelayMs` | `number` | `50` | 等抖动指数退避初始延迟（毫秒） |
| `retryMaxDelayMs` | `number` | `2000` | 等抖动指数退避最大上限（毫秒） |
| `retryStatuses` | `readonly number[]` | `[429, 503]` | 自动退避重试的 HTTP 状态码（优先遵循 `Retry-After`） |
| `fetch` | `typeof fetch` | `globalThis.fetch` | 可选自定义 `fetch` 实现 |
| `headers` | `Record<string, string>` | `{}` | 附加到每次请求的默认请求头 |

### 类型化 `StrataBoxError` 异常类

所有异常类均同时导出 `StrataBox*Error` 别名（例如 `StrataBoxTransportTimeoutError`、`StrataBoxNotFoundError`）。

| 异常类 | 协议 `ErrorCode` | HTTP 状态码 | 说明 |
| :--- | :--- | :--- | :--- |
| `InvalidArgumentError` | `INVALID_ARGUMENT` | `400` | 参数非法或请求格式错误 |
| `InvalidSandboxIdError` | `INVALID_ARGUMENT` | `400` | `InvalidArgumentError` 子类（沙箱 ID 格式错误） |
| `UnsafeArchiveError` | `INVALID_ARGUMENT` | `400` | `InvalidArgumentError` 子类（归档路径穿越或非法条目） |
| `UnauthorizedError` | `UNAUTHORIZED` | `401` | 缺少、无效或过期的 Bearer Token |
| `ForbiddenError` | `FORBIDDEN` | `403` | IAM 权限不足或项目作用域受限 |
| `NotFoundError` | `NOT_FOUND` | `404` | 沙箱、镜像层、快照、项目或文件路径不存在 |
| `AlreadyExistsError` | `ALREADY_EXISTS` | `409` | 资源已存在（例如 `overwrite: false` 上传同名层） |
| `QuotaExceededError` | `QUOTA_EXCEEDED` | `429` | 超出多级嵌套项目配额上限 |
| `InternalError` | `INTERNAL` | `500` | 服务端内部错误 |
| `TransportError` | `INTERNAL` | `503` | `InternalError` 子类（客户端网络传输异常） |
| `TransportTimeoutError` | `TIMEOUT` | `504` | `TransportError` 子类（客户端 HTTP 超时，与服务端 `TimeoutError` 隔离） |
| `SandboxFailedError` | `SANDBOX_FAILED` | `502` | 沙箱崩溃或控制通道断开 |
| `ResourceExhaustedError` | `RESOURCE_EXHAUSTED` | `503` | 节点容量饱和（`isPlacementRetryable === true`） |
| `TimeoutError` | `TIMEOUT` | `504` | 服务端命令执行、代理或启动超时 |

---

## 本地开发与测试

```bash
# 安装 TypeScript 开发依赖
npm install

# 构建 ESM + CJS + .d.ts 产物
npm run build

# 运行离线单元测试、Mock Server 协议测试、tar 安全测试、LocalCluster 与 CJS 冒烟测试
npm test

# 连接真实 StrataBox 集群运行端到端实时集成测试
STRATABOX_ENDPOINT=http://127.0.0.1:18080 STRATABOX_TOKEN=stratabox-root-token npm run test:live
```

---

## 开源许可

本项目采用双许可协议，您可任选其一使用：

- [MIT License](LICENSE-MIT)
- [Apache License, Version 2.0](LICENSE-APACHE)

Copyright (c) 2026 `veralbor <openstrata@gmail.com>`。
