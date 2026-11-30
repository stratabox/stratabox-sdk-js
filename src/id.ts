/**
 * Stateless O(1) `SandboxId` codec (`stratabox-<edge_id>-<backend_code>-<uid>`).
 */

import { SANDBOX_ID_PREFIX } from "./constants.js";
import { InvalidSandboxIdError } from "./errors.js";
import {
  backendShortCode,
  tryNormalizeBackendKind,
  type BackendKind,
  type BackendKindInput,
} from "./models.js";

function isValidEdgeId(edgeId: string): boolean {
  if (edgeId.length === 0) {
    return false;
  }
  for (let i = 0; i < edgeId.length; i += 1) {
    const c = edgeId.charCodeAt(i);
    const isAlnum =
      (c >= 48 && c <= 57) || // 0-9
      (c >= 65 && c <= 90) || // A-Z
      (c >= 97 && c <= 122); // a-z
    if (!isAlnum && c !== 95 && c !== 45 && c !== 46) {
      // _, -, .
      return false;
    }
  }
  return true;
}

function isValidUid(uid: string): boolean {
  if (uid.length === 0) {
    return false;
  }
  for (let i = 0; i < uid.length; i += 1) {
    const c = uid.charCodeAt(i);
    const isAlnum =
      (c >= 48 && c <= 57) || // 0-9
      (c >= 65 && c <= 90) || // A-Z
      (c >= 97 && c <= 122); // a-z
    if (!isAlnum && c !== 95) {
      // _ (hyphens explicitly disallowed in uid)
      return false;
    }
  }
  return true;
}

/** Decoded components of a canonical `stratabox-<edge_id>-<backend_code>-<uid>` identifier. */
export interface SandboxIdParts {
  readonly raw: string;
  readonly edgeId: string;
  readonly backend: BackendKind;
  readonly backendCode: string;
  readonly uid: string;
}

/**
 * Parse a `stratabox-<edge_id>-<backend_code>-<uid>` identifier.
 * Throws `InvalidSandboxIdError` on malformed input.
 */
export function parseSandboxId(sandboxId: string): SandboxIdParts {
  if (typeof sandboxId !== "string" || !sandboxId.startsWith(SANDBOX_ID_PREFIX)) {
    throw new InvalidSandboxIdError("sandbox id must start with 'stratabox-'");
  }

  const rest = sandboxId.slice(SANDBOX_ID_PREFIX.length);
  const lastDash = rest.lastIndexOf("-");
  if (lastDash === -1) {
    throw new InvalidSandboxIdError(
      "sandbox id must have format 'stratabox-<edge_id>-<backend_code>-<uid>'",
    );
  }

  const beforeUid = rest.slice(0, lastDash);
  const uid = rest.slice(lastDash + 1);
  if (!isValidUid(uid)) {
    throw new InvalidSandboxIdError(
      "empty uid, invalid hyphen, or invalid character in uid",
    );
  }

  const prevDash = beforeUid.lastIndexOf("-");
  if (prevDash === -1) {
    throw new InvalidSandboxIdError(
      "sandbox id must have format 'stratabox-<edge_id>-<backend_code>-<uid>'",
    );
  }

  const edgeId = beforeUid.slice(0, prevDash);
  const backendCodeStr = beforeUid.slice(prevDash + 1);
  if (edgeId.length === 0) {
    throw new InvalidSandboxIdError("empty edge_id in sandbox id");
  }
  if (!isValidEdgeId(edgeId)) {
    throw new InvalidSandboxIdError("invalid character in sandbox id edge_id");
  }

  const backend = tryNormalizeBackendKind(backendCodeStr);
  if (backend === undefined) {
    throw new InvalidSandboxIdError(
      `unknown backend code '${backendCodeStr}' in sandbox id`,
    );
  }

  const shortCode = backendShortCode(backend);
  return {
    raw: `${SANDBOX_ID_PREFIX}${edgeId}-${shortCode}-${uid}`,
    edgeId,
    backend,
    backendCode: shortCode,
    uid,
  };
}

/** Stateless O(1) `edge_id` extraction from `stratabox-<edge_id>-<backend_code>-<uid>`. */
export function extractEdgeId(sandboxId: string): string {
  return parseSandboxId(sandboxId).edgeId;
}

/** Construct and validate a canonical `stratabox-<edge_id>-<backend_code>-<uid>` string. */
export function formatSandboxId(
  edgeId: string,
  backend: BackendKindInput,
  uid: string,
): string {
  if (!isValidEdgeId(edgeId)) {
    throw new InvalidSandboxIdError(`invalid edge_id '${edgeId}'`);
  }
  if (!isValidUid(uid)) {
    throw new InvalidSandboxIdError(`invalid uid '${uid}'`);
  }
  const normalized = tryNormalizeBackendKind(backend);
  if (normalized === undefined) {
    throw new InvalidSandboxIdError(`unknown backend '${String(backend)}'`);
  }
  return `${SANDBOX_ID_PREFIX}${edgeId}-${backendShortCode(normalized)}-${uid}`;
}
