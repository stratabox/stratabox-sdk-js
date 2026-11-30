import { DEFAULT_PREVIEW_DOMAIN, DEFAULT_STRATABOX_ENDPOINT } from "../constants.js";
import { InvalidArgumentError } from "../errors.js";
import { validateBoundedInt, type PreviewUrlOptions } from "../models.js";

function parseEndpointSchemeAndPort(endpoint: string): { scheme: string; port?: number } {
  const trimmed = endpoint.trim();
  const schemeIdx = trimmed.indexOf("://");
  const rawScheme = schemeIdx >= 0 ? trimmed.slice(0, schemeIdx).toLowerCase() : "http";
  const rest = schemeIdx >= 0 ? trimmed.slice(schemeIdx + 3) : trimmed;
  const scheme = rawScheme === "ws" ? "http" : rawScheme === "wss" ? "https" : rawScheme;

  const authority = rest.split("/")[0] ?? "";
  let portStr: string | undefined;
  if (authority.startsWith("[")) {
    const closeIdx = authority.indexOf("]");
    if (closeIdx >= 0 && authority[closeIdx + 1] === ":") {
      portStr = authority.slice(closeIdx + 2);
    }
  } else {
    const colonIdx = authority.lastIndexOf(":");
    if (colonIdx >= 0) {
      portStr = authority.slice(colonIdx + 1);
    }
  }

  if (portStr !== undefined && /^\d+$/.test(portStr)) {
    const parsed = Number(portStr);
    if (parsed >= 1 && parsed <= 65535) {
      return { scheme, port: parsed };
    }
  }
  return { scheme };
}

export function resolvePreviewUrlOptions(
  domainOrOptions?: string | PreviewUrlOptions,
  extraOptions?: PreviewUrlOptions,
): PreviewUrlOptions {
  if (typeof domainOrOptions === "string") {
    return { ...(extraOptions ?? {}), domain: domainOrOptions };
  }
  if (domainOrOptions !== undefined && typeof domainOrOptions === "object" && domainOrOptions !== null) {
    return { ...domainOrOptions, ...(extraOptions ?? {}) };
  }
  if (domainOrOptions !== undefined) {
    throw new InvalidArgumentError(
      `domainOrOptions must be a domain string or PreviewUrlOptions, got ${typeof domainOrOptions}`,
    );
  }
  return extraOptions ?? {};
}

/**
 * Format a stateless wildcard subdomain preview URL (`{scheme}://{port}-{sandboxId}.{domain}`).
 */
export function formatPreviewUrl(
  sandboxId: string,
  port: number,
  options: {
    endpoint?: string;
    configuredDomain?: string;
    domain?: string;
    scheme?: string;
  } = {},
): string {
  const cleanId = typeof sandboxId === "string" ? sandboxId.trim() : "";
  if (cleanId.length === 0) {
    throw new InvalidArgumentError("sandboxId must not be empty");
  }
  const validPort = validateBoundedInt(port, 1, 65535, "port");

  const { scheme: epScheme, port: epPort } = parseEndpointSchemeAndPort(
    options.endpoint ?? DEFAULT_STRATABOX_ENDPOINT,
  );

  const explicitDomain =
    options.domain !== undefined && typeof options.domain === "string" && options.domain.trim().length > 0;
  if (options.domain !== undefined && typeof options.domain !== "string") {
    throw new InvalidArgumentError(`domain must be a string, got ${typeof options.domain}`);
  }

  let rawDom: string;
  if (explicitDomain) {
    rawDom = options.domain!.trim();
  } else if (options.configuredDomain !== undefined && options.configuredDomain.trim().length > 0) {
    rawDom = options.configuredDomain.trim();
  } else {
    rawDom = DEFAULT_PREVIEW_DOMAIN;
  }

  let domScheme: string | undefined;
  let domNetloc: string;
  const domSchemeIdx = rawDom.indexOf("://");
  if (domSchemeIdx >= 0) {
    const s = rawDom.slice(0, domSchemeIdx).trim().toLowerCase();
    domScheme = s.length > 0 ? s : undefined;
    domNetloc = rawDom.slice(domSchemeIdx + 3).split("/")[0] ?? "";
  } else {
    domNetloc = rawDom.split("/")[0] ?? "";
  }

  domNetloc = domNetloc.replace(/^\.+/, "").replace(/\/+$/, "");
  if (domNetloc.length === 0) {
    throw new InvalidArgumentError("preview domain must not be empty");
  }

  const domHasPort = domNetloc.includes(":");
  const domHost = (domNetloc.split(":")[0] ?? "").toLowerCase();
  if (domHost.length === 0) {
    throw new InvalidArgumentError(`invalid preview domain '${rawDom}'`);
  }
  const isLocalhostDom = domHost === "localhost" || domHost.endsWith(".localhost");

  let finalScheme: string;
  if (options.scheme !== undefined && options.scheme.trim().length > 0) {
    finalScheme = options.scheme.trim().toLowerCase().replace(/[:/]+$/, "");
  } else if (domScheme !== undefined) {
    finalScheme = domScheme;
  } else if (explicitDomain && !isLocalhostDom) {
    finalScheme = "https";
  } else if (epScheme === "http" || epScheme === "https") {
    finalScheme = epScheme;
  } else {
    finalScheme = "http";
  }

  if (!domHasPort && !(explicitDomain && !isLocalhostDom) && epPort !== undefined) {
    const isDefaultPort =
      (finalScheme === "http" && epPort === 80) || (finalScheme === "https" && epPort === 443);
    if (!isDefaultPort) {
      domNetloc = `${domNetloc}:${epPort}`;
    }
  }

  return `${finalScheme}://${validPort}-${cleanId}.${domNetloc}`;
}
