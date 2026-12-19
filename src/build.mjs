import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Resolve the code actually being launched. Two private builds may reuse a
// version number, and a running server must retain its identity after upgrade.
export function identify(root = fileURLToPath(new URL("..", import.meta.url))) {
  const { name, version } = JSON.parse(readFileSync(path.join(root, "package.json")));
  const files = ["cordis.patch.yml", "scripts/start-workbench.mjs"];
  for (const dir of ["src", "dsh"]) {
    for (const file of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (file.isFile() && /\.(?:m?js|html|css|py)$/.test(file.name)) files.push(dir + "/" + file.name);
    }
  }
  const hash = createHash("sha256");
  for (const file of files.sort()) {
    const bytes = readFileSync(path.join(root, file));
    hash.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  return { name, version, build: hash.digest("hex") };
}

const { version, build } = identify();
export const identity = Object.freeze({ plugin: "zzc-news", protocol: 1, version, build });
