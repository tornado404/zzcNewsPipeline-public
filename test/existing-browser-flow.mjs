import { chromium } from "playwright-core";
import { existingBrowserEndpoint, openedWorkbench } from "../src/open-browser-session.mjs";
import { peekToutiaoAccount } from "../src/toutiao.mjs";
import { peekXAccount } from "../src/x-publisher.mjs";

try {
  const endpoint = existingBrowserEndpoint(process.env.ZZC_EXISTING_BROWSER_CDP ||
    process.env.X_CDP_ENDPOINT || process.env.TOUTIAO_CDP_ENDPOINT);
  const workbench = new URL(process.env.ZZC_WORKBENCH_URL || "http://127.0.0.1:3088").origin;
  existingBrowserEndpoint(workbench);
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
  const context = browser.contexts()[0];
  if (!context) throw Error("已连接浏览器中没有可读的现有窗口");
  const [draft, x, toutiao] = await Promise.all([
    openedWorkbench(context, workbench), peekXAccount(context), peekToutiaoAccount(context),
  ]);
  const auth = result => result.account ? "已核实登录" : result.found ? "已打开，账号未核实" : "未打开对应页面";
  console.log(JSON.stringify({ 工作台: { preview: "已打开图文预览", opened: "已打开，未见图文预览", not_open: "未打开" }[draft],
    X: auth(x), 头条: auth(toutiao) }));
  // Exit this short-lived client, closing the transport only. Do not send a
  // browser/context/page close command to the user's browser.
  process.exit(draft !== "not_open" || x.account || toutiao.account ? 0 : 2);
} catch {
  console.error("未连接到已打开且授权的本机浏览器。请用当前浏览器打开工作台或平台页面，并配置本机 CDP 地址；不会自动启动浏览器。");
  process.exit(1);
}
