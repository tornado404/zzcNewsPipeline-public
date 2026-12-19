import { promises as fs, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveChromeExecutable } from "../src/toutiao-browser.mjs";
import { chromium } from "playwright-core";

export async function chromePath() {
  if (process.platform === "darwin") {
    const binary = resolveChromeExecutable();
    if (!binary) throw Error("本机浏览器测试默认关闭。请在独立测试环境设置 ZZC_RUN_BROWSER_TESTS=1 和 ZZC_TEST_CHROME（Chrome for Testing，不是日常 Chrome）。");
    return binary;
  }
  if (process.env.ZZC_TEST_CHROME) return process.env.ZZC_TEST_CHROME;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = path.join(os.homedir(), "Library/Caches/ms-playwright");
  for (const build of (await fs.readdir(cache).catch(() => [])).sort().reverse()) {
    const bin = path.join(cache, build, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
    if (existsSync(bin)) return bin;
  }
  throw Error("请将 ZZC_TEST_CHROME 指向 Chrome for Testing 可执行文件");
}
