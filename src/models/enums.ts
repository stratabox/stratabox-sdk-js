import { InvalidArgumentError } from "../errors.js";

export const BackendKind = {
  FNCALL: "fncall",
  CONTAINER: "container",
  MICROVM: "microvm",
  FULLVM: "fullvm",
} as const;

export type BackendKind = (typeof BackendKind)[keyof typeof BackendKind];

/** Accepts canonical wire names (`"container"`) or short codes (`"ctr"`, `"uvm"`, `"vm"`, `"fn"`). */
export type BackendKindInput =
  | BackendKind
  | "fn"
  | "fn_call"
  | "ctr"
  | "uvm"
  | "micro_vm"
  | "vm"
  | "full_vm"
  | (string & {});

const BACKEND_SHORT_CODES: Record<BackendKind, string> = {
  [BackendKind.FNCALL]: "fn",
  [BackendKind.CONTAINER]: "ctr",
  [BackendKind.MICROVM]: "uvm",
  [BackendKind.FULLVM]: "vm",
};

const BACKEND_LOOKUP: Record<string, BackendKind> = {
  fn: BackendKind.FNCALL,
  fncall: BackendKind.FNCALL,
  fn_call: BackendKind.FNCALL,
  ctr: BackendKind.CONTAINER,
  container: BackendKind.CONTAINER,
  uvm: BackendKind.MICROVM,
  microvm: BackendKind.MICROVM,
  micro_vm: BackendKind.MICROVM,
  vm: BackendKind.FULLVM,
  fullvm: BackendKind.FULLVM,
  full_vm: BackendKind.FULLVM,
};

export function backendShortCode(backend: BackendKind): string {
  return BACKEND_SHORT_CODES[backend];
}

export function tryNormalizeBackendKind(value: string): BackendKind | undefined {
  return BACKEND_LOOKUP[value.trim().toLowerCase()];
}

export function normalizeBackendKind(value: BackendKindInput): BackendKind {
  const mapped = tryNormalizeBackendKind(String(value));
  if (mapped === undefined) {
    throw new InvalidArgumentError(`unknown backend '${String(value)}'`);
  }
  return mapped;
}

export const QoSClass = {
  LS: "LS",
  BE: "BE",
} as const;

export type QoSClass = (typeof QoSClass)[keyof typeof QoSClass];
export type QoSClassInput = QoSClass | "ls" | "be" | (string & {});

export function normalizeQoSClass(value: QoSClassInput): QoSClass {
  const norm = String(value).trim().toUpperCase();
  if (norm === QoSClass.LS || norm === QoSClass.BE) {
    return norm;
  }
  throw new InvalidArgumentError(`qosClass must be 'LS' or 'BE', got '${String(value)}'`);
}

export const SandboxState = {
  CREATING: "CREATING",
  RUNNING: "RUNNING",
  PAUSED: "PAUSED",
  STOPPING: "STOPPING",
  STOPPED: "STOPPED",
  FAILED: "FAILED",
} as const;

export type SandboxState = (typeof SandboxState)[keyof typeof SandboxState];
export type SandboxStateInput = SandboxState | Lowercase<SandboxState> | (string & {});

const SANDBOX_STATES = new Set<string>(Object.values(SandboxState));

export function normalizeSandboxState(value: SandboxStateInput): SandboxState {
  const norm = String(value).trim().toUpperCase();
  if (SANDBOX_STATES.has(norm)) {
    return norm as SandboxState;
  }
  throw new InvalidArgumentError(`unknown sandbox state '${String(value)}'`);
}

export function isTerminalSandboxState(state: SandboxState): boolean {
  return state === SandboxState.STOPPED || state === SandboxState.FAILED;
}

export const LayerKind = {
  BASE: "base",
  WORKSPACE: "workspace",
  TOOLKIT: "toolkit",
} as const;

export type LayerKind = (typeof LayerKind)[keyof typeof LayerKind];
export type LayerKindInput = LayerKind | Uppercase<LayerKind> | (string & {});

export function normalizeLayerKind(value: LayerKindInput): LayerKind {
  const norm = String(value).trim().toLowerCase();
  if (norm === LayerKind.BASE || norm === LayerKind.WORKSPACE || norm === LayerKind.TOOLKIT) {
    return norm;
  }
  throw new InvalidArgumentError(
    `layerKind must be 'base', 'workspace', or 'toolkit', got '${String(value)}'`,
  );
}

export const LayerUploadFormat = {
  ROOTFS_TAR: "rootfs_tar",
  OCI_TAR: "oci_tar",
} as const;

export type LayerUploadFormat = (typeof LayerUploadFormat)[keyof typeof LayerUploadFormat];
export type LayerUploadFormatInput = LayerUploadFormat | (string & {});

export function normalizeLayerUploadFormat(value: LayerUploadFormatInput): LayerUploadFormat {
  const norm = String(value).trim().toLowerCase();
  if (norm === LayerUploadFormat.ROOTFS_TAR || norm === LayerUploadFormat.OCI_TAR) {
    return norm;
  }
  throw new InvalidArgumentError(
    `format must be 'rootfs_tar' or 'oci_tar', got '${String(value)}'`,
  );
}

export const GpuMode = {
  NONE: "none",
  SHARED: "shared",
  EXCLUSIVE_MIG: "exclusive_mig",
} as const;

export type GpuMode = (typeof GpuMode)[keyof typeof GpuMode];
export type GpuModeInput = GpuMode | "mig" | Uppercase<GpuMode> | (string & {});

export function normalizeGpuMode(value: GpuModeInput): GpuMode {
  if (typeof value !== "string") {
    throw new InvalidArgumentError(
      `gpuMode must be 'none', 'shared', or 'exclusive_mig', got ${String(value)}`,
    );
  }
  const norm = value.trim().toLowerCase();
  if (norm === "mig") {
    return GpuMode.EXCLUSIVE_MIG;
  }
  if (norm === GpuMode.NONE || norm === GpuMode.SHARED || norm === GpuMode.EXCLUSIVE_MIG) {
    return norm;
  }
  throw new InvalidArgumentError(
    `gpuMode must be 'none', 'shared', or 'exclusive_mig', got '${String(value)}'`,
  );
}

export const StreamChannel = {
  STDIN: "stdin",
  STDOUT: "stdout",
  STDERR: "stderr",
  EXIT: "exit",
  ERROR: "error",
} as const;

export type StreamChannel = (typeof StreamChannel)[keyof typeof StreamChannel];

const STREAM_CHANNELS = new Set<string>(Object.values(StreamChannel));

export function normalizeStreamChannel(value: string): StreamChannel {
  const norm = value.trim().toLowerCase();
  if (STREAM_CHANNELS.has(norm)) {
    return norm as StreamChannel;
  }
  throw new InvalidArgumentError(`unknown stream channel '${value}'`);
}

export const Permission = {
  CREATE: "create",
  DELETE: "delete",
  PAUSE: "pause",
  PACK_DIFF: "pack_diff",
  MANAGE_SUBPROJECT: "manage_subproject",
  UPDATE_NETWORK: "update_network",
  FN_CALL: "fn_call",
} as const;

export type Permission = (typeof Permission)[keyof typeof Permission];
export type PermissionInput = Permission | "fncall" | (string & {});

const PERMISSIONS = new Set<string>(Object.values(Permission));

export function normalizePermission(value: PermissionInput): Permission {
  const norm = String(value).trim().toLowerCase();
  if (norm === "fncall") {
    return Permission.FN_CALL;
  }
  if (PERMISSIONS.has(norm)) {
    return norm as Permission;
  }
  throw new InvalidArgumentError(`unknown IAM permission '${String(value)}'`);
}

export const FileChangeKind = {
  ADDED: "added",
  MODIFIED: "modified",
  DELETED: "deleted",
  OPAQUE_DIR: "opaque_dir",
} as const;

export type FileChangeKind = (typeof FileChangeKind)[keyof typeof FileChangeKind];

const FILE_CHANGE_KINDS = new Set<string>(Object.values(FileChangeKind));

export function normalizeFileChangeKind(value: string): FileChangeKind {
  const norm = value.trim().toLowerCase();
  if (FILE_CHANGE_KINDS.has(norm)) {
    return norm as FileChangeKind;
  }
  throw new InvalidArgumentError(
    `file change kind must be 'added', 'modified', 'deleted', or 'opaque_dir', got '${value}'`,
  );
}

export const SnapshotKind = {
  FULL: "full",
  DIFF: "diff",
} as const;

export type SnapshotKind = (typeof SnapshotKind)[keyof typeof SnapshotKind];
export type SnapshotKindInput = SnapshotKind | Uppercase<SnapshotKind> | (string & {});

export function normalizeSnapshotKind(value: SnapshotKindInput): SnapshotKind {
  const norm = String(value).trim().toLowerCase();
  if (norm === SnapshotKind.FULL || norm === SnapshotKind.DIFF) {
    return norm;
  }
  throw new InvalidArgumentError(
    `snapshotKind must be 'full' or 'diff', got '${String(value)}'`,
  );
}

export const SnapshotRestoreMode = {
  AUTO: "auto",
  FILE: "file",
  UFFD: "uffd",
} as const;

export type SnapshotRestoreMode = (typeof SnapshotRestoreMode)[keyof typeof SnapshotRestoreMode];
export type SnapshotRestoreModeInput =
  | SnapshotRestoreMode
  | Uppercase<SnapshotRestoreMode>
  | (string & {});

export function normalizeSnapshotRestoreMode(value: SnapshotRestoreModeInput): SnapshotRestoreMode {
  if (typeof value !== "string") {
    throw new InvalidArgumentError(
      `snapshotRestoreMode must be 'auto', 'file', or 'uffd', got ${String(value)}`,
    );
  }
  const norm = value.trim().toLowerCase();
  if (
    norm === SnapshotRestoreMode.AUTO ||
    norm === SnapshotRestoreMode.FILE ||
    norm === SnapshotRestoreMode.UFFD
  ) {
    return norm;
  }
  throw new InvalidArgumentError(
    `snapshotRestoreMode must be 'auto', 'file', or 'uffd', got '${String(value)}'`,
  );
}

export const TransferTicketScope = {
  READ: "read",
  WRITE: "write",
  READ_WRITE: "read_write",
} as const;

export type TransferTicketScope = (typeof TransferTicketScope)[keyof typeof TransferTicketScope];
export type TransferTicketScopeInput =
  | TransferTicketScope
  | "rw"
  | "all"
  | "exec"
  | Uppercase<TransferTicketScope>
  | (string & {});

export function normalizeTransferTicketScope(value: TransferTicketScopeInput): TransferTicketScope {
  if (typeof value !== "string") {
    throw new InvalidArgumentError(
      `scope must be 'read', 'write', or 'read_write', got ${String(value)}`,
    );
  }
  const norm = value.trim().toLowerCase();
  if (norm === TransferTicketScope.READ || norm === TransferTicketScope.WRITE) {
    return norm;
  }
  if (norm === TransferTicketScope.READ_WRITE || norm === "rw" || norm === "all" || norm === "exec") {
    return TransferTicketScope.READ_WRITE;
  }
  throw new InvalidArgumentError(
    `scope must be 'read', 'write', or 'read_write', got '${String(value)}'`,
  );
}
