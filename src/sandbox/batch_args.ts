import { InvalidArgumentError } from "../errors.js";

export interface GroupLifecycleOptions {
  /** Maximum concurrent requests (default: 64). */
  concurrency?: number;
  /** Per-sandbox request timeout in milliseconds. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Override maximum retry attempts per sandbox call. */
  maxRetries?: number;
}

export interface GroupBatchOptions extends GroupLifecycleOptions {
  /**
   * When `true` (default), per-sandbox failures are caught and returned at their
   * corresponding index instead of aborting the batch. When `false`, throws on failure.
   */
  returnExceptions?: boolean;
}

export interface GroupRunShellOptions {
  sessionId?: string | readonly (string | undefined)[];
  cwd?: string | readonly (string | undefined)[];
  env?:
    | Readonly<Record<string, string>>
    | readonly (Readonly<Record<string, string>> | undefined)[];
  user?: string | readonly (string | undefined)[];
  timeoutMs?: number | readonly (number | undefined)[];
  timeout?: number | readonly (number | undefined)[];
  maxOutputBytes?: number | readonly (number | undefined)[];
  background?: boolean | readonly (boolean | undefined)[];
  stdin?: string | Uint8Array | readonly (string | Uint8Array | undefined)[];
  rolloutId?: string | readonly (string | undefined)[];
  stepSeq?: number | readonly (number | undefined)[];
  idempotencyKey?: string | readonly (string | undefined)[];
  concurrency?: number;
  returnExceptions?: boolean;
  signal?: AbortSignal;
  maxRetries?: number;
}

export interface GroupWriteFileOptions extends GroupBatchOptions {
  mode?: number;
  createDirs?: boolean;
  append?: boolean;
  chunkSize?: number;
}

export interface GroupUpdateNetworkRulesOptions extends GroupBatchOptions {
  /** Broadcast allowlist (`string[]`) or per-sandbox allowlists (`string[][]`). */
  customNetworkAllowlist?: readonly string[] | readonly (readonly string[])[];
  customAllowlist?: readonly string[] | readonly (readonly string[])[];
}

export function resolveBatchStrings(
  name: string,
  value: string | readonly string[],
  count: number,
): string[] {
  if (typeof value === "string") {
    return Array.from({ length: count }, () => value);
  }
  if (Array.isArray(value)) {
    if (value.length !== count) {
      throw new InvalidArgumentError(
        `${name} length (${value.length}) must match sandbox group size (${count})`,
      );
    }
    const out: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      if (typeof value[i] !== "string") {
        throw new InvalidArgumentError(`${name}[${i}] must be a string, got ${typeof value[i]}`);
      }
      out.push(value[i]!);
    }
    return out;
  }
  throw new InvalidArgumentError(`${name} must be a string or string[], got ${typeof value}`);
}

export function resolveOptionalStringBatch(
  name: string,
  value: string | readonly (string | undefined)[] | undefined,
  count: number,
): Array<string | undefined> {
  if (value === undefined || typeof value === "string") {
    return Array.from({ length: count }, () => value);
  }
  if (Array.isArray(value)) {
    if (value.length !== count) {
      throw new InvalidArgumentError(
        `${name} length (${value.length}) must match sandbox group size (${count})`,
      );
    }
    const out: Array<string | undefined> = [];
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (item !== undefined && typeof item !== "string") {
        throw new InvalidArgumentError(
          `${name}[${i}] must be string | undefined, got ${typeof item}`,
        );
      }
      out.push(item);
    }
    return out;
  }
  throw new InvalidArgumentError(
    `${name} must be string, (string | undefined)[], or undefined, got ${typeof value}`,
  );
}

export function resolveOptionalNumberBatch(
  name: string,
  value: number | readonly (number | undefined)[] | undefined,
  count: number,
  validator?: (val: number, fieldName: string) => number,
): Array<number | undefined> {
  if (value === undefined) {
    return Array.from({ length: count }, () => undefined);
  }
  if (typeof value === "number") {
    const validated = validator ? validator(value, name) : value;
    return Array.from({ length: count }, () => validated);
  }
  if (Array.isArray(value)) {
    if (value.length !== count) {
      throw new InvalidArgumentError(
        `${name} length (${value.length}) must match sandbox group size (${count})`,
      );
    }
    const out: Array<number | undefined> = [];
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (item === undefined) {
        out.push(undefined);
      } else if (typeof item === "number") {
        out.push(validator ? validator(item, `${name}[${i}]`) : item);
      } else {
        throw new InvalidArgumentError(
          `${name}[${i}] must be number | undefined, got ${typeof item}`,
        );
      }
    }
    return out;
  }
  throw new InvalidArgumentError(
    `${name} must be number, (number | undefined)[], or undefined, got ${typeof value}`,
  );
}

export function resolveOptionalBoolBatch(
  name: string,
  value: boolean | readonly (boolean | undefined)[] | undefined,
  count: number,
): Array<boolean | undefined> {
  if (value === undefined || typeof value === "boolean") {
    return Array.from({ length: count }, () => value);
  }
  if (Array.isArray(value)) {
    if (value.length !== count) {
      throw new InvalidArgumentError(
        `${name} length (${value.length}) must match sandbox group size (${count})`,
      );
    }
    const out: Array<boolean | undefined> = [];
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (item !== undefined && typeof item !== "boolean") {
        throw new InvalidArgumentError(
          `${name}[${i}] must be boolean | undefined, got ${typeof item}`,
        );
      }
      out.push(item);
    }
    return out;
  }
  throw new InvalidArgumentError(
    `${name} must be boolean, (boolean | undefined)[], or undefined, got ${typeof value}`,
  );
}

export function resolveOptionalEnvBatch(
  value:
    | Readonly<Record<string, string>>
    | readonly (Readonly<Record<string, string>> | undefined)[]
    | undefined,
  count: number,
): Array<Readonly<Record<string, string>> | undefined> {
  if (value === undefined) {
    return Array.from({ length: count }, () => undefined);
  }
  if (Array.isArray(value)) {
    if (value.length !== count) {
      throw new InvalidArgumentError(
        `env length (${value.length}) must match sandbox group size (${count})`,
      );
    }
    return value.map((item, idx) => {
      if (item === undefined) {
        return undefined;
      }
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw new InvalidArgumentError(`env[${idx}] must be an object or undefined`);
      }
      return { ...item };
    });
  }
  if (typeof value === "object" && value !== null) {
    const shared: Record<string, string> = { ...(value as Readonly<Record<string, string>>) };
    return Array.from({ length: count }, () => shared);
  }
  throw new InvalidArgumentError(`env must be an object or array of objects, got ${typeof value}`);
}

export function resolveOptionalStdinBatch(
  value: string | Uint8Array | readonly (string | Uint8Array | undefined)[] | undefined,
  count: number,
): Array<string | Uint8Array | undefined> {
  if (value === undefined || typeof value === "string" || value instanceof Uint8Array) {
    return Array.from({ length: count }, () => value);
  }
  if (Array.isArray(value)) {
    if (value.length !== count) {
      throw new InvalidArgumentError(
        `stdin length (${value.length}) must match sandbox group size (${count})`,
      );
    }
    const out: Array<string | Uint8Array | undefined> = [];
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (item !== undefined && typeof item !== "string" && !(item instanceof Uint8Array)) {
        throw new InvalidArgumentError(
          `stdin[${i}] must be string | Uint8Array | undefined, got ${typeof item}`,
        );
      }
      out.push(item);
    }
    return out;
  }
  throw new InvalidArgumentError(
    `stdin must be string, Uint8Array, array, or undefined, got ${typeof value}`,
  );
}

export function resolveWriteContentBatch(
  value: string | Uint8Array | readonly (string | Uint8Array)[],
  count: number,
): Array<string | Uint8Array> {
  if (typeof value === "string" || value instanceof Uint8Array) {
    return Array.from({ length: count }, () => value);
  }
  if (Array.isArray(value)) {
    if (value.length !== count) {
      throw new InvalidArgumentError(
        `contentOrContents length (${value.length}) must match sandbox group size (${count})`,
      );
    }
    const out: Array<string | Uint8Array> = [];
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (typeof item !== "string" && !(item instanceof Uint8Array)) {
        throw new InvalidArgumentError(
          `contentOrContents[${i}] must be string or Uint8Array, got ${typeof item}`,
        );
      }
      out.push(item);
    }
    return out;
  }
  throw new InvalidArgumentError(
    `contentOrContents must be string, Uint8Array, or array, got ${typeof value}`,
  );
}

export function resolveNetworkRulesBatch(
  value: Readonly<Record<string, boolean>> | readonly Readonly<Record<string, boolean>>[],
  count: number,
): Array<Record<string, boolean>> {
  if (Array.isArray(value)) {
    if (value.length !== count) {
      throw new InvalidArgumentError(
        `networkRules length (${value.length}) must match sandbox group size (${count})`,
      );
    }
    return value.map((item, idx) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw new InvalidArgumentError(`networkRules[${idx}] must be a Record<string, boolean>`);
      }
      const norm: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(item)) {
        norm[k] = Boolean(v);
      }
      return norm;
    });
  }
  if (typeof value === "object" && value !== null) {
    const shared: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(value)) {
      shared[k] = Boolean(v);
    }
    return Array.from({ length: count }, () => ({ ...shared }));
  }
  throw new InvalidArgumentError(
    `networkRules must be Record<string, boolean> or array, got ${typeof value}`,
  );
}

export function resolveAllowlistBatch(
  raw: readonly string[] | readonly (readonly string[])[] | undefined,
  count: number,
): string[][] {
  if (raw === undefined) {
    return Array.from({ length: count }, () => []);
  }
  if (!Array.isArray(raw)) {
    throw new InvalidArgumentError(
      `customNetworkAllowlist must be string[] or string[][], got ${typeof raw}`,
    );
  }
  if (raw.length === 0) {
    return Array.from({ length: count }, () => []);
  }
  if (raw.every((item) => typeof item === "string")) {
    const shared = [...(raw as readonly string[])];
    return Array.from({ length: count }, () => [...shared]);
  }
  if (raw.length !== count) {
    throw new InvalidArgumentError(
      `customNetworkAllowlist length (${raw.length}) must match sandbox group size (${count})`,
    );
  }
  const out: string[][] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const sub = raw[i];
    if (!Array.isArray(sub)) {
      throw new InvalidArgumentError(
        `customNetworkAllowlist[${i}] must be string[], got ${typeof sub}`,
      );
    }
    const entries: string[] = [];
    for (let j = 0; j < sub.length; j += 1) {
      if (typeof sub[j] !== "string") {
        throw new InvalidArgumentError(
          `customNetworkAllowlist[${i}][${j}] must be string, got ${typeof sub[j]}`,
        );
      }
      entries.push(sub[j]!);
    }
    out.push(entries);
  }
  return out;
}
