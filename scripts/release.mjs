import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHash } from "node:crypto";

const repo = fileURLToPath(new URL("..", import.meta.url));
process.chdir(repo);
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" });
const { version } = JSON.parse(await fs.readFile("package.json"));
const manifest = JSON.parse(await fs.readFile("extension/manifest.json"));
if (manifest.version_name !== version || manifest.version !== version.replace("-rc.", "."))
  throw Error("插件与扩展版本不一致");
const zipTree = (root, output) => run("python3", "scripts/archive.py", root, output);
const out = path.resolve("out");
await fs.mkdir(out, { recursive: true });
const stage = await fs.mkdtemp(path.join(out, ".build-"));
const dest = path.join(out, "zzc-news-" + version);
const appName = "文章工作台.app";
try {
  const [{ filename }] = JSON.parse(run("npm", "pack", "--ignore-scripts", "--json", "--pack-destination", stage));
  const ext = path.join(stage, "extension");
  await fs.mkdir(ext);
  for (const file of ["manifest.json", "background.js", "sidepanel.html", "sidepanel.js",
    "sidepanel.css", "workbench-link.js", "x-extract.js", "x-video-extract.js"])
    await fs.copyFile(path.join("extension", file), path.join(ext, file));
  const artifacts = [filename, "zzc-news-chrome-" + version + ".zip"];
  zipTree(ext, path.join(stage, artifacts[1]));
  if (process.platform === "darwin") {
    const app = path.join(stage, appName);
    const resources = path.join(app, "Contents/Resources");
    const program = path.join(app, "Contents/MacOS/Workbench");
    const plugin = path.join(resources, "plugin");
    await fs.mkdir(path.dirname(program), { recursive: true });
    await fs.mkdir(plugin, { recursive: true });
    run("tar", "-xzf", path.join(stage, filename), "-C", plugin, "--strip-components", "1");
    await fs.cp(ext, path.join(resources, "extension"), { recursive: true });
    // Only include dependencies listed in the lockfile, never the npm cache
    // or project data. Native modules must match the target architecture.
    const { packages } = JSON.parse(await fs.readFile("package-lock.json"));
    for (const dir of Object.keys(packages).filter(s => s.startsWith("node_modules/"))) {
      if (!(await fs.stat(dir).catch(() => null))?.isDirectory()) continue;
      await fs.cp(dir, path.join(plugin, dir), {
        recursive: true, filter: f => path.basename(f) !== "node_modules" && !f.endsWith(".DS_Store"),
      });
    }
    run(process.execPath, "--input-type=module", "-e",
      "import { pathToFileURL } from 'node:url'; await import(pathToFileURL(process.argv[1]))", path.join(plugin, "dsh/plugin.mjs"));
    await fs.writeFile(path.join(app, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>文章工作台</string>
<key>CFBundleIdentifier</key><string>local.zzc.news.workbench</string>
<key>CFBundleExecutable</key><string>Workbench</string>
<key>CFBundleShortVersionString</key><string>${version.split("-")[0]}</string>
<key>CFBundleVersion</key><string>${version.replace("-rc.", "fc")}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
<key>LSMultipleInstancesProhibited</key><true/>
</dict></plist>`);
    run("swiftc", "-O", "macos/Workbench.swift", "-o", program);
    run("codesign", "--force", "--timestamp=none", "--sign", "-", app);
    run("codesign", "--verify", "--strict", app);
    if (!run("otool", "-l", program).includes("LC_UUID")) throw Error("启动器缺少 LC_UUID");
    const zip = "zzc-news-macos-" + process.arch + "-" + version + ".zip";
    zipTree(app, path.join(stage, zip));
    artifacts.push(zip);
  }
  const sums = [];
  for (const file of artifacts) {
    const digest = createHash("sha256").update(await fs.readFile(path.join(stage, file))).digest("hex");
    sums.push(digest + "  " + file);
  }
  await fs.writeFile(path.join(stage, "SHA256SUMS"), sums.join("\n") + "\n");
  await fs.mkdir(dest, { recursive: true });
  for (const file of await fs.readdir(stage)) {
    const target = path.join(dest, file);
    if (file === appName || file === "extension") await fs.rm(target, { recursive: true, force: true });
    await fs.rename(path.join(stage, file), target);
  }
  console.log("发布目录", dest);
} finally {
  await fs.rm(stage, { recursive: true, force: true });
}
