import { lstat, readlink } from "node:fs/promises";
import path from "node:path";

import { UnsafeArchiveError } from "../errors.js";
import { MAX_SYMLINK_HOPS, type ParsedTarEntry } from "./types.js";

export interface ValidatedTarEntry {
  readonly member: ParsedTarEntry;
  readonly parts: readonly string[];
  readonly linkParts?: readonly string[];
}

export interface ClassifiedTarMembers {
  readonly dirEntries: ValidatedTarEntry[];
  readonly fileEntries: ValidatedTarEntry[];
  readonly linkEntries: ValidatedTarEntry[];
  readonly symEntries: ValidatedTarEntry[];
}

export function normalizeTarMemberParts(name: string): string[] {
  if (name.includes("\0")) {
    throw new UnsafeArchiveError(`unsafe NUL byte in tar member path: '${name}'`);
  }
  if (
    name.startsWith("/") ||
    name.startsWith("\\") ||
    name.includes("\\") ||
    /^[A-Za-z]:/.test(name)
  ) {
    throw new UnsafeArchiveError(`unsafe absolute or backslash tar member path: '${name}'`);
  }
  const parts: string[] = [];
  for (const seg of name.split("/")) {
    if (seg === "..") {
      throw new UnsafeArchiveError(`unsafe path traversal in tar member path: '${name}'`);
    }
    if (seg === "" || seg === ".") {
      continue;
    }
    parts.push(seg);
  }
  return parts;
}

export function isWithinRoot(destRoot: string, candidate: string): boolean {
  if (candidate === destRoot) {
    return true;
  }
  const prefix = destRoot.endsWith(path.sep) ? destRoot : `${destRoot}${path.sep}`;
  return candidate.startsWith(prefix);
}

export function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "ENOENT"
  );
}

export async function verifySymlinkWithinRoot(
  targetPath: string,
  destRoot: string,
  memberName: string,
  linkname: string,
): Promise<void> {
  const relFromRoot = path.relative(destRoot, targetPath);
  const queue = relFromRoot.split(path.sep).filter((p) => p.length > 0);
  let cur = destRoot;
  let hops = 0;

  while (queue.length > 0) {
    const part = queue.shift()!;
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      cur = path.dirname(cur);
      if (!isWithinRoot(destRoot, cur)) {
        throw new UnsafeArchiveError(
          `unsafe chained symlink escape in tar archive: '${memberName}' -> '${linkname}'`,
        );
      }
      continue;
    }

    const next = path.join(cur, part);
    if (!isWithinRoot(destRoot, next)) {
      throw new UnsafeArchiveError(
        `unsafe chained symlink escape in tar archive: '${memberName}' -> '${linkname}'`,
      );
    }

    let st: Awaited<ReturnType<typeof lstat>> | undefined;
    try {
      st = await lstat(next);
    } catch (err) {
      if (isEnoent(err)) {
        cur = next;
        continue;
      }
      throw new UnsafeArchiveError(
        `unresolvable symlink target in tar archive: '${memberName}' -> '${linkname}'`,
        { cause: err },
      );
    }

    if (st.isSymbolicLink()) {
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) {
        throw new UnsafeArchiveError(
          `unsafe symlink cycle in tar archive: '${memberName}' -> '${linkname}'`,
        );
      }
      const target = await readlink(next);
      if (target.startsWith("/") || target.includes("\\") || /^[A-Za-z]:/.test(target)) {
        throw new UnsafeArchiveError(
          `unsafe absolute symlink target in tar archive: '${memberName}' -> '${linkname}'`,
        );
      }
      const targetParts = target.split("/").filter((s) => s.length > 0 && s !== ".");
      queue.unshift(...targetParts);
      continue;
    }

    cur = next;
  }

  if (!isWithinRoot(destRoot, cur)) {
    throw new UnsafeArchiveError(
      `unsafe chained symlink escape in tar archive: '${memberName}' -> '${linkname}'`,
    );
  }
}

export function classifyAndValidateTarMembers(
  members: readonly ParsedTarEntry[],
): ClassifiedTarMembers {
  const dirEntries: ValidatedTarEntry[] = [];
  const fileEntries: ValidatedTarEntry[] = [];
  const linkEntries: ValidatedTarEntry[] = [];
  const symEntries: ValidatedTarEntry[] = [];

  for (const member of members) {
    const parts = normalizeTarMemberParts(member.name);

    if (member.typeflag === "3" || member.typeflag === "4" || member.typeflag === "6") {
      throw new UnsafeArchiveError(
        `unsafe special file type '${member.typeflag}' in tar archive: '${member.name}'`,
      );
    }

    if (parts.length === 0) {
      if (member.typeflag === "5") {
        continue;
      }
      throw new UnsafeArchiveError(`invalid root tar member: '${member.name}'`);
    }

    if (member.typeflag === "5") {
      dirEntries.push({ member, parts });
    } else if (member.typeflag === "0") {
      fileEntries.push({ member, parts });
    } else if (member.typeflag === "1") {
      if (member.linkname.includes("\0") || member.linkname.includes("\\")) {
        throw new UnsafeArchiveError(
          `unsafe hardlink target in tar archive: '${member.name}' -> '${member.linkname}'`,
        );
      }
      const linkParts = normalizeTarMemberParts(member.linkname);
      if (linkParts.length === 0) {
        throw new UnsafeArchiveError(
          `unsafe empty hardlink target in tar archive: '${member.name}'`,
        );
      }
      linkEntries.push({ member, parts, linkParts });
    } else if (member.typeflag === "2") {
      const linkname = member.linkname;
      if (linkname.length === 0) {
        throw new UnsafeArchiveError(
          `unsafe empty symlink target in tar archive: '${member.name}'`,
        );
      }
      if (linkname.includes("\0") || linkname.includes("\\")) {
        throw new UnsafeArchiveError(
          `unsafe symlink target in tar archive: '${member.name}' -> '${linkname}'`,
        );
      }
      if (linkname.startsWith("/") || /^[A-Za-z]:/.test(linkname)) {
        throw new UnsafeArchiveError(
          `unsafe absolute symlink target in tar archive: '${member.name}' -> '${linkname}'`,
        );
      }
      const parentRel = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
      const combined = path.posix.normalize(
        parentRel.length > 0 ? `${parentRel}/${linkname}` : linkname,
      );
      if (combined === ".." || combined.startsWith("../") || combined.startsWith("/")) {
        throw new UnsafeArchiveError(
          `unsafe symlink escape in tar archive: '${member.name}' -> '${linkname}'`,
        );
      }
      symEntries.push({ member, parts });
    } else {
      throw new UnsafeArchiveError(
        `unsupported tar member type '${member.typeflag}' for '${member.name}'`,
      );
    }
  }

  const archiveSymlinkPaths = new Set<string>(symEntries.map((e) => e.parts.join("/")));
  const checkArchiveSymlinkAncestors = (
    parts: readonly string[],
    includeLeaf: boolean,
    label: string,
  ): void => {
    const limit = includeLeaf ? parts.length : parts.length - 1;
    for (let i = 1; i <= limit; i += 1) {
      const prefix = parts.slice(0, i).join("/");
      if (archiveSymlinkPaths.has(prefix)) {
        throw new UnsafeArchiveError(
          `tar entry traverses archive symlink component '${prefix}': '${label}'`,
        );
      }
    }
  };

  for (const entry of dirEntries) {
    checkArchiveSymlinkAncestors(entry.parts, true, entry.member.name);
  }
  for (const entry of [...fileEntries, ...linkEntries, ...symEntries]) {
    checkArchiveSymlinkAncestors(entry.parts, false, entry.member.name);
  }
  for (const entry of linkEntries) {
    checkArchiveSymlinkAncestors(entry.linkParts!, true, entry.member.linkname);
  }

  return { dirEntries, fileEntries, linkEntries, symEntries };
}
