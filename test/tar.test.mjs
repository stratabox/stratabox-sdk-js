import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";

import {
  InvalidArgumentError,
  SandboxState,
  StrataBoxClient,
  UnsafeArchiveError,
  packDirectoryToTarGz,
  packEntriesToTar,
  packEntriesToTarGz,
  packTarSource,
  parseTarArchive,
  safeExtractTarBytes,
} from "../dist/esm/index.js";
import {
  buildPaxRecord,
  buildRawTar,
  makeSandboxWire,
  sendJson,
  withRawMockServer,
} from "./helpers/mock_server.mjs";

const gzipAsync = promisify(gzipCb);

describe("Pure-TS POSIX USTAR + PAX tar.gz packer", () => {
  test("packs directories with modes, symlinks, empty dirs, and long paths readable by GNU tar", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "stratabox-tar-test-"));
    const srcDir = path.join(tmpRoot, "src");
    const extractDir = path.join(tmpRoot, "out");
    const archiveFile = path.join(tmpRoot, "packed.tar.gz");

    try {
      await mkdir(path.join(srcDir, "workspace", "empty_dir"), { recursive: true });
      await mkdir(path.join(srcDir, "workspace", "bin"), { recursive: true });
      await writeFile(
        path.join(srcDir, "workspace", "hello.txt"),
        "hello stratabox utf8 🚀\n",
        "utf8",
      );
      const scriptPath = path.join(srcDir, "workspace", "bin", "run.sh");
      await writeFile(scriptPath, "#!/bin/sh\necho OK\n", "utf8");
      await chmod(scriptPath, 0o755);
      await symlink("hello.txt", path.join(srcDir, "workspace", "hello-link.txt"));

      const deepRel = "a".repeat(60) + "/" + "b".repeat(60) + "/ustar_prefix.txt";
      await mkdir(path.dirname(path.join(srcDir, deepRel)), { recursive: true });
      await writeFile(path.join(srcDir, deepRel), "prefix-ok\n", "utf8");

      const paxRel =
        "longdir_".repeat(15) + "/" + "nested_".repeat(15) + "/verylongfilename_1234567890.txt";
      await mkdir(path.dirname(path.join(srcDir, paxRel)), { recursive: true });
      await writeFile(path.join(srcDir, paxRel), "pax-ok\n", "utf8");

      const gzBytes = await packDirectoryToTarGz(srcDir);
      assert.equal(gzBytes[0], 0x1f);
      assert.equal(gzBytes[1], 0x8b);
      await writeFile(archiveFile, gzBytes);

      const listOut = execFileSync("tar", ["-tzf", archiveFile], { encoding: "utf8" });
      assert.match(listOut, /workspace\/hello\.txt/);
      assert.match(listOut, /workspace\/bin\/run\.sh/);
      assert.match(listOut, /workspace\/empty_dir\//);
      assert.match(listOut, /ustar_prefix\.txt/);
      assert.match(listOut, /verylongfilename_1234567890\.txt/);

      await mkdir(extractDir, { recursive: true });
      execFileSync("tar", ["-xzf", archiveFile, "-C", extractDir]);

      assert.equal(
        await readFile(path.join(extractDir, "workspace", "hello.txt"), "utf8"),
        "hello stratabox utf8 🚀\n",
      );
      assert.equal(
        await readlink(path.join(extractDir, "workspace", "hello-link.txt")),
        "hello.txt",
      );
      const outScript = execFileSync(
        "/bin/sh",
        [path.join(extractDir, "workspace", "bin", "run.sh")],
        { encoding: "utf8" },
      );
      assert.equal(outScript.trim(), "OK");
      assert.equal(await readFile(path.join(extractDir, deepRel), "utf8"), "prefix-ok\n");
      assert.equal(await readFile(path.join(extractDir, paxRel), "utf8"), "pax-ok\n");

      const fromFile = await packTarSource(archiveFile);
      assert.deepEqual(fromFile, gzBytes);
      const fromUrl = await packTarSource(pathToFileURL(archiveFile));
      assert.deepEqual(fromUrl, gzBytes);
      const fromBuf = await packTarSource(
        gzBytes.buffer.slice(gzBytes.byteOffset, gzBytes.byteOffset + gzBytes.byteLength),
      );
      assert.deepEqual(fromBuf, gzBytes);

      const entriesGz = await packEntriesToTarGz([
        { path: "foo/bar.txt", type: "file", data: "hi" },
      ]);
      assert.equal(entriesGz[0], 0x1f);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("Safe Tar Extractor (Zip-Slip, Symlinks, Hardlinks, Devices, PAX) & downloadTar/downloadDir", () => {
  test("extracts safe .tar.gz and raw .tar with PAX long paths, hardlinks, valid symlinks, and masks setuid bits", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "stratabox-extract-ok-"));
    try {
      const longRel =
        "dir_".repeat(20) + "/" + "sub_".repeat(20) + "/very_long_pax_filename_0123456789.txt";
      const entries = [
        { path: "sub", type: "directory", mode: 0o755 },
        { path: "sub/hello.txt", type: "file", data: "hello safe tar\n", mode: 0o4755 },
        { path: "sub/hard.txt", type: "hardlink", linkname: "sub/hello.txt" },
        { path: "sub/rel-link.txt", type: "symlink", linkname: "hello.txt" },
        { path: "sub/up-link.txt", type: "symlink", linkname: "../top.txt" },
        { path: "top.txt", type: "file", data: "top-content", mode: 0o644 },
        { path: longRel, type: "file", data: "pax-content", mode: 0o644 },
      ];

      const rawTar = packEntriesToTar(entries);
      const gzTar = await packEntriesToTarGz(entries);

      const outRaw = path.join(tmpRoot, "out-raw");
      const outGz = path.join(tmpRoot, "out-gz");
      await safeExtractTarBytes(rawTar, outRaw);
      await safeExtractTarBytes(gzTar, outGz);

      for (const outDir of [outRaw, outGz]) {
        assert.equal(
          await readFile(path.join(outDir, "sub", "hello.txt"), "utf8"),
          "hello safe tar\n",
        );
        assert.equal(
          await readFile(path.join(outDir, "sub", "hard.txt"), "utf8"),
          "hello safe tar\n",
        );
        const stHello = await stat(path.join(outDir, "sub", "hello.txt"));
        const stHard = await stat(path.join(outDir, "sub", "hard.txt"));
        assert.equal(stHello.ino, stHard.ino, "hardlink must share inode");
        assert.equal(stHello.mode & 0o7000, 0);
        assert.equal(stHello.mode & 0o777, 0o755);
        assert.equal(await readlink(path.join(outDir, "sub", "rel-link.txt")), "hello.txt");
        assert.equal(await readFile(path.join(outDir, "sub", "up-link.txt"), "utf8"), "top-content");
        assert.equal(await readFile(path.join(outDir, longRel), "utf8"), "pax-content");
      }

      const parsed = await parseTarArchive(gzTar);
      assert.equal(parsed.length, entries.length);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  test("blocks every Zip-Slip, absolute path, backslash, NUL, PAX traversal, FIFO, device, symlink/hardlink escape, and pre-existing symlink attack", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "stratabox-extract-sec-"));
    const outsideDir = path.join(tmpRoot, "outside");
    await mkdir(outsideDir, { recursive: true });
    const outsideSecret = path.join(outsideDir, "secret.txt");
    await writeFile(outsideSecret, "DO_NOT_TOUCH", "utf8");

    try {
      const paxTraversalPayload = buildPaxRecord("path", "../pax_escape.txt");
      const attackArchives = [
        ["parent traversal", buildRawTar([{ name: "../escape.txt", typeflag: "0", data: "pwn" }])],
        [
          "nested traversal",
          buildRawTar([{ name: "a/../../escape.txt", typeflag: "0", data: "pwn" }]),
        ],
        ["absolute path", buildRawTar([{ name: "/tmp/abs_pwn.txt", typeflag: "0", data: "pwn" }])],
        [
          "backslash traversal",
          buildRawTar([{ name: "a\\..\\escape.txt", typeflag: "0", data: "pwn" }]),
        ],
        [
          "PAX header traversal",
          buildRawTar([
            { name: "PaxHeaders.0/e", typeflag: "x", data: paxTraversalPayload },
            { name: "benign.txt", typeflag: "0", data: "pwn" },
          ]),
        ],
        ["FIFO special file", buildRawTar([{ name: "myfifo", typeflag: "6" }])],
        ["char device", buildRawTar([{ name: "mychr", typeflag: "3" }])],
        ["block device", buildRawTar([{ name: "myblk", typeflag: "4" }])],
        ["unsupported typeflag", buildRawTar([{ name: "weird", typeflag: "7", data: "x" }])],
        [
          "absolute symlink",
          buildRawTar([{ name: "abs_sym", typeflag: "2", linkname: "/etc/passwd" }]),
        ],
        [
          "escaping relative symlink",
          buildRawTar([
            { name: "sub/esc_sym", typeflag: "2", linkname: "../../outside/secret.txt" },
          ]),
        ],
        [
          "hardlink escape",
          buildRawTar([{ name: "hl", typeflag: "1", linkname: "../outside/secret.txt" }]),
        ],
        [
          "archive-internal symlink ancestor",
          buildRawTar([
            { name: "s", typeflag: "2", linkname: "real" },
            { name: "s/pwn.txt", typeflag: "0", data: "pwn" },
          ]),
        ],
        [
          "chained symlink escape",
          buildRawTar([
            { name: "sub/", typeflag: "5" },
            { name: "sub/l1", typeflag: "2", linkname: ".." },
            { name: "sub/l2", typeflag: "2", linkname: "l1/.." },
          ]),
        ],
        [
          "cyclic symlink loop",
          buildRawTar([
            { name: "a", typeflag: "2", linkname: "b" },
            { name: "b", typeflag: "2", linkname: "a" },
          ]),
        ],
      ];

      for (const [label, tarBytes] of attackArchives) {
        const dest = path.join(tmpRoot, `dest-${label.replace(/[^a-z0-9]/gi, "_")}`);
        await assert.rejects(
          () => safeExtractTarBytes(tarBytes, dest),
          (err) => {
            assert.ok(
              err instanceof UnsafeArchiveError,
              `${label}: expected UnsafeArchiveError, got ${err}`,
            );
            assert.ok(err instanceof InvalidArgumentError);
            return true;
          },
          `expected ${label} to be rejected`,
        );

        if (label === "chained symlink escape") {
          await assert.rejects(() => lstat(path.join(dest, "sub", "l1")));
          await assert.rejects(() => lstat(path.join(dest, "sub", "l2")));
        }
        if (label === "cyclic symlink loop") {
          await assert.rejects(() => lstat(path.join(dest, "a")));
          await assert.rejects(() => lstat(path.join(dest, "b")));
        }
      }

      const preDest = path.join(tmpRoot, "pre-symlink-dest");
      await mkdir(preDest, { recursive: true });
      await symlink(outsideDir, path.join(preDest, "linkdir"));
      const preArchive = await gzipAsync(
        buildRawTar([{ name: "linkdir/pwn.txt", typeflag: "0", data: "pwn" }]),
      );
      await assert.rejects(() => safeExtractTarBytes(preArchive, preDest), UnsafeArchiveError);
      await assert.rejects(() => stat(path.join(outsideDir, "pwn.txt")));
      assert.equal(await readFile(outsideSecret, "utf8"), "DO_NOT_TOUCH");
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  test("downloadTar and downloadDir hit POST /v1/sandboxes/{id}/files/download_tar and update PAUSED -> RUNNING", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "stratabox-dl-tar-"));
    const sampleTarGz = await packEntriesToTarGz([
      { path: "agent.log", type: "file", data: "LOG_LINE_1\n" },
    ]);

    try {
      await withRawMockServer(
        async ({ res, url, method, body }) => {
          if (method === "POST" && url.pathname === "/v1/sandboxes") {
            return sendJson(
              res,
              200,
              makeSandboxWire({ sandbox_id: "stratabox-edge-01-ctr-dl1", state: "PAUSED" }),
            );
          }
          if (
            method === "POST" &&
            url.pathname === "/v1/sandboxes/stratabox-edge-01-ctr-dl1/files/download_tar"
          ) {
            assert.equal(body.source_dir, "/logs");
            return sendJson(res, 200, {
              tar_b64: Buffer.from(sampleTarGz).toString("base64"),
              file_count: 1,
              total_bytes: 11,
            });
          }
          return sendJson(res, 404, { code: "NOT_FOUND", message: url.pathname });
        },
        async (endpoint) => {
          const client = new StrataBoxClient({ endpoint });
          const sbx = await client.runContainer();
          assert.equal(sbx.state, SandboxState.PAUSED);

          const out1 = path.join(tmpDir, "out1");
          const rawBytes = await sbx.downloadTar("/logs", out1);
          assert.equal(sbx.state, SandboxState.RUNNING);
          assert.deepEqual(rawBytes, sampleTarGz);
          assert.equal(await readFile(path.join(out1, "agent.log"), "utf8"), "LOG_LINE_1\n");

          const out2 = path.join(tmpDir, "out2");
          const meta = await sbx.downloadDir("/logs", out2);
          assert.equal(meta.fileCount, 1);
          assert.equal(meta.totalBytes, 11);
          assert.equal(await readFile(path.join(out2, "agent.log"), "utf8"), "LOG_LINE_1\n");
        },
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
