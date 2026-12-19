import { createEgoXhsPublisher, egoBinary } from "./xhs-ego.mjs";
import { chromium } from "playwright-core";
import { promises as fs } from "node:fs";
import path from "node:path";
import { existingBrowserEndpoint, isExistingBrowserEndpoint } from "./open-browser-session.mjs";
import { pinXhsComposer, xhsComposerStep } from "./xhs-composer.mjs";
import { checkXhsContent, xhsCreatorOrigin, xhsEditorUrl, xhsLimits } from "./xhs-content.mjs";

const endpoint = () => process.env.XHS_CDP_ENDPOINT;
const disconnected = "请通过 XHS_CDP_ENDPOINT 连接本机已登录的 Chrome，或手动发布";
let browser;
async function connect() {
  const cdp = endpoint();
  if (!cdp) throw Error(disconnected);
  const url = existingBrowserEndpoint(cdp);
  if (!browser?.isConnected())
    browser = await chromium.connectOverCDP(url, { timeout: 10000 });
  const context = browser.contexts()[0];
  if (!context?.pages().length) throw Error("请先打开已授权的 Chrome 窗口");
  return context;
}

const status = (name, message) => ({ status: name, message });
const selectors = {
  media: ".img-preview-area",
  items: ".pr",
  upload: 'input[type="file"][accept*="image"],input[type="file"].upload-input[accept*=".png"]',
  body: '[contenteditable="true"].tiptap, .tiptap [contenteditable="true"]',
  title: 'input[placeholder*="标题"]',
};
const unverifiedComposer = "尚不能核实小红书创作平台的新建空白草稿，未填写。请复制文案、下载图片后手动发布。";
const loginField = 'input[autocomplete="tel"],input[type="tel"],input[type="password"]';
const imageTab = (page) => page.getByText("上传图文", { exact: true }).filter({ visible: true });
const atEditor = page => {
  const current = new URL(page.url());
  return current.origin === xhsCreatorOrigin && current.pathname === "/publish/publish";
};
const atLogin = async page => {
  const current = new URL(page.url());
  return ((current.origin === xhsCreatorOrigin || current.origin === "https://www.xiaohongshu.com") &&
    /^\/(?:login|signin)(?:\/|$)/.test(current.pathname)) ||
    (atEditor(page) && await page.locator(loginField).filter({visible:true}).first().isVisible());
};
function requireEditor(page) {
  if (!atEditor(page)) throw Error("创作页面已跳转，停止填写；请手动检查");
}

async function inEditorDocument(page, locator, timeout, action) {
  // A Locator can follow navigation while waiting. Pin the actual element,
  // then verify the page before using it; a later navigation detaches it.
  const element = await locator.elementHandle({ timeout });
  try {
    requireEditor(page);
    return await action(element);
  } finally {
    await element.dispose().catch(() => {});
  }
}

async function open(getContext) {
  const page = await (await getContext()).newPage();
  try {
    await page.goto(xhsEditorUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
    return page;
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
}

// Only a reviewed, platform-backed verifier may be wired here. No env var,
// selector heuristic or browser connection alone can authorize automatic fill.
export function createXhsPublisher(getContext = connect, { timeout = 12000, verifyFreshComposer } = {}) {
  const canFill = typeof verifyFreshComposer === "function";
  return {
    supportsIllustrations: true,
    browserConnection: () => {
      const configured = isExistingBrowserEndpoint(endpoint());
      return { configured, autofillAvailable: configured && canFill };
    },
    login: () => ({ url: xhsEditorUrl }),
    async account() {
      const page = await open(getContext);
      try {
        if (await atLogin(page))
          return { loggedIn: false, message: "请在小红书创作平台登录" };
        requireEditor(page);
        await imageTab(page).waitFor({ timeout });
        return { message: "创作编辑器可访问；发布前请在小红书确认当前账号" };
      } finally {
        await page.close();
      }
    },
    async publish(input) {
      if (!input.prepareOnly) throw Error("请在小红书创作平台人工确认并发布");
      if (input.confirm !== true || !Number.isInteger(input.version) || input.version < 1)
        throw Error("请明确确认最新版本后再填写小红书草稿");
      if (!canFill) return status("needs_attention", unverifiedComposer);
      if (typeof input.onFirstUpload !== "function") throw Error("找不到小红书上传检查点，未填写");
      const { title, body } = checkXhsContent(input);
      const paths = [input.imagePath, ...(input.inlineImages || []).map(x => x.imagePath)];
      if (!paths.every(p => typeof p === "string" && /\.(?:png|jpe?g)$/i.test(p)) || paths.length > xhsLimits.images)
        throw Error("小红书图文需包含 1–18 张 PNG 或 JPEG 图片");
      const page = await open(getContext);
      let lease, pinned;
      try {
        if (await atLogin(page))
          return status("needs_login", "请在此标签页登录小红书，然后回到工作台重试");
        requireEditor(page);
        await inEditorDocument(page, imageTab(page), timeout, element => element.click({ timeout }));
        // The verifier supplies a JSHandle for { form, isCurrent() }. The live
        // predicate must still identify the same hydrated, newly created draft.
        lease = await verifyFreshComposer(page, { timeout });
        if (!lease) return status("needs_attention", unverifiedComposer);
        pinned = await lease.evaluateHandle(pinXhsComposer, { origin: xhsCreatorOrigin, route: "/publish/publish", selectors });
        const check = (expected, action, value) => page.evaluate(xhsComposerStep, { pinned, expected, action, value });
        const empty = { count: 0, title: "", body: "" };
        for (const [index, imagePath] of paths.entries()) {
          const current = { ...empty, count: index };
          const value = { name: path.basename(imagePath), base64: (await fs.readFile(imagePath)).toString("base64"),
            type: /\.png$/i.test(imagePath) ? "image/png" : "image/jpeg" };
          await check(current, "check");
          if (index === 0) await input.onFirstUpload();
          await check(current, "upload", value);
          const uploaded = { ...empty, count: index + 1 };
          const ready = await page.waitForFunction(xhsComposerStep, { pinned, expected: uploaded, action: "wait" }, { timeout });
          await ready.dispose();
        }
        const images = { ...empty, count: paths.length };
        await check(images, "title", title);
        const titleEntered = { ...images, title };
        await check(titleEntered, "body", body);
        await check({ ...titleEntered, body }, "check");
        return { ...status("preview", `已填写标题、正文并核对 ${paths.length} 张图片预览。未提交、未核实站内保存；请在小红书核对账号、图片顺序与声明后手动发布。`), prepared: true };
      } catch (error) {
        if (await atLogin(page).catch(() => false))
          return status("needs_login", "请在此标签页登录小红书，然后回到工作台重试");
        return status("needs_attention", "未能完成小红书填写。请检查原标签页或使用手动方式；未提交。" +
          (error.name === "TimeoutError" ? " 页面控件或图片预览未就绪。" : " " + error.message));
      } finally {
        await pinned?.dispose().catch(() => {});
        await lease?.dispose().catch(() => {});
      }
    },
  };
}
const legacy = createXhsPublisher();
const ego = createEgoXhsPublisher();
const selected = () => egoBinary() ? ego : legacy;
export const xhsPublisher = {
  supportsIllustrations: true,
  browserConnection: () => selected().browserConnection(),
  login: () => selected().login(),
  account: () => selected().account(),
  publish: input => selected().publish(input),
  submitPrepared: input => ego.submitPrepared(input),
};
