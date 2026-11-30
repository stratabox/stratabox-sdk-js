import { lstat, readdir, readFile, readlink, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";

import { InvalidArgumentError } from "../errors.js";
import { BLOCK_SIZE, ZERO_BLOCK, type TarEntry, type TarSource } from "./types.js";

const gzipAsync = promisify(gzipCallback);

function writeAscii(buf: Uint8Array, offset: number, maxLen: number, str: string): void {
  const bytes = Buffer.from(str, "utf8");
  const len = Math.min(bytes.length, maxLen);
  buf.set(bytes.subarray(0, len), offset);
}

function writeOctal(buf: Uint8Array, offset: number, width: number, value: number): void {
  const safe = Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  const maxDigits = width - 1;
  const oct = safe.toString(8);
  if (oct.length <= maxDigits) {
    const padded = oct.padStart(maxDigits, "0");
    writeAscii(buf, offset, maxDigits, padded);
    buf[offset + maxDigits] = 0;
  } else {
    // GNU/POSIX base-256 binary encoding fallback for values exceeding octal field width.
    buf[offset] = 0x80;
    let remaining = BigInt(safe);
    for (let i = width - 1; i >= 1; i -= 1) {
      buf[offset + i] = Number(remaining & 0xffn);
      remaining >>= 8n;
    }
  }
}

function isAsciiOnly(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) > 0x7f) {
      return false;
    }
  }
  return true;
}

function splitUstarPath(posixPath: string): { name: string; prefix: string } | null {
  const bytes = Buffer.from(posixPath, "utf8");
  if (bytes.length <= 100) {
    return { name: posixPath, prefix: "" };
  }
  if (bytes.length > 256) {
    return null;
  }
  let idx = posixPath.indexOf("/");
  let best: { name: string; prefix: string } | null = null;
  while (idx !== -1) {
    const prefix = posixPath.slice(0, idx);
    const name = posixPath.slice(idx + 1);
    const prefixLen = Buffer.byteLength(prefix, "utf8");
    const nameLen = Buffer.byteLength(name, "utf8");
    if (prefixLen > 155) {
      break;
    }
    if (nameLen > 0 && nameLen <= 100) {
      best = { name, prefix };
    }
    idx = posixPath.indexOf("/", idx + 1);
  }
  return best;
}

function formatPaxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  const bodyLen = Buffer.byteLength(body, "utf8");
  let totalLen = bodyLen + 1;
  while (String(totalLen).length + bodyLen !== totalLen) {
    totalLen = String(totalLen).length + bodyLen;
  }
  return Buffer.from(`${totalLen}${body}`, "utf8");
}

function buildHeaderBlock(params: {
  name: string;
  prefix: string;
  mode: number;
  uid: number;
  gid: number;
  size: number;
  mtimeSec: number;
  typeflag: string;
  linkname: string;
}): Uint8Array {
  const header = new Uint8Array(BLOCK_SIZE);

  writeAscii(header, 0, 100, params.name);
  writeOctal(header, 100, 8, params.mode & 0o7777);
  writeOctal(header, 108, 8, params.uid);
  writeOctal(header, 116, 8, params.gid);
  writeOctal(header, 124, 12, params.size);
  writeOctal(header, 136, 12, params.mtimeSec);

  header.fill(0x20, 148, 156);

  header[156] = params.typeflag.charCodeAt(0);
  writeAscii(header, 157, 100, params.linkname);

  writeAscii(header, 257, 6, "ustar");
  header[262] = 0;
  writeAscii(header, 263, 2, "00");

  writeAscii(header, 265, 32, "root");
  writeAscii(header, 297, 32, "root");
  writeOctal(header, 329, 8, 0);
  writeOctal(header, 337, 8, 0);
  if (params.prefix.length > 0) {
    writeAscii(header, 345, 155, params.prefix);
  }

  let checksum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    checksum += header[i]!;
  }
  const chkStr = checksum.toString(8).padStart(6, "0");
  writeAscii(header, 148, 6, chkStr);
  header[154] = 0;
  header[155] = 0x20;

  return header;
}

function padToBlock(chunks: Uint8Array[], data: Uint8Array): void {
  if (data.length === 0) {
    return;
  }
  chunks.push(data);
  const rem = data.length % BLOCK_SIZE;
  if (rem !== 0) {
    chunks.push(ZERO_BLOCK.subarray(0, BLOCK_SIZE - rem));
  }
}

function normalizeArchivePath(rawPath: string, isDir: boolean): string {
  let cleaned = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
  cleaned = cleaned.replace(/\/+/g, "/");
  if (cleaned === "" || cleaned === ".") {
    throw new InvalidArgumentError(`invalid tar entry path '${rawPath}'`);
  }
  const segments = cleaned.split("/").filter((s) => s.length > 0);
  if (segments.some((s) => s === "..")) {
    throw new InvalidArgumentError(`tar entry path must not contain '..': '${rawPath}'`);
  }
  const normalized = segments.join("/");
  return isDir ? `${normalized}/` : normalized;
}

/** Pack `TarEntry` records into an uncompressed POSIX USTAR (+ PAX) tar archive. */
export function packEntriesToTar(entries: readonly TarEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];

  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx]!;
    const isDir = entry.type === "directory";
    const isSymlink = entry.type === "symlink";
    const isHardlink = entry.type === "hardlink";
    const arcPath = normalizeArchivePath(entry.path, isDir);
    const dataBytes =
      entry.type === "file"
        ? typeof entry.data === "string"
          ? Buffer.from(entry.data, "utf8")
          : entry.data ?? new Uint8Array(0)
        : new Uint8Array(0);
    const linkname = isSymlink || isHardlink ? (entry.linkname ?? "") : "";
    const mode =
      entry.mode !== undefined
        ? entry.mode
        : isDir
          ? 0o755
          : isSymlink
            ? 0o777
            : 0o644;
    const mtimeSec = entry.mtimeSec ?? 0;
    const uid = entry.uid ?? 0;
    const gid = entry.gid ?? 0;

    const ustarSplit = isAsciiOnly(arcPath) ? splitUstarPath(arcPath) : null;
    const linkFitsUstar =
      Buffer.byteLength(linkname, "utf8") <= 100 && isAsciiOnly(linkname);
    const sizeFitsUstar = dataBytes.length <= 0o77777777777;

    const paxRecords: Buffer[] = [];
    if (ustarSplit === null) {
      paxRecords.push(formatPaxRecord("path", arcPath));
    }
    if (!linkFitsUstar) {
      paxRecords.push(formatPaxRecord("linkpath", linkname));
    }
    if (!sizeFitsUstar) {
      paxRecords.push(formatPaxRecord("size", String(dataBytes.length)));
    }

    if (paxRecords.length > 0) {
      const paxPayload = Buffer.concat(paxRecords);
      const paxName = `PaxHeaders.0/entry-${idx}`;
      const paxHeader = buildHeaderBlock({
        name: paxName,
        prefix: "",
        mode: 0o644,
        uid: 0,
        gid: 0,
        size: paxPayload.length,
        mtimeSec,
        typeflag: "x",
        linkname: "",
      });
      chunks.push(paxHeader);
      padToBlock(chunks, paxPayload);
    }

    const fallbackName =
      ustarSplit?.name ??
      Buffer.from(arcPath, "utf8").subarray(0, 100).toString("latin1");
    const fallbackPrefix = ustarSplit?.prefix ?? "";
    const fallbackLink = linkFitsUstar
      ? linkname
      : Buffer.from(linkname, "utf8").subarray(0, 100).toString("latin1");

    const typeflag = isDir ? "5" : isSymlink ? "2" : isHardlink ? "1" : "0";
    const header = buildHeaderBlock({
      name: fallbackName,
      prefix: fallbackPrefix,
      mode,
      uid,
      gid,
      size: dataBytes.length,
      mtimeSec,
      typeflag,
      linkname: fallbackLink,
    });
    chunks.push(header);
    padToBlock(chunks, dataBytes);
  }

  chunks.push(ZERO_BLOCK, ZERO_BLOCK);

  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.length;
  }
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Pack `TarEntry` records into a gzip-compressed `.tar.gz` archive. */
export async function packEntriesToTarGz(entries: readonly TarEntry[]): Promise<Uint8Array> {
  const tarBytes = packEntriesToTar(entries);
  const gz = await gzipAsync(tarBytes);
  return new Uint8Array(gz.buffer, gz.byteOffset, gz.byteLength);
}

/**
 * Deterministically pack a local directory into a gzip-compressed `.tar.gz` archive,
 * preserving permissions, symlinks, and empty subdirectories.
 */
export async function packDirectoryToTarGz(dirPath: string): Promise<Uint8Array> {
  const rootPath = path.resolve(dirPath);
  const entries: TarEntry[] = [];

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    const dirEntries = await readdir(currentDir, { withFileTypes: true });
    dirEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const dirent of dirEntries) {
      const fullPath = path.join(currentDir, dirent.name);
      const relPosix = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      const st = await lstat(fullPath);
      const mtimeSec = Math.floor(st.mtimeMs / 1000);

      if (st.isSymbolicLink()) {
        const target = await readlink(fullPath);
        entries.push({
          path: relPosix,
          type: "symlink",
          linkname: target,
          mode: st.mode & 0o7777,
          mtimeSec,
        });
      } else if (st.isDirectory()) {
        entries.push({
          path: relPosix,
          type: "directory",
          mode: st.mode & 0o7777,
          mtimeSec,
        });
        await walk(fullPath, relPosix);
      } else if (st.isFile()) {
        const fileBytes = await readFile(fullPath);
        entries.push({
          path: relPosix,
          type: "file",
          data: new Uint8Array(fileBytes.buffer, fileBytes.byteOffset, fileBytes.byteLength),
          mode: st.mode & 0o7777,
          mtimeSec,
        });
      }
    }
  }

  await walk(rootPath, "");
  return packEntriesToTarGz(entries);
}

/** Normalize a directory path, archive file path, `file://` URL, `Uint8Array`, or `ArrayBuffer` into archive bytes. */
export async function packTarSource(source: TarSource): Promise<Uint8Array> {
  if (source instanceof Uint8Array) {
    return source;
  }
  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source);
  }
  const fsPath = source instanceof URL ? fileURLToPath(source) : source;
  if (typeof fsPath !== "string" || fsPath.trim().length === 0) {
    throw new InvalidArgumentError("archive source path must not be empty");
  }
  const st = await stat(fsPath);
  if (st.isDirectory()) {
    return packDirectoryToTarGz(fsPath);
  }
  if (st.isFile()) {
    const buf = await readFile(fsPath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  throw new InvalidArgumentError(`unsupported archive source path: ${fsPath}`);
}
