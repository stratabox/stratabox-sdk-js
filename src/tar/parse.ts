import { promisify } from "node:util";
import { gunzip as gunzipCallback } from "node:zlib";

import { UnsafeArchiveError } from "../errors.js";
import { BLOCK_SIZE, type ParsedTarEntry } from "./types.js";

const gunzipAsync = promisify(gunzipCallback);

function isZeroBlock(buf: Uint8Array, offset: number): boolean {
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    if (buf[offset + i] !== 0) {
      return false;
    }
  }
  return true;
}

function readNulTerminatedUtf8(buf: Uint8Array, offset: number, length: number): string {
  let end = offset;
  const max = offset + length;
  while (end < max && buf[end] !== 0) {
    end += 1;
  }
  return Buffer.from(buf.buffer, buf.byteOffset + offset, end - offset).toString("utf8");
}

function parseTarNumber(buf: Uint8Array, offset: number, length: number): number {
  const first = buf[offset]!;
  if ((first & 0x80) !== 0) {
    const negative = (first & 0x40) !== 0;
    let value = negative ? -1n : 0n;
    const firstByte = negative ? first | 0x80 : first & 0x7f;
    value = (value << 8n) | BigInt(firstByte);
    for (let i = 1; i < length; i += 1) {
      value = (value << 8n) | BigInt(buf[offset + i]!);
    }
    const asNumber = Number(value);
    if (!Number.isSafeInteger(asNumber) || asNumber < 0) {
      throw new UnsafeArchiveError("invalid base-256 numeric field in tar header");
    }
    return asNumber;
  }

  const raw = readNulTerminatedUtf8(buf, offset, length).trim();
  if (raw.length === 0) {
    return 0;
  }
  if (!/^[0-7]+$/.test(raw)) {
    throw new UnsafeArchiveError(`invalid octal field in tar header: '${raw}'`);
  }
  return Number.parseInt(raw, 8);
}

function verifyHeaderChecksum(buf: Uint8Array, offset: number): void {
  const rawChecksum = readNulTerminatedUtf8(buf, offset + 148, 8).trim();
  if (!/^[0-7]+$/.test(rawChecksum)) {
    throw new UnsafeArchiveError("invalid tar header checksum field");
  }
  const expected = Number.parseInt(rawChecksum, 8);

  let unsignedSum = 0;
  let signedSum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    const b = i >= 148 && i < 156 ? 0x20 : buf[offset + i]!;
    unsignedSum += b;
    signedSum += b >= 128 ? b - 256 : b;
  }

  if (expected !== unsignedSum && expected !== signedSum) {
    throw new UnsafeArchiveError(
      `tar header checksum mismatch (header=${expected}, computed=${unsignedSum})`,
    );
  }
}

function parsePaxRecords(payload: Uint8Array, target: Record<string, string>): void {
  const buf = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  let pos = 0;
  while (pos < buf.length) {
    const spaceIdx = buf.indexOf(0x20, pos);
    if (spaceIdx === -1) {
      throw new UnsafeArchiveError("malformed PAX extended header record (missing space)");
    }
    const lenStr = buf.subarray(pos, spaceIdx).toString("ascii");
    const recLen = Number.parseInt(lenStr, 10);
    if (
      !/^\d+$/.test(lenStr) ||
      !Number.isSafeInteger(recLen) ||
      recLen <= spaceIdx - pos + 1 ||
      pos + recLen > buf.length
    ) {
      throw new UnsafeArchiveError(`malformed PAX extended header record length: '${lenStr}'`);
    }
    const end = pos + recLen;
    const recordEnd = buf[end - 1] === 0x0a ? end - 1 : end;
    const eqIdx = buf.indexOf(0x3d, spaceIdx + 1);
    if (eqIdx === -1 || eqIdx >= recordEnd) {
      throw new UnsafeArchiveError("malformed PAX extended header record (missing '=')");
    }
    const key = buf.subarray(spaceIdx + 1, eqIdx).toString("utf8");
    const value = buf.subarray(eqIdx + 1, recordEnd).toString("utf8");
    target[key] = value;
    pos = end;
  }
}

function stripTrailingNuls(str: string): string {
  let end = str.length;
  while (end > 0 && str.charCodeAt(end - 1) === 0) {
    end -= 1;
  }
  return str.slice(0, end);
}

/**
 * Parse a `.tar` or `.tar.gz` archive (auto-detecting gzip magic `0x1f 0x8b`),
 * supporting POSIX USTAR, PAX (`x`/`g`), and GNU LongName/LongLink (`L`/`K`) headers.
 */
export async function parseTarArchive(archiveBytes: Uint8Array): Promise<ParsedTarEntry[]> {
  let tarBuf: Uint8Array = archiveBytes;
  if (archiveBytes.length >= 2 && archiveBytes[0] === 0x1f && archiveBytes[1] === 0x8b) {
    try {
      const inflated = await gunzipAsync(archiveBytes);
      tarBuf = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
    } catch (err) {
      throw new UnsafeArchiveError(
        `failed to decompress gzip tar archive: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }

  const entries: ParsedTarEntry[] = [];
  const globalPax: Record<string, string> = {};
  let nextPax: Record<string, string> = {};
  let gnuLongName: string | undefined;
  let gnuLongLinkname: string | undefined;

  let offset = 0;
  while (offset < tarBuf.length) {
    if (tarBuf.length - offset < BLOCK_SIZE) {
      throw new UnsafeArchiveError("truncated tar header block");
    }
    if (isZeroBlock(tarBuf, offset)) {
      break;
    }

    verifyHeaderChecksum(tarBuf, offset);

    const rawName = readNulTerminatedUtf8(tarBuf, offset, 100);
    const mode = parseTarNumber(tarBuf, offset + 100, 8);
    const uid = parseTarNumber(tarBuf, offset + 108, 8);
    const gid = parseTarNumber(tarBuf, offset + 116, 8);
    let size = parseTarNumber(tarBuf, offset + 124, 12);
    const mtimeSec = parseTarNumber(tarBuf, offset + 136, 12);
    const typeByte = tarBuf[offset + 156]!;
    const typeflag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
    const rawLinkname = readNulTerminatedUtf8(tarBuf, offset + 157, 100);
    const magic = Buffer.from(tarBuf.buffer, tarBuf.byteOffset + offset + 257, 6).toString(
      "ascii",
    );
    const rawPrefix =
      magic.startsWith("ustar") ? readNulTerminatedUtf8(tarBuf, offset + 345, 155) : "";

    const isMetadataHeader =
      typeflag === "x" || typeflag === "g" || typeflag === "L" || typeflag === "K";

    if (!isMetadataHeader) {
      const paxSizeStr = nextPax["size"] ?? globalPax["size"];
      if (paxSizeStr !== undefined) {
        const parsedPaxSize = Number(paxSizeStr);
        if (!Number.isSafeInteger(parsedPaxSize) || parsedPaxSize < 0) {
          throw new UnsafeArchiveError(`invalid PAX size value: '${paxSizeStr}'`);
        }
        size = parsedPaxSize;
      }
    }

    const dataStart = offset + BLOCK_SIZE;
    const dataEnd = dataStart + size;
    if (dataEnd > tarBuf.length) {
      throw new UnsafeArchiveError("truncated tar entry payload");
    }
    const payload = tarBuf.subarray(dataStart, dataEnd);
    const paddedSize = Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;
    offset = dataStart + paddedSize;

    if (typeflag === "g") {
      parsePaxRecords(payload, globalPax);
      continue;
    }
    if (typeflag === "x") {
      parsePaxRecords(payload, nextPax);
      continue;
    }
    if (typeflag === "L") {
      gnuLongName = stripTrailingNuls(
        Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString("utf8"),
      );
      continue;
    }
    if (typeflag === "K") {
      gnuLongLinkname = stripTrailingNuls(
        Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString("utf8"),
      );
      continue;
    }

    const ustarName = rawPrefix.length > 0 ? `${rawPrefix}/${rawName}` : rawName;
    const name = nextPax["path"] ?? gnuLongName ?? globalPax["path"] ?? ustarName;
    const linkname =
      nextPax["linkpath"] ?? gnuLongLinkname ?? globalPax["linkpath"] ?? rawLinkname;

    const data = typeflag === "0" ? new Uint8Array(payload) : new Uint8Array(0);

    entries.push({
      name,
      typeflag,
      mode,
      uid,
      gid,
      size,
      mtimeSec,
      linkname,
      data,
    });

    nextPax = {};
    gnuLongName = undefined;
    gnuLongLinkname = undefined;
  }

  return entries;
}
