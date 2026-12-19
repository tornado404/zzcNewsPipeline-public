import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

// If a provisioned Firefox requires an older driver, use its paired local module.
const driver = process.env.ZZC_TEST_PLAYWRIGHT_ENTRY;
const { firefox } = await import(driver ? pathToFileURL(driver).href : "playwright-core");

const executablePath = process.env.ZZC_TEST_FIREFOX;
if (!executablePath) throw Error("请通过 ZZC_TEST_FIREFOX 指定本机 Firefox；此测试不会启动 Chrome。");
const defer = () => {
  let resolve;
  const pending = new Promise(done => (resolve = done));
  return { pending, resolve };
};
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1jQAAAAASUVORK5CYII=";
const version = (n, title) => ({
  version: n, title, paragraphs: ["合成正文"],
  bodyHtml: "<p>合成测试段。".repeat(85) + "</p>",
  createdAt: "2026-12-18T04:00:00Z",
});
const draft = { id: "mock-article", filename: "只读合成稿", status: "preview", channel: "toutiao", versions: [version(2, "测试初稿")] };
let reply, dropped = false, submitted = [], lastResult;
const receivedIds = new Set();
let batchMode=false;
const linked=[
  {id:"batch-tt",filename:"批量头条", channel:"toutiao",status:"preview",counterpartId:"batch-x",xhsCounterpartId:"batch-xhs",versions:[version(2,"批量头条")]},
  {id:"batch-x",filename:"批量 X", channel:"x",status:"preview",counterpartId:"batch-tt",versions:[version(5,"批量 X")]},
  {id:"batch-xhs",filename:"批量小红书", channel:"xiaohongshu",status:"preview",xhsOriginId:"batch-tt",versions:[version(3,"批量小红书")],xhsNote:{title:"批量小红书",body:"小红书正文"}},
];
const batchRequests=[];
for (const a of linked) a.sharedAngle={id:"batch-tt",text:"同一个选题，三种写法"};
const assets = new Map([
  ["/news/", ["index.html", "text/html"]],
  ["/news/app.js", ["app.js", "text/javascript"]],
  ["/news/platform-editorial.js", ["platform-editorial.js", "text/javascript"]],
  ["/news/revision-batch.js", ["revision-batch.js", "text/javascript"]],
  ["/news/channel-editor.js", ["channel-editor.js", "text/javascript"]],
  ["/news/publish-picker.js", ["publish-picker.js", "text/javascript"]],
  ["/news/review.js", ["review.js", "text/javascript"]],
  ["/news/style.css", ["style.css", "text/css"]],
]);
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (assets.has(pathname)) {
      const [file, type] = assets.get(pathname);
      res.writeHead(200, { "Content-Type": type }).end(await readFile(new URL("../dsh/" + file, import.meta.url)));
      return;
    }
    if (pathname !== "/news/api") { res.writeHead(404).end(); return; }
    const parts = [];
    for await (const part of req) parts.push(part);
    const { action, payload } = JSON.parse(Buffer.concat(parts).toString());
    let result;
    if(batchMode&&action==="get")result=linked.find(x=>x.id===payload.id);
    else if(batchMode&&action==="revise"){
      batchRequests.push(payload);
      const a=linked.find(x=>x.id===payload.id);
      a.versions.push(version(payload.version+1,a.versions[0].title+"新版"));
      result=a;
    }
    else if (action === "list") result = { articles: batchMode?linked:[draft], styles: ["科普解读"] };
    else if (action === "browser_connection") result = { configured: false };
    else if (action === "image") result = { dataUrl: png };
    else if (action === "revise") {
      assert.match(payload.requestId, /^[\da-f-]{36}$/);
      if (!receivedIds.has(payload.requestId)) {
        submitted.push(payload);
        receivedIds.add(payload.requestId);
      }
      result = await reply.pending;
      if (dropped) { req.socket.destroy(); return; }
      if (!result.error && result.versions?.length) draft.versions = result.versions;
      lastResult = result;
    } else throw Error("没有调用外部操作，意外请求：" + action);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: err.message }));
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await firefox.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 960, height: 620 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://127.0.0.1:" + server.address().port + "/news/");
  const input = page.getByRole("textbox", { name: "修改意见" });
  const button = name => page.getByRole("button", { name, exact: true });
  const notice = page.locator("#notice");
  const wait = (fragment, type) => page.waitForFunction(({fragment,type}) => {
    const box = document.querySelector("#notice");
    return box.textContent.includes(fragment) && box.dataset.kind === type;
  }, {fragment,type});
  assert.equal(await page.getByRole("checkbox",{name:/同时调整已有的平台稿/}).isChecked(),true);
  await button("打回调整").click();
  await wait("填写修改意见", "error");
  assert.equal(submitted.length, 0);
  await input.fill("保留封面，重写第一段");
  reply = defer();
  await button("打回调整").click();
  await wait("正在生成新版", "pending");
  await button("调整中…").waitFor();
  assert.equal(await button("调整中…").isDisabled(), true);
  await button("调整中…").evaluate(element => element.click());
  await page.waitForFunction(() => window.scrollY > 400);
  const rect = await notice.boundingBox();
  assert.ok(rect.y >= 0 && rect.y < 100, JSON.stringify(rect));
  reply.resolve({ error: "模拟润色路由不可用", versions: draft.versions });
  await wait("模拟润色路由不可用", "error");
  await button("打回调整").waitFor();
  assert.equal(await input.inputValue(), "保留封面，重写第一段");
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].version, 2);
  assert.equal(draft.versions.length, 1);

  dropped = true;
  reply = defer();
  await button("打回调整").click();
  await wait("正在生成新版", "pending");
  reply.resolve({});
  await wait("未收到调整结果", "error");
  await button("打回调整").waitFor();
  assert.equal(await input.inputValue(), "保留封面，重写第一段");
  assert.equal(submitted.length, 2);

  dropped = false;
  reply = defer();
  await button("打回调整").click();
  await wait("正在生成新版", "pending");
  reply.resolve({ versions: [...draft.versions, version(3, "测试新版")] });
  await wait("已生成 v3", "success");
  await page.locator(".version-badge").filter({hasText: /^v3$/}).waitFor();
  assert.equal(await input.inputValue(), "");
  assert.equal(submitted.length, 3);
  assert.ok(submitted.every(r => r.id === draft.id && r.version === 2 && r.instruction === "保留封面，重写第一段"));
  assert.equal(lastResult.versions.at(-1).version, 3);
  assert.deepEqual(errors, []);
  batchMode=true;
  await page.goto("http://127.0.0.1:"+server.address().port+"/news/?article=batch-tt");
  await page.getByRole("note",{name:"共享选题角度"}).getByText("同一个选题，三种写法",{exact:true}).waitFor();
  await page.getByRole("navigation",{name:"渠道预览"}).getByRole("button",{name:/小红书/}).click();
  await page.getByRole("note",{name:"共享选题角度"}).getByText("同一个选题，三种写法",{exact:true}).waitFor();
  await page.getByRole("navigation",{name:"渠道预览"}).getByRole("button",{name:/头条/}).click();
  await input.fill("三个渠道都重写第一段");
  await button("打回调整").click();
  await wait("已生成 3 份新版", "success");
  assert.deepEqual(batchRequests.map(p=>[p.id,p.version,p.instruction]),[
    ["batch-tt",2,"三个渠道都重写第一段"],["batch-x",5,"三个渠道都重写第一段"],["batch-xhs",3,"三个渠道都重写第一段"],
  ]);
  await page.locator(".revision-batch").getByText("小红书：已生成 v4").waitFor();
  await page.getByRole("checkbox",{name:/同时调整已有的平台稿/}).uncheck();
  await input.fill("只调整当前稿");
  await button("打回调整").click();
  await wait("已生成 v4", "success");
  assert.equal(batchRequests.length,4);
  assert.equal(batchRequests.at(-1).id,"batch-tt");
  console.log("PASS: 立即反馈、防双击、长文滚动可见、失败与断连保留意见、成功显示新版。");
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
