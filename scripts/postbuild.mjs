import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const CJS_DIR = path.resolve("dist/cjs");

async function transformCjsDir(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await transformCjsDir(fullPath);
      continue;
    }

    if (entry.name.endsWith(".js")) {
      const content = await readFile(fullPath, "utf8");
      const rewritten = content
        .replace(/(require\(["']\.\/[^"']+)\.js(["']\))/g, "$1.cjs$2")
        .replace(/(require\(["']\.\.\/[^"']+)\.js(["']\))/g, "$1.cjs$2")
        .replace(/(\/\/# sourceMappingURL=[^\s]+)\.js\.map/g, "$1.cjs.map");
      const target = fullPath.slice(0, -3) + ".cjs";
      await writeFile(target, rewritten, "utf8");
      await rm(fullPath);
    } else if (entry.name.endsWith(".js.map")) {
      const content = await readFile(fullPath, "utf8");
      const parsed = JSON.parse(content);
      if (typeof parsed.file === "string" && parsed.file.endsWith(".js")) {
        parsed.file = parsed.file.slice(0, -3) + ".cjs";
      }
      const target = fullPath.slice(0, -7) + ".cjs.map";
      await writeFile(target, JSON.stringify(parsed), "utf8");
      await rm(fullPath);
    } else if (entry.name.endsWith(".d.ts")) {
      const content = await readFile(fullPath, "utf8");
      const rewritten = content
        .replace(/(from\s+["']\.\/[^"']+)\.js(["'])/g, "$1.cjs$2")
        .replace(/(from\s+["']\.\.\/[^"']+)\.js(["'])/g, "$1.cjs$2")
        .replace(/(import\(["']\.\/[^"']+)\.js(["']\))/g, "$1.cjs$2")
        .replace(/(import\(["']\.\.\/[^"']+)\.js(["']\))/g, "$1.cjs$2")
        .replace(/(\/\/# sourceMappingURL=[^\s]+)\.d\.ts\.map/g, "$1.d.cts.map");
      const target = fullPath.slice(0, -5) + ".d.cts";
      await writeFile(target, rewritten, "utf8");
      await rm(fullPath);
    } else if (entry.name.endsWith(".d.ts.map")) {
      const content = await readFile(fullPath, "utf8");
      const parsed = JSON.parse(content);
      if (typeof parsed.file === "string" && parsed.file.endsWith(".d.ts")) {
        parsed.file = parsed.file.slice(0, -5) + ".d.cts";
      }
      const target = fullPath.slice(0, -9) + ".d.cts.map";
      await writeFile(target, JSON.stringify(parsed), "utf8");
      await rm(fullPath);
    }
  }
}

await transformCjsDir(CJS_DIR);
