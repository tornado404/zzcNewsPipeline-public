import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { resolveChromeExecutable } from "../src/toutiao-browser.mjs";
import { createWorkbench } from "../src/api.mjs";
import { createXhsPublisher } from "../src/xhs-publisher.mjs";
import { xhsCreatorOrigin } from "../src/xhs-content.mjs";

// This proof is provided by the mocked platform, never by a production selector.
async function fixtureProof(page, { timeout }) {
  return page.waitForFunction(() => {
    const form = window.fixtureFresh;
    if (form) return { form, isCurrent: () => window.fixtureFresh === form };
  }, undefined, { timeout });
}

const executablePath = resolveChromeExecutable();
const skipBrowser = !executablePath && "浏览器测试未启用或缺少专用 Chrome";

const landing = `<!doctype html><meta charset=utf-8><button id="tab">上传图文</button>
<form id="panel" hidden>
  <input id="upload" type="file" accept="image/png,image/jpeg">
  <div class="img-preview-area"></div>
  <section><input id="title" placeholder="填写标题" maxlength="20">
    <div class="tiptap" contenteditable="true"></div>
    <button id="submit" type="button">发布</button>
  </section>
</form>
<style>.pr, .tiptap { min-height: 18px; white-space: pre-wrap; }</style>
<script>
const panel = document.querySelector("#panel");
const files = [];
document.querySelector("#tab").onclick = () => { panel.hidden = false; window.fixtureFresh = panel; };
document.querySelector("#upload").onchange = e => {
  files.push(e.target.files[0].name);
  const item = document.createElement("div");
  item.className = "pr";
  item.textContent = files.at(-1);
  document.querySelector(".img-preview-area").append(item);
  document.querySelector("section").hidden = false;
};
document.querySelector(".tiptap").onpaste = e => {
  e.preventDefault();
  e.currentTarget.textContent = e.clipboardData.getData("text/plain");
};
document.querySelector("#submit").onclick = () => fetch("/submit",{method:"POST"});
</script>`;

test("workbench selects Xiaohongshu, fills an isolated creator tab, never submits, and shows the manual note link", {
  skip: skipBrowser,
  timeout: 45000,
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"zzc-xhs-browser-"));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const browser = await chromium.launch({headless:true, executablePath});
  t.after(() => browser.close());
  const context = await browser.newContext({serviceWorkers:"block"});
  const adapter = createXhsPublisher(async()=>context, {timeout:2000, verifyFreshComposer:fixtureProof});
  const png = (w,h) => PNG.sync.write(new PNG({width:w,height:h}));
  const id = randomUUID(), title = "社区图书馆还能借工具";
  const paragraphs = ["可以借卷尺。","还工具时清点配件。","#社区生活"];
  const app = createWorkbench({
    root,
    creative: {
      createAngles: () => ["社区", "教学", "工具"],
      createDraft: ({channel}) => {
        assert.equal(channel, "xiaohongshu");
        return {title,paragraphs,image:png(12,16),imageType:"image/png",illustrations:[
          {after:1,brief:"图二",image:png(9,12),imageType:"image/png",imageText:""},
          {after:2,brief:"图三",image:png(15,20),imageType:"image/png",imageText:""},
        ]};
      },
    },
    xhsPublisher: {...adapter,browserConnection:()=>({configured:true, autofillAvailable:true})},
  });
  await app.capture({id,excerpts:[{title:"社区",url:"https://example.com",text:"能借卷尺",note:"",capturedAt:new Date().toISOString()}]});
  const submissions=[];
  let creatorMode = "normal";
  await context.route("**/*", async route => {
    const request=route.request(), url=new URL(request.url());
    if(url.origin==="http://localhost" && url.pathname.startsWith("/news/")) {
      if(url.pathname==="/news/api") {
        const {action,payload}=request.postDataJSON();
        try {return await route.fulfill({json:await app.dispatch(action,payload)});}
        catch(error){return route.fulfill({status:400,json:{error:error.message}});}
      }
      const filename=url.pathname.slice("/news/".length) || "index.html";
      if (!["index.html","app.js","channel-editor.js", "revision-batch.js", "platform-editorial.js","publish-picker.js","review.js","style.css"].includes(filename)) return route.abort();
      const body=await fs.readFile(new URL("../dsh/"+filename,import.meta.url));
      return route.fulfill({body,contentType:{"html":"text/html","js":"text/javascript","css":"text/css"}[filename.split(".").at(-1)]});
    }
    if(url.origin===xhsCreatorOrigin && url.pathname==="/publish/publish") {
      const fixture=creatorMode==="login" ? '<input type="tel">' : creatorMode==="preexisting"
        ? landing.replace('placeholder="填写标题"','placeholder="填写标题" value="已有内容"')
        : landing;
      return route.fulfill({contentType:"text/html; charset=UTF-8",body:fixture});
    }
    if(url.origin===xhsCreatorOrigin && request.method()==="POST") submissions.push(url.pathname);
    return route.abort();
  });
  const workbench=await context.newPage();
  workbench.on("dialog", dialog=>dialog.accept());
  await workbench.goto("http://localhost/news/?article="+id);
  await workbench.getByLabel("发布渠道").selectOption("xiaohongshu");
  await workbench.getByRole("button",{name:"社区",exact:true}).click();
  await workbench.getByText("标题 "+title.length+"/20",{exact:false}).waitFor();
  const download = workbench.waitForEvent("download");
  await workbench.getByRole("button",{name:"下载轮播图 2"}).click();
  assert.equal((await download).suggestedFilename(),"xhs-v1-02.png");
  await workbench.getByRole("button",{name:"填写小红书草稿，不发布"}).click();
  await workbench.getByText("已填写标题、正文并核对 3 张图片预览", {exact:false}).waitFor();
  assert.equal(context.pages().length,2);
  const creator=context.pages().find(page=>page!==workbench);
  assert.equal(await creator.locator("#title").inputValue(),title);
  assert.equal(await creator.locator(".tiptap").innerText(),paragraphs.join("\n\n"));
  assert.deepEqual(await creator.locator(".img-preview-area .pr").allTextContents(), ["illustration.png","inline-1.png","inline-2.png"]);
  assert.deepEqual(submissions,[]);
  await workbench.getByLabel("发布后可记录网页笔记链接").fill("https://www.xiaohongshu.com/explore/0123456789abcdef01234567");
  await workbench.getByRole("button",{name:"记录人工发布"}).click();
  await workbench.getByText("人工已发布 · 未核实",{exact:false}).first().waitFor();
  assert.equal(await workbench.getByRole("link",{name:"打开人工记录的小红书笔记"}).getAttribute("href"),
    "https://www.xiaohongshu.com/explore/0123456789abcdef01234567");
  assert.deepEqual(submissions,[]);

  creatorMode="login";
  const imagePath=path.join(root,"fixture.png");
  await fs.writeFile(imagePath,png(12,16));
  const input={title,paragraphs,imagePath,prepareOnly:true,confirm:true,version:1,
    onFirstUpload:()=>assert.fail("existing drafts must not be modified")};
  assert.equal((await adapter.publish(input)).status,"needs_login");
  creatorMode="preexisting";
  assert.equal((await adapter.publish(input)).status,"needs_attention");
  assert.equal(await context.pages().at(-1).locator("#title").inputValue(),"已有内容");
  assert.deepEqual(submissions,[]);
});

test("XHS autofill leaves the draft image untouched if the editor navigates away while awaiting controls", {
  skip: skipBrowser,
  timeout: 20000,
}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-xhs-redirect-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const alternatePage = "https://unrelated.example/upload";
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === xhsCreatorOrigin && url.pathname === "/publish/publish") {
      return route.fulfill({ contentType: "text/html; charset=UTF-8",
        body: `<button onclick="setTimeout(() => location.href='${alternatePage}', 200)">上传图文</button>` });
    }
    if (url.href === alternatePage)
      return route.fulfill({ contentType: "text/html", body: '<input type="file" accept="image/png">' });
    return route.abort();
  });
  const imagePath = path.join(root, "fixture.png");
  await fs.writeFile(imagePath, PNG.sync.write(new PNG({ width: 12, height: 16 })));
  const adapter = createXhsPublisher(async () => context, { timeout: 1800, verifyFreshComposer:fixtureProof });
  const result = await adapter.publish({ title: "草稿", paragraphs: ["正文"], imagePath, prepareOnly:true, confirm:true, version:1,
    onFirstUpload:()=>assert.fail("redirected forms must not be modified") });
  const [page] = context.pages();
  assert.equal(page.url(), alternatePage);
  assert.equal(result.status, "needs_attention");
  assert.equal(await page.locator('input[type="file"]').evaluate(input => input.files.length), 0);
});
