/**
 * Protocol constants, default timeouts, and REST route templates.
 */

/** Offline OCI base-layer compaction size threshold: 3 GiB. */
export const COMPACTION_THRESHOLD_BYTES = 3 * 1024 * 1024 * 1024;

/** On-demand remote fetch and node-local L2 cache chunk size: 256 KiB. */
export const ON_DEMAND_CHUNK_BYTES = 256 * 1024;

/** `virtio-balloon` Free-Page Reporting (FPR) default page order (order 9 = 2 MiB). */
export const BALLOON_FPR_ORDER = 9;

/** Byte size of an order-9 contiguous physical block (512 * 4 KiB = 2 MiB). */
export const BALLOON_FPR_BLOCK_BYTES = (1 << BALLOON_FPR_ORDER) * 4096;

/** `virtio-pmem` guest `struct page` metadata overhead ratio denominator (`1 / 64`). */
export const VIRTIO_PMEM_STRUCT_PAGE_RATIO_DENOM = 64;

/** Default per-command stdout/stderr capture limit in `chronus`: 16 MiB. */
export const DEFAULT_MAX_STDOUT_BYTES = 16 * 1024 * 1024;

/** Default chunk size for auto-chunked file writes and disk file uploads: 16 MiB. */
export const DEFAULT_FILE_WRITE_CHUNK_BYTES = 16 * 1024 * 1024;

/** Default chunk size for auto-paginated file reads and disk file downloads: 16 MiB. */
export const DEFAULT_FILE_READ_CHUNK_BYTES = 16 * 1024 * 1024;

/** Maximum binary length-prefixed RPC frame / API body size: 64 MiB. */
export const MAX_RPC_FRAME_BYTES = 64 * 1024 * 1024;

/** On-premise cluster utilization threshold for cloud bursting (0.80). */
export const CLOUD_BURST_UTIL_THRESHOLD = 0.8;

/** Linux XFS extent-swap ioctl command (`0x586d`) blocked by seccomp. */
export const XFS_IOC_SWAPEXT_CMD = 0x586d;

/** Default container memory limit (4096 MiB). */
export const DEFAULT_MEMORY_LIMIT_MB = 4096;

/** Default CPU cores limit (4 cores). */
export const DEFAULT_CPU_CORES_LIMIT = 4;

/** Default idle running TTL before automatic stop (300 seconds). */
export const DEFAULT_TTL_RUNNING_STOP_SECS = 300;

/** Default hard maximum sandbox lifetime cap (14,400 seconds = 4 hours). */
export const DEFAULT_TTL_MAX_LIFETIME_SECS = 14_400;

/** Default sandbox creation timeout (120,000 ms). */
export const DEFAULT_CREATE_TIMEOUT_MS = 120_000;

/** Default shell execution timeout (60,000 ms). */
export const DEFAULT_EXEC_TIMEOUT_MS = 60_000;

/** Default in-sandbox HTTP proxy request timeout (30,000 ms). */
export const DEFAULT_HTTP_PROXY_TIMEOUT_MS = 30_000;

/** Default HTTP client timeout (60,000 ms). */
export const DEFAULT_CLIENT_TIMEOUT_MS = 60_000;

/** Extra client-side transport timeout grace added over server-side operation timeouts (5,000 ms). */
export const DEFAULT_TIMEOUT_GRACE_MS = 5_000;

/** Default timeout for large streaming layer uploads and OCI imports (600,000 ms = 10 min). */
export const DEFAULT_LAYER_TRANSFER_TIMEOUT_MS = 600_000;

/** Default initial user inside sandboxes (`"root"`). */
export const DEFAULT_INIT_USER = "root";

/** Default stateful `chronus` session identifier (`"default"`). */
export const DEFAULT_SESSION_ID = "default";

/** Default root bearer token for local clusters. */
export const DEFAULT_ROOT_TOKEN = "stratabox-root-token";

/** Default control-plane endpoint URL when neither explicit option nor `STRATABOX_ENDPOINT` is set. */
export const DEFAULT_STRATABOX_ENDPOINT = "http://127.0.0.1:18080";

/** Default bearer token when neither explicit option nor `STRATABOX_TOKEN` is set. */
export const DEFAULT_STRATABOX_TOKEN = DEFAULT_ROOT_TOKEN;

/** Default wildcard subdomain suffix for stateless sandbox port preview URLs (`"sandbox.localhost"`). */
export const DEFAULT_PREVIEW_DOMAIN = "sandbox.localhost";

/** Default Direct-Edge HMAC transfer ticket TTL (300 seconds). */
export const DEFAULT_TRANSFER_TICKET_TTL_SECS = 300;

/** Environment variable consulted for default control-plane endpoint. */
export const ENV_STRATABOX_ENDPOINT = "STRATABOX_ENDPOINT";

/** Environment variable consulted for default bearer authentication token. */
export const ENV_STRATABOX_TOKEN = "STRATABOX_TOKEN";

/** Environment variable consulted for default wildcard preview domain. */
export const ENV_STRATABOX_PREVIEW_DOMAIN = "STRATABOX_PREVIEW_DOMAIN";

/** Canonical sandbox identifier prefix (`"stratabox-"`). */
export const SANDBOX_ID_PREFIX = "stratabox-";

/** Default maximum retry attempts for retryable HTTP statuses and transient transport errors. */
export const DEFAULT_MAX_RETRIES = 4;

/** Default exponential backoff base delay in milliseconds. */
export const DEFAULT_RETRY_BASE_DELAY_MS = 50;

/** Default exponential backoff maximum delay in milliseconds. */
export const DEFAULT_RETRY_MAX_DELAY_MS = 2_000;

/** Default HTTP status codes retried with equal-jitter exponential backoff. */
export const DEFAULT_RETRY_STATUSES: readonly number[] = [429, 503];

/** Default bounded concurrency for `SandboxGroup` creation and bulk lifecycle operations. */
export const DEFAULT_GROUP_CONCURRENCY = 64;

/** Response header reporting how many `503 RESOURCE_EXHAUSTED` placement retries occurred. */
export const HEADER_PLACEMENT_RETRIES = "x-stratabox-placement-retries";

/** Response header indicating whether a data-plane operation triggered a transparent auto-resume. */
export const HEADER_AUTO_RESUMED = "x-stratabox-auto-resumed";

/** Response header reporting transparent auto-resume latency in milliseconds. */
export const HEADER_AUTO_RESUME_MS = "x-stratabox-auto-resume-ms";

/** Request header carrying an HMAC-SHA256 Direct-Edge data-plane transfer ticket. */
export const HEADER_TRANSFER_TICKET = "x-stratabox-transfer-ticket";

/** Canonical server-emitted telemetry HTTP response headers. */
export const TELEMETRY_HEADERS = {
  PLACEMENT_RETRIES: HEADER_PLACEMENT_RETRIES,
  AUTO_RESUMED: HEADER_AUTO_RESUMED,
  AUTO_RESUME_MS: HEADER_AUTO_RESUME_MS,
} as const;

/** REST route templates. */
export const ROUTES = {
  HEALTHZ: "/healthz",
  METRICS: "/metrics",

  IAM_PROJECTS: "/v1/iam/projects",
  IAM_PROJECT_BY_ID: "/v1/iam/projects/{project_id}",
  IAM_PROJECT_QUOTAS: "/v1/iam/projects/{project_id}/quotas",
  IAM_TOKENS: "/v1/iam/tokens",
  IAM_AUTHORIZE: "/v1/iam/authorize",

  WATCHER_FLEET: "/v1/watcher/fleet",
  WATCHER_REGISTER_EDGE: "/v1/watcher/edges/register",
  PLACEMENT_SELECT: "/v1/placement/select",

  SANDBOXES: "/v1/sandboxes",
  SANDBOX_BY_ID: "/v1/sandboxes/{id}",
  SANDBOX_EXEC: "/v1/sandboxes/{id}/exec",
  SANDBOX_STREAM_START: "/v1/sandboxes/{id}/stream/start",
  SANDBOX_STREAM_INPUT: "/v1/sandboxes/{id}/stream/input",
  SANDBOX_STREAM_POLL: "/v1/sandboxes/{id}/stream/poll",
  SANDBOX_STREAM_KILL: "/v1/sandboxes/{id}/stream/kill",
  SANDBOX_FILE_READ: "/v1/sandboxes/{id}/files/read",
  SANDBOX_FILE_WRITE: "/v1/sandboxes/{id}/files/write",
  SANDBOX_FILES_BATCH_WRITE: "/v1/sandboxes/{id}/files/batch_write",
  SANDBOX_FILES_DOWNLOAD_TAR: "/v1/sandboxes/{id}/files/download_tar",
  SANDBOX_FILE_RAW: "/v1/sandboxes/{id}/files/raw",
  SANDBOX_TAR_STREAM: "/v1/sandboxes/{id}/files/tar_stream",
  SANDBOX_TRANSFER_TICKET: "/v1/sandboxes/{id}/transfer_ticket",
  EDGE_SANDBOX_FILE_RAW: "/v1/edge/sandboxes/{id}/files/raw",
  EDGE_SANDBOX_TAR_STREAM: "/v1/edge/sandboxes/{id}/files/tar_stream",
  SANDBOX_FILE_LIST: "/v1/sandboxes/{id}/files/list",
  SANDBOX_FILE_STAT: "/v1/sandboxes/{id}/files/stat",
  SANDBOX_FILE_DELETE: "/v1/sandboxes/{id}/files/delete",
  SANDBOX_DIFF_FILES: "/v1/sandboxes/{id}/diff_files",
  SANDBOX_HTTP_PROXY: "/v1/sandboxes/{id}/http",
  SANDBOX_SESSION_CLOSE: "/v1/sandboxes/{id}/sessions/{session_id}/close",
  SANDBOX_PAUSE: "/v1/sandboxes/{id}/pause",
  SANDBOX_RESUME: "/v1/sandboxes/{id}/resume",
  SANDBOX_PACK_DIFF: "/v1/sandboxes/{id}/pack_diff",
  SANDBOX_FORK: "/v1/sandboxes/{id}/fork",
  SANDBOX_PTY: "/v1/sandboxes/{id}/pty",
  SANDBOX_PTY_WS: "/v1/sandboxes/{id}/pty",
  SANDBOX_NETWORK_RULES: "/v1/sandboxes/{id}/network_rules",
  SANDBOX_SNAPSHOTS: "/v1/sandboxes/{id}/snapshots",

  SNAPSHOTS: "/v1/snapshots",
  SNAPSHOT_BY_ID: "/v1/snapshots/{snapshot_id}",
  SNAPSHOT_CLONE: "/v1/snapshots/{snapshot_id}/clone",

  LAYERS: "/v1/layers",
  LAYERS_IMPORT_OCI: "/v1/layers/import_oci",
  LAYERS_UPLOAD: "/v1/layers/upload",
  LAYER_BY_ID: "/v1/layers/{id}",

  FNCALL_INVOKE: "/v1/fncall/invoke",
} as const;
