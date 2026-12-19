import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pinXhsComposer, xhsComposerStep } from "../src/xhs-composer.mjs";
import { createXhsPublisher } from "../src/xhs-publisher.mjs";

test("confirmation and trusted fresh-composer support are required before browser access", async () => {
  const production = createXhsPublisher(() => assert.fail("must not open a browser"));
  await assert.rejects(production.publish({ prepareOnly:true, version:1 }), /明确确认/);
  await assert.rejects(production.publish({ prepareOnly:true, confirm:true }), /明确确认/);
  const result = await production.publish({ prepareOnly:true, version:1, confirm:true });
  assert.equal(result.status, "needs_attention");
  assert.match(result.message, /未填写/);
  assert.equal(production.browserConnection().autofillAvailable, false);
});

function fixture(t) {
  const document = {};
  const location = { origin: "https://creator.xiaohongshu.com", pathname: "/publish/publish" };
  const restore = new Map();
  for (const [name, value] of Object.entries({document, location})) {
    restore.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable:true, value });
  }
  t.after(() => {
    for (const [name, descriptor] of restore)
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
  });
  const controls = {
    upload: { isConnected:true, set files(_) { assert.fail("do not write to an unverified upload input"); } },
    title: { isConnected:true, value:"" },
    body: { isConnected:true, innerText:"" },
    media: { isConnected:true, items:[], querySelectorAll() { return this.items; } },
  };
  const form = { isConnected:true, ownerDocument:document, querySelectorAll(selector) {
    const key = selector.includes('type="file"') ? "upload" : selector.includes("placeholder") ? "title" :
      selector.includes("contenteditable") ? "body" : selector === ".img-preview-area" ? "media" : selector;
    return [controls[key]];
  } };
  let currentForm = form;
  const lease = { form, isCurrent:()=>currentForm===form };
  const pinned = pinXhsComposer(lease, { ...location, route:location.pathname,
    selectors:{ upload:"upload", title:"title", body:"body", media:"media", items:"photo" } });
  const blank = {title:"",body:"",count:0};
  const step = (action, expected=blank) => xhsComposerStep({ pinned, expected, action, value:{} });
  return { controls, lease, location, step, restoreDifferentDraft() { currentForm = {}; } };
}

test("late restoration on the same route blocks the next upload even with an identical blank-looking form", t => {
  const f = fixture(t);
  assert.equal(f.step("check"), true);
  f.restoreDifferentDraft();
  assert.throws(() => f.step("upload"), /原草稿已变化/);
});

test("same-route changes inside the original composer cannot overwrite old text, images, or replacement controls", t => {
  const f = fixture(t);
  assert.equal(f.step("check"), true);
  f.controls.title.value = "已恢复的旧稿";
  assert.throws(() => f.step("upload"), /已有不同文案/);
  f.controls.title.value = "";
  f.controls.media.items.push({});
  assert.throws(() => f.step("upload"), /图片数量已变化/);
  f.controls.media.items.length = 0;
  f.controls.upload = { isConnected:true, set files(_) { assert.fail("do not retarget"); } };
  assert.throws(() => f.step("upload"), /控件已变化/);
});

test("waiting for image previews checks exact progress and remains bound to the original lease", t => {
  const f = fixture(t);
  const expected = {title:"",body:"",count:1};
  assert.equal(f.step("wait", expected), false);
  f.controls.media.items.push({});
  assert.equal(f.step("wait", expected), true);
  f.controls.media.items.push({});
  assert.throws(() => f.step("wait", expected), /图片数量已变化/);
  f.location.pathname = "/other";
  assert.throws(() => f.step("title", expected), /编辑器或原草稿已变化/);
});

test("adapter rechecks the same composer after the durable callback and before the first image mutation", async t => {
  const f = fixture(t);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-xhs-mock-"));
  t.after(() => fs.rm(root, { recursive:true, force:true }));
  const imagePath = path.join(root, "fixture.png");
  await fs.writeFile(imagePath, "fixture image bytes");
  const handle = value => ({ value, async dispose() {},
    async evaluateHandle(fn, args) { return handle(fn(value, args)); } });
  const page = { url:() => f.location.origin + f.location.pathname, async goto() {},
    locator:() => ({ filter:() => ({ first:() => ({ async isVisible() { return false; } }) }) }),
    getByText:() => ({ filter:() => ({ async elementHandle() {
      return { async click() {}, async dispose() {} };
    } }) }),
    async evaluate(fn, { pinned, ...args }) { return fn({ ...args, pinned:pinned.value }); },
  };
  const adapter = createXhsPublisher(async () => ({ newPage:async () => page }),
    { verifyFreshComposer:async () => handle(f.lease) });
  let checkpoint = 0;
  const result = await adapter.publish({ prepareOnly:true, confirm:true, version:1, title:"本次草稿",
    paragraphs:["正文"], imagePath, async onFirstUpload() {
      checkpoint++;
      f.restoreDifferentDraft();
    } });
  assert.equal(checkpoint, 1);
  assert.equal(result.status, "needs_attention");
  assert.match(result.message, /原草稿已变化/);
});
