import { identity } from "../src/build.mjs";
import { chromePath } from "./chrome-path.mjs";
// Release acceptance. Only a temporary Web profile and synthetic X source are
// used. Never invoke a real writer, publish, or touch an existing Chrome profile.
import assert from "node:assert/strict";
import { spawn, execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { promises as fs, existsSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const executablePath = await chromePath();
const { version } = JSON.parse(await fs.readFile("package.json"));
const dist = path.resolve("out/zzc-news-" + version);
const pkg = path.join(dist, "zzc-news-pipeline-" + version + ".tgz");
const name = "zzc-news-pipeline";
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-accept-"));
const home = path.join(temp, "home");
const data = path.join(home, "zzc-news");
const env = { ...process.env, DSH_HOME: home, ZZC_DATA_DIR: "", X_CDP_ENDPOINT: "", TOUTIAO_CDP_ENDPOINT: "" };
const dsh = (...args) => execFileSync("dsh", args, { cwd: temp, env, stdio: "pipe", timeout: 90000 });
const install = () => dsh("plugin", "--profile", "web", "add", "file:" + pkg);
const remove = () => dsh("plugin", "--profile", "web", "remove", name);
const probe = net.createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const port = String(probe.address().port);
const origin = "http://127.0.0.1:" + port;
// Exercise the shipped archives rather than neighboring build directories.
const unzip = file => execFileSync("ditto", ["-x", "-k", path.join(dist, file), temp]);
unzip("zzc-news-chrome-" + version + ".zip");
if (process.platform === "darwin") unzip("zzc-news-macos-" + process.arch + "-" + version + ".zip");
const launcher = path.join(temp, "文章工作台.app/Contents/Resources/plugin/scripts/start-workbench.mjs");
const launch = existsSync(launcher) ? launcher : path.resolve("scripts/start-workbench.mjs");
const launchArgs = [launch, "--desktop"];
const options = { cwd: temp, env: { ...env, ZZC_PORT: port }, stdio: "pipe" };
let ctx, child;
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exit = once(child, "exit");
  child.stdin.end();
  const timer = setTimeout(() => child.kill("SIGTERM"), 10000);
  await exit;
  clearTimeout(timer);
}
async function boot(native = false) {
  child = native
    ? spawn("dsh", ["web", "--host", "127.0.0.1", "--port", port, "--no-open"], options)
    : spawn(process.execPath, launchArgs, options);
  const link = await new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(Error("未检测到 DSH 就绪")), 50000);
    function read(chunk) {
      buffer = (buffer + chunk).slice(-16384);
      const url = buffer.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+(?:#zzc-news)?/);
      if (url) { clearTimeout(timer); resolve(url[0]); }
    }
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", () => { clearTimeout(timer); reject(Error("DSH 提前退出")); });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(link, { waitUntil: "domcontentloaded" });
  if (!native) await page.locator("#pairExtension").waitFor();
  return page;
}
async function stopNative() {
  const exit = once(child, "exit");
  child.kill("SIGTERM");
  await exit;
}
try {
  // A foreign listener cannot be mistaken for a running workbench.
  assert.throws(() => execFileSync(process.execPath, launchArgs, { ...options, timeout: 6000 }),
    error => error.status === 1 && /端口/.test(error.stderr));
  probe.close();
  const ext = path.join(temp, "extension");
  ctx = await chromium.launchPersistentContext(path.join(temp, "chrome"), {
    executablePath, headless: true,
    args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext],
  });
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 8000 });
  const side = await ctx.newPage();
  side.setDefaultTimeout(16000);
  await side.goto("chrome-extension://" + new URL(worker.url()).host + "/sidepanel.html");
  const connection = value => side.locator('#connection[data-state="' + value + '"]').waitFor();
  const storage = key => side.evaluate(async k => (await chrome.storage.local.get(k))[k], key);
  dsh("web", "--dump-default-config");
  install();
  let page = await boot(true);
  assert.deepEqual(await (await fetch(origin + "/news/health")).json(), identity);
  assert.equal(await page.getByRole("link", { name: "文章工作台" }).count(), 1);
  await page.goto(origin + "/news/");
  await page.locator("#workbenchSettings").waitFor();
  await page.click("#pairExtension");
  await page.locator("#pairDialog[open] #pairCode").filter({ hasText: /^[a-f0-9]{32}$/ }).waitFor();
  await side.fill("#origin", origin);
  await side.fill("#code", await page.innerText("#pairCode"));
  await side.click("#pair");
  await connection("online");
  console.log("原生包安装、独立启动、扩展配对通过");

  const legacy = "097b0363b71e08cec2f9d384dfee3a85cc82a3fc";
  if (spawnSync("git", ["cat-file", "-e", legacy + "^{commit}"], { stdio: "ignore" }).status === 0) {
    // Reuse the unpacked path and browser profile. No manifest key is added
    // to an existing installation. Store builds have a separate identity.
    const upgradePath = path.join(temp, "upgrade");
    const old = execFileSync("git", ["archive", legacy, "extension"]);
    await fs.mkdir(upgradePath);
    execFileSync("tar", ["-xf", "-", "-C", upgradePath], { input: old });
    const folder = path.join(upgradePath, "extension");
    let upgrade;
    async function openUpgrade() {
      upgrade = await chromium.launchPersistentContext(path.join(temp, "upgrade-chrome"), {
        executablePath, headless: true,
        args: ["--disable-extensions-except=" + folder, "--load-extension=" + folder],
      });
      const sw = upgrade.serviceWorkers()[0] || await upgrade.waitForEvent("serviceworker", { timeout: 10000 });
      const panel = await upgrade.newPage();
      panel.setDefaultTimeout(15000);
      await panel.goto("chrome-extension://" + new URL(sw.url()).host + "/sidepanel.html");
      return panel;
    }
    try {
      const prior = await openUpgrade();
      assert.equal(await prior.evaluate(() => chrome.runtime.getManifest().version_name), "1.0.0-rc.1");
      await page.click("#closePair");
      await page.click("#pairExtension");
      await page.locator("#pairDialog[open] #pairCode").filter({ hasText: /^[a-f0-9]{32}$/ }).waitFor();
      await prior.fill("#origin", origin);
      await prior.fill("#code", await page.innerText("#pairCode"));
      await prior.click("#pair");
      await prior.locator('#connection[data-state="online"]').waitFor();
      await prior.evaluate(() => chrome.storage.local.set({ excerpts: [{
        text: "草稿正文", title: "旧版未发送素材", url: "https://example.org", note: "保留备注",
        capturedAt: new Date().toISOString(),
      }] }));
      await prior.locator(".excerpt").waitFor();
      const id = await prior.evaluate(() => chrome.runtime.id);
      const token = await prior.evaluate(() => chrome.storage.local.get("token").then(s => s.token));
      await upgrade.close();
      await fs.cp(ext, folder, { recursive: true });
      const upgraded = await openUpgrade();
      await upgraded.locator('#connection[data-state="online"]').waitFor();
      assert.equal(await upgraded.evaluate(() => chrome.runtime.id), id);
      assert.equal(await upgraded.evaluate(() => chrome.runtime.getManifest().version_name), version);
      assert.ok(await upgraded.evaluate(async old => (await chrome.storage.local.get("token")).token === old, token));
      assert.equal(await upgraded.locator(".excerpt textarea").inputValue(), "保留备注");
      await upgraded.getByText("草稿正文", { exact: true }).waitFor();
      await upgraded.click("#settings summary");
      await upgraded.click("#disconnect");
      await upgraded.locator('#connection[data-state="unpaired"]').waitFor();
      await side.click("#refresh");
      await connection("online");
      console.log("同路径 RC.1 → RC.2 扩展升级保留 ID、草稿、备注及原配对，独立撤销通过");
    } finally { await upgrade?.close(); }
  } else {
    console.log("没有私有 RC.1 历史；跳过扩展升级，继续全新安装验收");
  }

  await side.evaluate(() => chrome.storage.local.set({ excerpts: [{
    title: "离线测试样稿", text: "测试正文", url: "https://x.com/test/status/123",
    note: "", capturedAt: new Date().toISOString(),
    x: { blocks: [{ type: "paragraph", text: "测试正文" }], completion: "settled", replies: [] },
  }] }));
  await side.locator(".excerpt").waitFor();
  await page.close();
  await stopNative();
  await connection("offline");
  await side.click("#send");
  await side.getByText("重试已确认的素材").waitFor();
  const pending = await storage("pending");
  assert.equal((await storage("excerpts")).length, 1);
  await side.reload();
  await side.getByText("重试已确认的素材").waitFor();
  page = await boot();
  await connection("online");
  assert.equal(execFileSync(process.execPath, launchArgs, options).toString().trim(), origin + "/news/");
  // Commit a capture but drop the reply. Reconnection recovers by id without
  // resending the body or generating a second article.
  let drops = 0;
  await side.route("**/news/extension", async route => {
    if (route.request().postDataJSON().action === "capture") {
      await route.fetch();
      drops++;
      return route.abort();
    }
    return route.continue();
  });
  await side.click("#send");
  await side.getByText("素材已导入，请核对原文").waitFor();
  assert.equal(drops, 1);
  assert.equal(await storage("pending"), null);
  assert.equal((await storage("task")).id, pending.id);
  assert.equal((await storage("excerpts")).length, 0);
  assert.deepEqual(await fs.readdir(path.join(data, "articles")), [pending.id]);
  await side.click("#task a");
  await page.getByText("生成三个角度", { exact: true }).waitFor();
  console.log("重启自动恢复、离线保留、响应丢失、单份稿件、原文核对通过");
  await page.close();
  await stop();
  // Simulate the native manager toggling the bundle off while installed.
  const profile = path.join(home, "profiles/web/package.json");
  const manifest = JSON.parse(await fs.readFile(profile));
  const disabled = structuredClone(manifest);
  disabled.dsh.profile.bundles = disabled.dsh.profile.bundles.filter(n => n !== name);
  await fs.writeFile(profile, JSON.stringify(disabled));
  assert.throws(() => execFileSync(process.execPath, launchArgs, { ...options, timeout: 6000 }),
    error => error.status === 1 && /已停用/.test(error.stderr));
  await fs.writeFile(profile, JSON.stringify(manifest));
  remove();
  page = await boot(true);
  assert.equal(await page.getByRole("link", { name: "文章工作台" }).count(), 0);
  assert.equal((await fetch(origin + "/news/health")).ok, false);
  await page.close();
  await stopNative();
  install();
  page = await boot();
  await connection("online");
  await page.locator("#list").getByText("离线测试样稿", { exact: true }).waitFor();
  await page.click("#pairExtension");
  await page.locator("#pairDialog[open] #pairCode").filter({ hasText: /^[a-f0-9]{32}$/ }).waitFor();
  page.once("dialog", dialog => dialog.accept());
  await page.click("#revokeExtension");
  await connection("unpaired");
  assert.equal(await storage("token"), null);
  await page.close();
  await stop();
  remove();
  page = await boot();
  await page.locator("#list").getByText("离线测试样稿", { exact: true }).waitFor();
  await side.click("#refresh");
  await side.getByText("工作台已启动，请配对").waitFor();
  console.log("卸载、重装、保留稿件、撤销授权及独立应用启动通过");
} finally {
  if (probe.listening) probe.close();
  if (child?.spawnfile === "dsh" && child.exitCode === null && !child.signalCode) await stopNative();
  else await stop();
  await ctx?.close();
  await fs.rm(temp, { recursive: true, force: true });
}
