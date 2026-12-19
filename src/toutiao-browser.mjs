import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { chromium } from "playwright-core";
import { existingBrowserEndpoint, isExistingBrowserEndpoint } from "./open-browser-session.mjs";

const candidates = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];
export function resolveChromeExecutable(env = process.env, platform = process.platform, realpath = realpathSync) {
  if (platform === "darwin") {
    // An isolated profile is not enough: macOS can still show a system
    // crash dialog when Playwright starts the user's installed Chrome.
    if (env.ZZC_RUN_BROWSER_TESTS !== "1" || !env.ZZC_TEST_CHROME) return;
    try {
      const binary = realpath(env.ZZC_TEST_CHROME);
      return basename(binary) === "Google Chrome for Testing" ? binary : undefined;
    } catch { return; }
  }
  return [env.ZZC_TEST_CHROME, env.TOUTIAO_CHROME_PATH, ...candidates].find(
    (p) => p && existsSync(p),
  );
}

const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
function testProfile() {
  return process.env.TOUTIAO_TEST_BROWSER === "1" &&
    process.env.TOUTIAO_HEADLESS === "1" &&
    process.env.TOUTIAO_USER_DATA_DIR &&
    loopback.has(new URL(process.env.TOUTIAO_BASE_URL || "https://mp.toutiao.com").hostname);
}
export function browserConnection() {
  const cdp = process.env.TOUTIAO_CDP_ENDPOINT;
  return { configured: cdp ? isExistingBrowserEndpoint(cdp) : !!testProfile() };
}
export const browserNotConnected =
  "自动发布还未连接到你现有的 Chrome。工作台不会启动、重启或另开浏览器窗口。";

let pending;
const tabs = new Map();
async function start() {
  const cdp = process.env.TOUTIAO_CDP_ENDPOINT;
  if (cdp) {
    const browser = await chromium.connectOverCDP(existingBrowserEndpoint(cdp));
    browser.on("disconnected", reset);
    const context = browser.contexts()[0];
    if (!context || !context.pages().length) throw Error("请先在已连接的浏览器打开一个窗口。工作台不会新开窗口。");
    return context;
  }
  if (!testProfile()) throw new Error(browserNotConnected);
  const executablePath = resolveChromeExecutable();
  if (process.platform === "darwin" && !executablePath)
    throw Error("本机浏览器测试默认关闭，请在独立测试环境显式配置 Chrome for Testing。");
  const profile = process.env.TOUTIAO_USER_DATA_DIR;
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const context = await chromium.launchPersistentContext(profile, {
    executablePath,
    channel: executablePath ? undefined : "chrome",
    headless: true,
  });
  context.once("close", reset);
  return context;
}
function reset() {
  pending = undefined;
  tabs.clear();
}
export function getToutiaoContext() {
  pending ??= start().catch((e) => {
    reset();
    throw e;
  });
  return pending;
}
export async function getToutiaoPage({
  purpose = "editor",
  bringToFront = false,
} = {}) {
  const context = await getToutiaoContext();
  let page = tabs.get(purpose);
  if (!page || page.isClosed()) {
    page = await context.newPage();
    tabs.set(purpose, page);
  }
  if (bringToFront) await page.bringToFront();
  return { context, page };
}
export async function closeToutiaoBrowser() {
  if (!pending) return;
  const context = await pending;
  if (process.env.TOUTIAO_CDP_ENDPOINT) {
    const ownPages = [...tabs.values()];
    await Promise.allSettled(ownPages.map((p) => p.close()));
  } else await context.close();
  reset();
}
