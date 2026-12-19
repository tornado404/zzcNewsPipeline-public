import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {xhsSubmitPage} from "../src/xhs-submit-page.mjs";
const driver=process.env.ZZC_TEST_PLAYWRIGHT_ENTRY ? await import(pathToFileURL(process.env.ZZC_TEST_PLAYWRIGHT_ENTRY).href) : await import("playwright-core");
const executablePath=process.env.ZZC_TEST_FIREFOX;
if(!executablePath)throw Error("使用离线 Firefox 夹具，不连接日用浏览器");
const browser=await driver.firefox.launch({executablePath,headless:true});
try{
 const p=await browser.newPage();
 const manager="https://creator.xiaohongshu.com/new/note-manager";
 await p.route("**/*",route=>route.request().url()===manager?route.fulfill({contentType:"text/html",body:
  '<meta charset="utf-8"><div class="user-info"><span class="name-box">测试账号</span></div><input placeholder="搜索已发布的笔记">'+
  '<div class="note-card"><span class="note-card__title">授权测试稿</span><div>2026-12-18 23:35</div></div>'
 }):route.abort());
 await p.goto(manager);
 const args={action:"manager_receipt",title:"授权测试稿",account:"测试账号",attemptAt:Date.parse("2026-12-18T15:35:30Z")};
 assert.equal(await p.evaluate(xhsSubmitPage,args),"submitted");
 assert.equal(await p.evaluate(xhsSubmitPage,{...args,account:"另一账号"}),"unknown");
 assert.equal(await p.evaluate(xhsSubmitPage,{...args,attemptAt:args.attemptAt+86400000}),"unknown");
 await p.locator(".note-card").evaluate(e=>e.after(e.cloneNode(true)));
 assert.equal(await p.evaluate(xhsSubmitPage,args),"unknown");
 console.log("PASS: 小红书作品列表只认同账号、精确标题、匹配提交时间的唯一条目");
}finally{await browser.close();}
