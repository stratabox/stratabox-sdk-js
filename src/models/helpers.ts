import { DEFAULT_CPU_CORES_LIMIT } from "../constants.js";
import { InvalidArgumentError } from "../errors.js";

export function encodeBase64(data: Uint8Array | string): string {
  const buf =
    typeof data === "string"
      ? Buffer.from(data, "utf8")
      : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return buf.toString("base64");
}

export function decodeBase64(b64: string): Uint8Array {
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export function validateTimeoutMs(value: number, fieldName = "timeoutMs"): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new InvalidArgumentError(
      `${fieldName} must be a finite non-negative number, got ${String(value)}`,
    );
  }
  return Math.round(value);
}

export function validateCpuCoresLimit(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new InvalidArgumentError(
      `cpuCoresLimit must be a finite number > 0, got ${String(value)}`,
    );
  }
  return Math.max(1, Math.ceil(value));
}

export function validateNonNegativeInt(value: number, fieldName: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new InvalidArgumentError(
      `${fieldName} must be a non-negative integer, got ${String(value)}`,
    );
  }
  return value;
}

export function validatePositiveInt(value: number, fieldName: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new InvalidArgumentError(
      `${fieldName} must be a positive integer, got ${String(value)}`,
    );
  }
  return value;
}

export function validateBoundedInt(
  value: number,
  min: number,
  max: number,
  fieldName: string,
): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new InvalidArgumentError(
      `${fieldName} must be an integer in ${min}..=${max}, got ${String(value)}`,
    );
  }
  return value;
}

export function validateGpuCount(value: number): number {
  return validatePositiveInt(value, "gpuCount");
}

export function validateKnowledgeCutoff(value: string): string {
  if (typeof value !== "string") {
    throw new InvalidArgumentError(
      `knowledgeCutoff must be an ISO-8601 date/timestamp string, got ${typeof value}`,
    );
  }
  const cleaned = value.trim();
  if (cleaned.length === 0) {
    throw new InvalidArgumentError("knowledgeCutoff must not be empty");
  }
  return cleaned;
}

export function normalizeBlockedRepos(blockedRepos?: readonly string[]): string[] {
  if (blockedRepos === undefined || blockedRepos === null) {
    return [];
  }
  if (!Array.isArray(blockedRepos)) {
    throw new InvalidArgumentError(
      `blockedRepos must be an array of repository strings, got ${typeof blockedRepos}`,
    );
  }
  const out: string[] = [];
  for (let i = 0; i < blockedRepos.length; i += 1) {
    const entry = blockedRepos[i];
    if (typeof entry !== "string") {
      throw new InvalidArgumentError(
        `blockedRepos[${i}] must be a string, got ${typeof entry}`,
      );
    }
    const cleaned = entry.trim();
    if (cleaned.length > 0) {
      out.push(cleaned);
    }
  }
  return out;
}

export function normalizeInitDirs(initDirs?: readonly string[]): string[] {
  if (initDirs === undefined || initDirs === null) {
    return [];
  }
  if (!Array.isArray(initDirs)) {
    throw new InvalidArgumentError(
      `initDirs must be an array of directory path strings, got ${typeof initDirs}`,
    );
  }
  const out: string[] = [];
  for (let i = 0; i < initDirs.length; i += 1) {
    const entry = initDirs[i];
    if (typeof entry !== "string") {
      throw new InvalidArgumentError(
        `initDirs[${i}] must be a string, got ${typeof entry}`,
      );
    }
    const cleaned = entry.trim();
    if (cleaned.length > 0) {
      out.push(cleaned);
    }
  }
  return out;
}

export function resolveCpuLimits(
  cpuCoresLimit?: number,
  cpuMillicores?: number,
): { cpuCoresLimit: number; cpuMillicores: number } {
  if (cpuMillicores !== undefined) {
    const millicores = validatePositiveInt(cpuMillicores, "cpuMillicores");
    const cores = Math.max(1, Math.ceil(millicores / 1000));
    return { cpuCoresLimit: cores, cpuMillicores: millicores };
  }
  const rawCores = cpuCoresLimit !== undefined ? cpuCoresLimit : DEFAULT_CPU_CORES_LIMIT;
  const cores = validateCpuCoresLimit(rawCores);
  const millicores = Math.max(100, Math.round(rawCores * 1000));
  return { cpuCoresLimit: cores, cpuMillicores: millicores };
}

export function asRecord(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidArgumentError(`expected object for ${context}`);
  }
  return value as Record<string, unknown>;
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((v) => String(v));
}

export function asBoolRecord(value: unknown): Record<string, boolean> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = Boolean(v);
  }
  return out;
}

export function asStringRecord(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = String(v);
  }
  return out;
}
