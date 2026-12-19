import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {egoCreatorStep} from "../src/xhs-ego-page.mjs";

const driver = process.env.ZZC_TEST_PLAYWRIGHT_ENTRY;
const {firefox} = await import(driver ? pathToFileURL(driver).href : "playwright-core");
const executablePath = process.env.ZZC_TEST_FIREFOX;
if (!executablePath) throw Error("只允许使用离线 Firefox 测试");
const browser = await firefox.launch({executablePath,headless:true});
try {
  const page = await browser.newPage();
  const origin = "https://creator.xiaohongshu.com";
  const url = origin + "/publish/publish?target=image";
  await page.route("**/*", route => route.request().url() !== url ? route.abort() : route.fulfill({
    contentType:"text/html",
    body:`<!doctype html><meta charset="utf-8">
    <header><span>发布笔记</span> <span>笔记管理</span></header>
    <div class="header-tabs"><div class="creator-tab">上传图文</div></div>
    <main><p>上传图片，或写文字生成图片</p>
    <input class="upload-input" type="file" accept=".png,.jpeg" multiple></main>
    <script>
    window.uploads=[];
    window.submits=0;
    document.querySelector("input").addEventListener("change", e=>{
      window.uploads=Array.from(e.target.files).map(f=>f.name);
      document.querySelector(".header-tabs").remove();
      document.querySelector("main").innerHTML='<div class="img-preview-area">' + uploads.map(n=>'<div class="pr">'+n+'</div>').join('') +
        '</div><input placeholder="添加标题"><div contenteditable="true" class="tiptap"> </div><button>发布</button>';
      document.querySelector("button").onclick=()=>window.submits++;
    });
    </script>`
  }));
  const args={key:"f".repeat(32),count:2,title:"模拟标题",body:"第一段\n\n第二段"};
  const step=action=>page.evaluate(egoCreatorStep,{...args,action});
  await page.goto(url);
  assert.equal(await step("account"),"signed_in");
  assert.equal(await step("preflight"),"ready");
  await page.reload();
  assert.equal(await step("arm"),"blocked","fresh-looking replacement document cannot be armed");
  assert.equal(await step("preflight"),"ready");
  assert.equal(await step("arm"),"ready");
  await page.locator('[data-zzc-xhs-upload]').setInputFiles([
    {name:"cover.png",mimeType:"image/png",buffer:Buffer.from("cover")},
    {name:"section.jpeg",mimeType:"image/jpeg",buffer:Buffer.from("section")},
  ]);
  assert.equal(await step("fill"),"entered");
  assert.equal(await step("verify"),"filled");
  assert.deepEqual(await page.evaluate(()=>uploads),["cover.png","section.jpeg"]);
  assert.equal(await page.evaluate(()=>submits),0);
  assert.equal(await step("preflight"),"blocked");
  assert.equal(await step("fill"),"blocked");
  await page.locator(".pr").first().evaluate(el=>el.replaceWith(el.cloneNode(true)));
  assert.equal(await step("verify"),"blocked","a replaced preview must not pass verification");
  console.log("PASS: same-document guard, fresh-page check, upload order, exact text readback, replacement guard, zero submits");
} finally { await browser.close(); }
