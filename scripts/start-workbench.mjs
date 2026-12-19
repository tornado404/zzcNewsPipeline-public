import { identity, identify } from "../src/build.mjs";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { dataRoot, dshHome } from "../src/paths.mjs";

const desktop = process.argv.includes("--desktop");
const port = process.env.ZZC_PORT || "3088";
const host = "127.0.0.1";
const origin = "http://" + host + ":" + port;
const root = dataRoot();
const profile = path.join(dshHome(), "profiles/web/package.json");
const name = "zzc-news-pipeline";

function reportedVersion(info) {
  return typeof info?.version === "string" && /^[0-9][0-9A-Za-z.+-]{0,48}$/.test(info.version)
    ? info.version : "版本未知";
}
function matches(info) {
  return info?.version === identity.version && info.build === identity.build;
}
const reinstall = "请在停止相关服务后安装本应用配套的 " + identity.version + " 原生插件，或卸载旧插件以使用应用内置版本。";

async function profileOptions() {
  const manifest = JSON.parse(await fs.readFile(profile, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return "{}";
  }));
  // A native installation owns its enabled/disabled state, even in the app.
  if (manifest.dsh?.profile?.bundles?.includes(name)) {
    let installed;
    try {
      installed = identify(path.join(path.dirname(profile), "node_modules", name));
    } catch {
      throw Error("无法核实 DSH Web 原生插件。" + reinstall);
    }
    if (installed.name !== name || !matches(installed))
      throw Error("DSH Web 原生插件 " + reportedVersion(installed) + " 与应用构建不匹配。" + reinstall);
    return [];
  }
  if (manifest.dependencies?.[name])
    throw Error("文章插件已停用，请在 DSH Web 插件管理中重新启用。");
  const entry = fileURLToPath(new URL("../dsh/plugin.mjs", import.meta.url));
  const overlay = path.join(root, "workbench.patch.yml");
  const temp = overlay + "." + process.pid;
  await fs.writeFile(temp, JSON.stringify([{ insert: [{ id: "zzc-news", name: entry }] }]),
    { mode: 0o600, flag: "wx" });
  await fs.rename(temp, overlay);
  return ["--patch", overlay];
}

async function health(url) {
  try {
    const res = await fetch(url + "/news/health", { signal: AbortSignal.timeout(1500), redirect: "error" });
    if (!res.ok) return null;
    const info = await res.json();
    return info?.plugin === identity.plugin ? info : null;
  } catch { return null; }
}

async function occupied() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", err => err.code === "EADDRINUSE" ? resolve(true) : reject(err));
    probe.listen(Number(port), host, () => probe.close(() => resolve(false)));
  });
}

async function main() {
  if (!/^\d{1,5}$/.test(port) || +port > 65535) throw Error("工作台端口无效");
  if (+port && await occupied()) {
    const info = await health(origin);
    if (!info) throw Error("端口 " + port + " 已被其他服务占用，未启动第二个服务。");
    if (!matches(info) || info.protocol !== identity.protocol)
      throw Error("端口 " + port + " 上的工作台（" + reportedVersion(info) + "）与应用 " + identity.version +
        " 构建不匹配。已保留原服务，请手动停止并更新后再启动，或用其他端口和独立数据目录。");
    console.log(origin + "/news/");
    return;
  }
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const options = await profileOptions();
  const child = spawn(process.env.ZZC_DSH_BIN || "dsh",
    ["web", ...options, "--host", host, "--port", port, "--no-open"],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let stopping = false, ready = false, checking = false;
  function stop() {
    stopping = true;
    child.kill("SIGTERM");
  }
  for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, stop);
  // The menu app holds a private pipe. Its exit must not orphan its DSH.
  if (desktop) {
    process.stdin.on("end", stop);
    process.stdin.resume();
  }
  const timer = setTimeout(() => {
    console.error("等待 DSH 工作台超时，请检查 Web profile 和插件启用状态。");
    process.exitCode = 1;
    stop();
  }, 45000);
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = "";
    stream.on("data", async chunk => {
      if (ready || checking || stopping) return;
      buffer = (buffer + chunk).slice(-16384);
      const match = buffer.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+(?=[\s\x1b])/);
      if (!match) return;
      const url = new URL(match[0]);
      if (+port && url.port !== String(+port)) return;
      checking = true;
      for (let i = 0; i < 30 && !stopping; i++) {
        const info = await health(url.origin);
        if (stopping) return;
        if (info && (!matches(info) || info.protocol !== identity.protocol)) {
          clearTimeout(timer);
          console.error("DSH 实际加载的插件（" + reportedVersion(info) + "）与应用构建不匹配。" + reinstall);
          process.exitCode = 1;
          stop();
          return;
        }
        if (info) {
          clearTimeout(timer);
          ready = true;
          // Only the parent receives this line. Never save DSH login URLs.
          console.log(url.href + (desktop ? "#zzc-news" : ""));
          return;
        }
        await new Promise(r => setTimeout(r, 250));
      }
      if (!stopping) {
        console.error("DSH 已运行，但没有加载文章插件。请检查插件管理和版本兼容性。");
        process.exitCode = 1;
        stop();
      }
    });
  }
  child.on("error", () => console.error("无法启动 DSH，请安装 DeepSeek Harness 并启用 dsh 命令。"));
  child.on("close", () => {
    clearTimeout(timer);
    if (desktop) process.stdin.pause();
    if (!stopping) {
      console.error("DSH 服务已退出，请检查 Web profile、依赖和端口。");
      process.exitCode = 1;
    }
  });
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
