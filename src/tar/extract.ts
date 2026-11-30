import {
  chmod,
  link,
  lstat,
  mkdir,
  realpath,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { UnsafeArchiveError } from "../errors.js";
import { parseTarArchive } from "./parse.js";
import type { ParsedTarEntry } from "./types.js";
import {
  classifyAndValidateTarMembers,
  isEnoent,
  isWithinRoot,
  verifySymlinkWithinRoot,
} from "./validate.js";

/**
 * Safely extract `.tar` or `.tar.gz` bytes into `destDir` using two-pass validation:
 * rejects path traversal, device/FIFO entries, symlink/hardlink escapes, and strips setuid/setgid/sticky bits.
 */
export async function safeExtractTarBytes(
  archiveBytes: Uint8Array,
  destDir: string | URL,
): Promise<void> {
  const destPath = destDir instanceof URL ? fileURLToPath(destDir) : destDir;
  await mkdir(destPath, { recursive: true });
  const destRoot = await realpath(destPath);

  const members = await parseTarArchive(archiveBytes);
  const { dirEntries, fileEntries, linkEntries, symEntries } =
    classifyAndValidateTarMembers(members);

  const rejectExistingSymlinkAncestors = async (
    entryParts: readonly string[],
    includeLeaf: boolean,
    leafMustBeDir: boolean,
    label: string,
  ): Promise<void> => {
    const checkParts = includeLeaf ? entryParts : entryParts.slice(0, -1);
    const lastIdx = entryParts.length - 1;
    let cur = destRoot;
    for (let idx = 0; idx < checkParts.length; idx += 1) {
      const part = checkParts[idx]!;
      cur = path.join(cur, part);
      let st: Awaited<ReturnType<typeof lstat>> | undefined;
      try {
        st = await lstat(cur);
      } catch (err) {
        if (isEnoent(err)) {
          break;
        }
        throw new UnsafeArchiveError(
          `tar entry ancestor check failed for '${label}'`,
          { cause: err },
        );
      }
      if (st.isSymbolicLink()) {
        throw new UnsafeArchiveError(
          `tar entry traverses pre-existing symlink component '${part}': '${label}'`,
        );
      }
      const isLeaf = idx === lastIdx;
      if (!st.isDirectory() && (!isLeaf || leafMustBeDir)) {
        throw new UnsafeArchiveError(
          `tar entry parent component '${part}' is not a directory: '${label}'`,
        );
      }
    }
  };

  for (const entry of dirEntries) {
    await rejectExistingSymlinkAncestors(entry.parts, true, true, entry.member.name);
  }
  for (const entry of [...fileEntries, ...linkEntries, ...symEntries]) {
    await rejectExistingSymlinkAncestors(entry.parts, false, true, entry.member.name);
  }

  const ensureSafeDir = async (dirParts: readonly string[], label: string): Promise<string> => {
    let cur = destRoot;
    for (const part of dirParts) {
      cur = path.join(cur, part);
      let st: Awaited<ReturnType<typeof lstat>> | undefined;
      try {
        st = await lstat(cur);
      } catch (err) {
        if (isEnoent(err)) {
          await mkdir(cur);
          continue;
        }
        throw new UnsafeArchiveError(
          `tar entry directory check failed for '${label}'`,
          { cause: err },
        );
      }
      if (st.isSymbolicLink()) {
        throw new UnsafeArchiveError(
          `tar entry traverses symlink component '${part}': '${label}'`,
        );
      }
      if (!st.isDirectory()) {
        throw new UnsafeArchiveError(
          `tar entry parent component '${part}' is not a directory: '${label}'`,
        );
      }
      let resolvedCur: string;
      try {
        resolvedCur = await realpath(cur);
      } catch (err) {
        throw new UnsafeArchiveError(
          `tar entry parent component cannot be resolved safely: '${label}'`,
          { cause: err },
        );
      }
      if (!isWithinRoot(destRoot, resolvedCur)) {
        throw new UnsafeArchiveError(`tar entry escapes destination directory: '${label}'`);
      }
    }
    return cur;
  };

  const prepareTarget = async (entryParts: readonly string[], label: string): Promise<string> => {
    const parent = await ensureSafeDir(entryParts.slice(0, -1), label);
    const target = path.join(parent, entryParts[entryParts.length - 1]!);
    try {
      const st = await lstat(target);
      if (st.isDirectory()) {
        throw new UnsafeArchiveError(
          `tar entry cannot overwrite existing directory '${target}': '${label}'`,
        );
      }
      if (st.isSymbolicLink()) {
        await unlink(target);
      }
    } catch (err) {
      if (err instanceof UnsafeArchiveError) {
        throw err;
      }
      if (!isEnoent(err)) {
        throw err;
      }
    }
    return target;
  };

  for (const entry of dirEntries) {
    await ensureSafeDir(entry.parts, entry.member.name);
  }

  for (const entry of fileEntries) {
    const target = await prepareTarget(entry.parts, entry.member.name);
    await writeFile(target, entry.member.data);
    const safeMode = entry.member.mode & 0o777;
    if (safeMode !== 0) {
      try {
        await chmod(target, safeMode);
      } catch {
        // Ignore chmod errors on filesystems without POSIX mode support.
      }
    }
  }

  for (const entry of linkEntries) {
    const target = await prepareTarget(entry.parts, entry.member.name);
    const linkParts = entry.linkParts!;
    await rejectExistingSymlinkAncestors(linkParts, true, false, entry.member.linkname);

    const srcTarget = path.join(destRoot, ...linkParts);
    let srcStat: Awaited<ReturnType<typeof lstat>>;
    try {
      srcStat = await lstat(srcTarget);
    } catch (err) {
      throw new UnsafeArchiveError(
        `unsafe or missing hardlink target in tar archive: '${entry.member.name}' -> '${entry.member.linkname}'`,
        { cause: err },
      );
    }
    if (srcStat.isSymbolicLink() || srcStat.isDirectory()) {
      throw new UnsafeArchiveError(
        `unsafe hardlink target type in tar archive: '${entry.member.name}' -> '${entry.member.linkname}'`,
      );
    }
    let resolvedSrc: string;
    try {
      resolvedSrc = await realpath(srcTarget);
    } catch (err) {
      throw new UnsafeArchiveError(
        `unsafe hardlink target in tar archive: '${entry.member.name}' -> '${entry.member.linkname}'`,
        { cause: err },
      );
    }
    if (!isWithinRoot(destRoot, resolvedSrc)) {
      throw new UnsafeArchiveError(
        `unsafe hardlink escape in tar archive: '${entry.member.name}' -> '${entry.member.linkname}'`,
      );
    }
    try {
      await unlink(target);
    } catch (err) {
      if (!isEnoent(err)) {
        throw err;
      }
    }
    await link(srcTarget, target);
  }

  const createdSymlinks: Array<{ member: ParsedTarEntry; target: string }> = [];
  try {
    for (const entry of symEntries) {
      const target = await prepareTarget(entry.parts, entry.member.name);
      try {
        await unlink(target);
      } catch (err) {
        if (!isEnoent(err)) {
          throw err;
        }
      }
      await symlink(entry.member.linkname, target);
      createdSymlinks.push({ member: entry.member, target });
    }

    for (const { member, target } of createdSymlinks) {
      await verifySymlinkWithinRoot(target, destRoot, member.name, member.linkname);
    }
  } catch (err) {
    for (const item of createdSymlinks) {
      try {
        const st = await lstat(item.target);
        if (st.isSymbolicLink()) {
          await unlink(item.target);
        }
      } catch {
        // Best-effort rollback cleanup.
      }
    }
    throw err;
  }
}
