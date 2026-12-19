// Use an isolated web profile and an actual RC.1 package. The test never
// touches the user's service or emits the transient DSH login link.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const legacy = "097b0363b71e08cec2f9d384dfee3a85cc82a3fc";
if (spawnSync("git", ["cat-file", "-e", legacy + "^{commit}"], { stdio: "ignore" }).status !== 0) {
  console.log("没有私有 RC.1 历史；跳过旧启动器升级用例");
  process.exit(0);
}

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-old-native-"));
const { version } = JSON.parse(await fs.readFile("package.json"));
const dist = path.resolve("out/zzc-news-" + version);
const probe = net.createServer();
let child;
async function stopOld() {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const done = once(child, "exit");
  child.kill("SIGTERM");
  await done;
}
try {
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = String(probe.address().port);
  const url = "http://127.0.0.1:" + port + "/news/health";
  const env = { ...process.env, DSH_HOME: path.join(temp, "home"), ZZC_PORT: port,
    ZZC_DATA_DIR: path.join(temp, "data"), TOUTIAO_CDP_ENDPOINT: "", X_CDP_ENDPOINT: "", DSH_TELEMETRY_MODE: "OFF" };
  delete env.ZZC_DSH_BIN;
  const options = { cwd: temp, env, stdio: "pipe", timeout: 90000 };
  const run = (bin, ...args) => execFileSync(bin, args, options);
  const archive = execFileSync("git", ["archive", legacy]);
  execFileSync("tar", ["-xf", "-"], { ...options, input: archive });
  const [{ filename }] = JSON.parse(run("npm", "pack", "--ignore-scripts", "--json"));
  run("dsh", "web", "--dump-default-config");
  run("dsh", "plugin", "--profile", "web", "add", "file:" + path.join(temp, filename));
  let launcher = path.resolve("scripts/start-workbench.mjs");
  if (process.platform === "darwin") {
    run("ditto", "-x", "-k", path.join(dist, "zzc-news-macos-" + process.arch + "-" + version + ".zip"), temp);
    launcher = path.join(temp, "文章工作台.app/Contents/Resources/plugin/scripts/start-workbench.mjs");
  }
  const launch = () => spawnSync(process.execPath, [launcher, "--desktop"], { ...options, timeout: 9000, encoding: "utf8" });
  await new Promise(resolve => probe.close(resolve));
  child = spawn("dsh", ["web", "--host", "127.0.0.1", "--port", port, "--no-open"],
    { cwd: temp, env, stdio: "ignore" });
  const health = async () => (await fetch(url, { signal: AbortSignal.timeout(1000), redirect: "error" })).json();
  for (let i = 0; i < 180; i++) {
    if ((await health().catch(() => null))?.plugin === "zzc-news") break;
    assert.equal(child.exitCode, null);
    await delay(250);
  }
  const old = { plugin: "zzc-news", protocol: 1 };
  assert.deepEqual(await health(), old);
  const occupied = launch();
  assert.deepEqual(await health(), old, "RC.1 service must still be running");
  await stopOld();
  const native = launch();
  console.log("RC.1 service and native plugin exit codes", occupied.status, native.status);
  for (const result of [occupied, native]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(version));
    assert.doesNotMatch(result.stderr, /token=/);
  }
  assert.match(occupied.stderr, /端口.*停止/);
  assert.match(native.stderr, /原生插件.*1\.0\.0-rc\.1.*安装/);
  console.log("Rejected legacy service without stopping it and rejected installed RC.1 before launch.");
} finally {
  if (probe.listening) probe.close();
  await stopOld();
  await fs.rm(temp, { recursive: true, force: true });
}
