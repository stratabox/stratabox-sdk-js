export const BLOCK_SIZE = 512;
export const ZERO_BLOCK = new Uint8Array(BLOCK_SIZE);
export const MAX_SYMLINK_HOPS = 40;

export type TarEntryType = "file" | "directory" | "symlink" | "hardlink";

export interface TarEntry {
  /** POSIX relative path inside the archive (e.g. `workspace/main.py`). */
  path: string;
  type: TarEntryType;
  /** File content bytes (required for `type === "file"`). */
  data?: Uint8Array | string;
  /** Link target (required for `type === "symlink"` or `type === "hardlink"`). */
  linkname?: string;
  /** POSIX permission mode bits (defaults to `0o644` for files, `0o755` for dirs, `0o777` for symlinks). */
  mode?: number;
  /** Modification timestamp in Unix seconds (defaults to `0` for deterministic builds). */
  mtimeSec?: number;
  uid?: number;
  gid?: number;
}

export interface ParsedTarEntry {
  readonly name: string;
  readonly typeflag: string;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly size: number;
  readonly mtimeSec: number;
  readonly linkname: string;
  readonly data: Uint8Array;
}

/** Accepted input source for `uploadLayer` and `uploadTar`. */
export type TarSource = string | URL | Uint8Array | ArrayBuffer;
