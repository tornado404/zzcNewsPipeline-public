// Exercise only local candidate artifacts. Chrome intercepts all X requests,
// DSH uses the three loopback providers, and the editor is a local fixture.
import { identity } from "../src/build.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { chromePath } from "./chrome-path.mjs";
import { fixtureSite } from "./toutiao-fixture.mjs";

export async function openCandidate(home) {
  const executablePath = await chromePath();
  const { version } = JSON.parse(await readFile("package.json"));
  const dist = path.resolve("out/zzc-news-" + version);
  for (const platform of ["chrome", "macos-" + process.arch])
    execFileSync("ditto", ["-x", "-k", path.join(dist, "zzc-news-" + platform + "-" + version + ".zip"), home]);
  const app = path.join(home, "文章工作台.app");
  execFileSync("codesign", ["--verify", "--strict", app]);
  const launcher = path.join(app, "Contents/Resources/plugin/scripts/start-workbench.mjs");
  const ext = path.join(home, "extension");
  const ctx = await chromium.launchPersistentContext(path.join(home, "chrome"), {
    executablePath, headless: true,
    args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext],
  });
  const page = await ctx.newPage();
  const site = await fixtureSite();
  assert.equal(new URL(site.url).hostname, "127.0.0.1");
  let child, origin, leaked = false;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const done = once(child, "exit");
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGTERM"), 10000);
    try { await done; } finally { clearTimeout(timer); }
  }
  async function boot() {
    await stop();
    child = spawn(process.execPath, [launcher, "--desktop"], {
      cwd: home, stdio: "pipe", env: {
        ...process.env, ZZC_PORT: "0", TOUTIAO_CDP_ENDPOINT: "", X_CDP_ENDPOINT: "",
        TOUTIAO_HEADLESS: "1", TOUTIAO_TEST_BROWSER: "1", TOUTIAO_BASE_URL: site.url,
        TOUTIAO_USER_DATA_DIR: path.join(home,"editor"),
      },
    });
    const link = await new Promise((resolve, reject) => {
      let buffer = "";
      const timer = setTimeout(() => reject(Error("DSH startup timeout")), 50000);
      function inspect(chunk) {
        buffer = (buffer + chunk).slice(-16384);
        leaked ||= buffer.includes(process.env.ZZC_TEST_TEXT_KEY);
        const match = buffer.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+#zzc-news/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      }
      child.stdout.on("data", inspect);
      child.stderr.on("data", inspect);
      child.once("exit", () => { clearTimeout(timer); reject(Error("DSH exited before ready")); });
    });
    origin = new URL(link).origin;
    assert.deepEqual(await (await fetch(origin + "/news/health")).json(), identity);
    assert.equal((await fetch(origin + "/news/")).ok, false);
    await page.goto(link, { waitUntil: "commit" }).catch(() => { throw Error("DSH login failed"); });
    await page.locator("#workbenchSettings").waitFor();
    console.log("Candidate signature, startup, anonymous access rejection and login verified.");
  }
  async function verifyDraft() {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
    const source = await ctx.newPage();
    const card = (id, body) => '<article data-testid="tweet"><a href="/fixture/status/' + id +
      '"><time>now</time></a><span data-testid="User-Name">Fixture</span><p data-testid="tweetText">' +
      body + '</p></article>';
    await source.route("**/*", route => route.fulfill({ contentType: "text/html", body:
      '<meta charset="utf-8"><title>图书馆 / X</title><main data-testid="primaryColumn">' +
      card(123, "社区图书馆试办工具借用。") + card(456, "归还时清点配件。") + '</main>' }));
    await source.goto("https://x.com/fixture/status/123");
    const side = await ctx.newPage();
    const id = await worker.evaluate(async () => (await chrome.tabs.query({url:"https://x.com/*"}))[0].id);
    await side.goto("chrome-extension://" + new URL(worker.url()).host + "/sidepanel.html?source=" + id);
    await page.click("#pairExtension");
    await page.locator("#pairDialog[open] #pairCode").filter({ hasText: /^[a-f0-9]{32}$/ }).waitFor();
    await side.fill("#origin", origin);
    await side.fill("#code", await page.innerText("#pairCode"));
    await side.click("#pair");
    await side.locator('#connection[data-state="online"]').waitFor();
    await page.click("#closePair");
    await side.click("#captureX");
    await side.locator(".excerpt").filter({hasText:"归还时清点配件"}).waitFor();
    const saved = await side.evaluate(() => chrome.storage.local.get(null));
    assert.equal(saved.excerpts[0].x.replies.length, 1);
    assert.ok(!JSON.stringify(saved).includes(process.env.ZZC_TEST_TEXT_KEY));
    await side.click("#send");
    await side.getByText("素材已导入，请核对原文").waitFor();
    await side.click("#task a");
    await page.getByRole("button", {name:"生成三个角度",exact:true}).click();
    await page.locator(".angle").first().click();
    await page.locator(".review-paper img").waitFor();
    await page.waitForFunction(() => document.querySelector(".review-paper img")?.naturalWidth === 1200);
    await page.click("#account");
    await page.locator("#accountState").filter({hasText:"头条账号已就绪"}).waitFor();
    await page.click("#close");
    await page.getByRole("button", { name:"仅填写，不提交" }).click();
    await page.locator(".receipt").filter({hasText:"已填写并核对，尚未提交"}).waitFor();
    assert.equal(site.works.length, 0);
    assert.equal(leaked, false);
    console.log("Synthetic X post + reply → preview with cover → fixture login → draft verified, zero submissions.");
  }
  return { page, boot, verifyDraft, async close() { await ctx.close(); await stop(); await site.close(); } };
}
