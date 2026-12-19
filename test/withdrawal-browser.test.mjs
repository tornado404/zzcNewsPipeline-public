import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { resolveChromeExecutable } from "../src/toutiao-browser.mjs";
import { createXPublisher } from "../src/x-publisher.mjs";

const chrome = resolveChromeExecutable();
const options = { skip: !chrome && "浏览器测试未启用或缺少专用 Chrome", timeout: 30000 };

test("X uses only the Article edit/unpublish confirmation and verifies the exact saved draft", options, async t => {
  const browser = await chromium.launch({headless:true,executablePath:chrome});
  t.after(() => browser.close());
  const ctx = await browser.newContext({serviceWorkers:"block"});
  let account = "owner", hidden = false, calls = [], checkpoints = [];
  const publicUrl = "https://x.com/i/article/111";
  const compose = "https://x.com/compose/articles";
  await ctx.route("**/*", async route => {
    const url=route.request().url();
    const sidebar = '<a data-testid="AppTabBar_Profile_Link" href="/'+account+'">Profile</a>';
    if (route.request().method() === "POST") {
      assert.deepEqual(checkpoints, ["edit", "confirm"]);
      calls.push(new URL(url).pathname);
      if (url === "https://x.com/mock-unpublish") hidden = true;
      return route.fulfill({body:"ok"});
    }
    let body;
    if (url === publicUrl) {
      body = hidden ? "<main><p>This article is unavailable</p></main>" : `<main>
        <div data-testid="twitterArticleReadView"><div data-testid="User-Name"><a href="/owner">Owner</a></div>
        <h1>Exact Article</h1><button onclick="this.nextElementSibling.hidden=false" aria-label="More">…</button>
        <div role="menu" hidden><button role="menuitem" onclick="document.querySelector('dialog').showModal()">Edit Article</button>
        <button role="menuitem" onclick="fetch('/mock-delete',{method:'POST'})">Delete</button></div></div></main>
        <dialog><p>This will unpublish your article.</p><button onclick="fetch('/mock-unpublish',{method:'POST'}).then(()=>location.reload())">Confirm</button></dialog>`;
    } else if (url === compose + "/edit/222") {
      body = '<main><textarea maxlength="100">Exact Article</textarea><button>Publish</button></main>';
    } else if (url === compose) body = "<main></main>";
    else return route.abort();
    return route.fulfill({contentType:"text/html",body:sidebar+body});
  });
  const adapter = createXPublisher(async()=>ctx);
  const input={platformId:"111",account:"@owner",version:{title:"Exact Article"},
    article:{receipt:{draftId:"222",url:publicUrl}},onAction:async phase=>{checkpoints.push(phase);}};
  await assert.rejects(adapter.withdraw({...input,platformId:"123"}),/不匹配/);
  await assert.rejects(adapter.withdraw({...input,article:{receipt:{...input.article.receipt,
    url:"https://x.com/owner/status/111"}}}),/不匹配/);
  account = "someone";
  await assert.rejects(adapter.withdraw(input),/账号已变化/);
  account = "owner";
  await assert.rejects(adapter.withdraw({...input,version:{title:"Different title"}}),/标题吻合/);
  assert.deepEqual(calls,[]);
  const result = await adapter.withdraw(input);
  assert.equal(result.status,"withdrawn");
  assert.equal(result.platformId,"111");
  assert.equal((await adapter.reconcileWithdrawal(input)).status,"withdrawn");
  assert.equal((await adapter.reconcileWithdrawal({...input,version:{title:"Different title"}})).status,"uncertain");
  assert.deepEqual(calls,["/mock-unpublish"]);
  assert.deepEqual(checkpoints, ["edit", "confirm"]);
});
