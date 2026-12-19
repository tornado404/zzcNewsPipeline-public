// npm run test:browser uses the configured DSH model and a loopback-only
// publishing fixture, with an isolated Chrome profile and article directory.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { fixtureSite } from "./toutiao-fixture.mjs";
import { chromePath } from "./chrome-path.mjs";
const executablePath = await chromePath();
const site = await fixtureSite();
const root = path.resolve(".local/validation");
await fs.mkdir(root, { recursive: true, mode: 0o700 });
const dir = await fs.mkdtemp(path.join(root, "browser-"));
const source = path.join(dir, "回归素材.docx");
execFileSync("python3", [
  "-c",
  `import sys,zipfile
with zipfile.ZipFile(sys.argv[1],"w") as z:
 z.writestr("word/document.xml",'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>这是虚构教学素材。一家社区图书馆试办工具借用。周末有人借卷尺测书架，有人借螺丝刀修抽屉。还工具时清点配件，志愿者演示保养方法。</w:t></w:r></w:p></w:body></w:document>')
`,
  source,
]);
const proc = spawn(process.execPath, ["scripts/start-workbench.mjs"], {
  env: {
    ...process.env,
    ZZC_PORT: "0",
    ZZC_TOUTIAO_IMAGE_MODE: "diagram",
    ZZC_DATA_DIR: dir,
    TOUTIAO_BASE_URL: site.url,
    TOUTIAO_HEADLESS: "1",
    TOUTIAO_TEST_BROWSER: "1",
    TOUTIAO_USER_DATA_DIR: path.join(dir, "browser-profile"),
    TOUTIAO_CDP_ENDPOINT: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let browser, page;
try {
  const launch = await new Promise((resolve, reject) => {
    let log = "";
    const timer = setTimeout(
      () => reject(Error("DSH startup timed out")),
      45000,
    );
    const listen = (data) => {
      log = (log + data).slice(-16384);
      const url = log.match(
        /http:\/\/127\.0\.0\.1:\d+\/\?token=[a-zA-Z0-9_.%-]+/,
      );
      if (url) {
        clearTimeout(timer);
        resolve(url[0]);
      }
    };
    proc.stdout.on("data", listen);
    proc.stderr.on("data", listen);
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(Error("DSH exited " + code));
    });
  });
  browser = await chromium.launch({
    headless: true,
    executablePath,
  });
  page = await browser.newPage();
  await page.goto(launch);
  await page.getByRole("link", { name: "文章工作台" }).click();
  await page.getByText("上传第一份素材").waitFor();
  await page.locator("input[type=file]").setInputFiles(source);
  await page.locator(".angle").first().waitFor({ timeout: 390000 });
  assert.equal(await page.locator(".angle").count(), 3);
  await page.locator(".angle").first().click();
  const preview = page.locator(".review-paper");
  await preview.locator("img").waitFor({ timeout: 390000 });
  await page.waitForFunction(
    () => document.querySelector("article img")?.naturalWidth === 1200,
  );
  const feedback = "保留现有配图，只把首段改成一位居民借卷尺测量书架的场景。";
  await page.getByLabel("修改意见").fill(feedback);
  await page.getByRole("button", { name: "打回调整" }).click();
  await page.getByRole("button", { name: "对照版本" }).waitFor({ timeout: 390000 });
  await page.getByRole("button", { name: "对照版本" }).click();
  await page.locator(".diff-summary").waitFor();
  await page.getByRole("button", { name: "返回预览" }).click();
  await page.getByLabel("查看版本").selectOption("1");
  assert.equal(await page.getByRole("button", { name: "一键发布" }).count(), 0);
  await page.getByLabel("查看版本").selectOption("2");
  const finalTitle = await preview.getByRole("heading",{level:1}).innerText();
  await page.getByRole("button", { name: "发布", exact: true }).click();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("checkbox", { name: /^头条/ }).check();
  await page.getByRole("button", { name: "一键发布" }).click();
  await page
    .locator(".stage")
    .filter({ hasText: "审核中" })
    .waitFor({ timeout: 100000 });
  assert.equal(site.works.length, 1);
  assert.equal(site.works[0].title, finalTitle);
  assert.ok(site.works[0].body.length > 50 && site.works[0].image);
  await page.screenshot({ path: path.join(dir, "workbench-review.png") });
  console.log(
    "DSH 工作台 → 上传 → 三选一 → 真实模型图文 → 打回 → 浏览器提交 → 本地测试站审核中。证据目录",
    dir,
  );
} catch (error) {
  if (page) {
    console.error(
      "工作台状态",
      await page
        .locator("body")
        .innerText()
        .then((s) => s.slice(-900))
        .catch(() => "页面无法读取"),
    );
    await page
      .screenshot({ path: path.join(dir, "error.png") })
      .catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  proc.kill("SIGTERM");
  await site.close();
}
