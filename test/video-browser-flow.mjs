// Run after npm run release. Consume packaged extension, not source files.
// All browser pages except the workbench are fixture responses.
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { chromium } from "playwright-core";
import { apply } from "../dsh/workbench.mjs";
import { chromePath } from "./chrome-path.mjs";

// Resolve the browser via the shared opt-in guard before opening any local resources.
const executablePath = await chromePath();
const root = await mkdtemp(path.join(os.tmpdir(),"zzc-video-browser-"));
process.env.ZZC_DATA_DIR = path.join(root,"data");
const {version} = JSON.parse(await readFile(new URL("../package.json",import.meta.url)));
const extension = path.resolve("out","zzc-news-"+version,"extension");
await readFile(path.join(extension,"x-video-extract.js"));

const server = http.createServer((req,res)=>handler(req,res));
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const origin = "http://127.0.0.1:"+server.address().port;
let handler, chrome;
try {
  apply({newsCreative:{createAngles(){throw Error("unexpected text or live model call");}},
    connection:{admit:()=>({})},webServer:{getOrigin:()=>origin,register:x=>{handler=x.handler;},tapIndex(){}},on(){}});
  chrome = await chromium.launchPersistentContext(path.join(root,"profile"),{
    executablePath,headless:true,
    args:["--disable-extensions-except="+extension,"--load-extension="+extension],
  });
  const worker = chrome.serviceWorkers()[0] || await chrome.waitForEvent("serviceworker");
  const workbench = await chrome.newPage();
  await workbench.goto(origin+"/news/");
  const source = await chrome.newPage();
  const reply = '<article data-testid="tweet"><a href="/tester/status/777"><time>now</time></a><span data-testid="User-Name">@tester</span><p data-testid="tweetText">评论样本内容</p><div data-testid="videoComponent"><div data-testid="videoPlayer"></div></div></article>';
  const ad = '<article data-testid="tweet"><a href="/ad/status/999"><time>now</time></a><p data-testid="tweetText">不应混入的广告</p><div data-testid="promotedIndicator"></div></article>';
  const fixture = (withReplies) => '<meta charset="utf-8"><title>Fixture / X</title><main data-testid="primaryColumn"><article data-testid="tweet"><a href="/fixture/status/123"><time>now</time></a><span data-testid="User-Name">@fixture</span><p data-testid="tweetText">可核对的原帖正文</p><div data-testid="card.wrapper"><a href="https://youtu.be/17N1DfNdus0">外部视频卡片</a></div></article>'+ad+(withReplies ? reply : '')+'</main>';
  await source.route("**/*",route=>route.fulfill({contentType:"text/html",body:fixture(true)}));
  await source.goto("https://x.com/fixture/status/123");
  const sourceId = await worker.evaluate(async()=> (await chrome.tabs.query({url:"https://x.com/*"}))[0].id);
  const panel = await chrome.newPage();
  await panel.goto("chrome-extension://"+new URL(worker.url()).host+"/sidepanel.html?source="+sourceId);
  await workbench.click("#pairExtension");
  await workbench.locator("#pairDialog[open] #pairCode").filter({hasText:/^[a-f0-9]{32}$/}).waitFor();
  await panel.fill("#origin",origin);
  await panel.fill("#code",await workbench.innerText("#pairCode"));
  await panel.click("#pair");
  await panel.locator('#connection[data-state="online"]').waitFor();
  await workbench.click("#closePair");
  await panel.click("#captureVideo");
  await panel.locator("#message").filter({hasText:"未核实评论归属"}).waitFor();
  await panel.click("#videoTask a");
  await workbench.getByText("X 讨论上下文",{exact:true}).waitFor();
  await workbench.getByText("未核实评论归属，未保存评论样本，不代表没有评论。",{exact:true}).waitFor();
  assert.equal(await workbench.locator(".video-source input[type=url]").inputValue(),"https://www.youtube.com/watch?v=17N1DfNdus0");
  assert.equal(await workbench.getByText("评论样本内容",{exact:true}).count(),0);
  console.log("Packaged Chrome extension → paired workbench: YouTube source and unverified replies kept separate (no media download or live model call).");
} finally {
  await chrome?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(root,{force:true,recursive:true});
}
