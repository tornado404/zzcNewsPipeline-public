import { checkInlineEdits, dropImageAtConfirmation } from "./inline-fixture.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { fixtureSite } from "./toutiao-fixture.mjs";
import { resolveChromeExecutable } from "../src/toutiao-browser.mjs";

test(
  "Chrome keeps the cover separate and blocks missing, moved, reordered or replaced Toutiao images",
  { skip: !resolveChromeExecutable() && "浏览器测试未启用或缺少专用 Chrome" },
  async (t) => {
    const site = await fixtureSite();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-platform-"));
    process.env.TOUTIAO_BASE_URL = site.url;
    process.env.TOUTIAO_HEADLESS = "1";
    process.env.TOUTIAO_TEST_BROWSER = "1";
    process.env.TOUTIAO_USER_DATA_DIR = path.join(dir, "profile");
    delete process.env.TOUTIAO_CDP_ENDPOINT;
    const adapter = await import("../src/toutiao.mjs");
    t.after(async () => {
      await adapter.closeToutiaoBrowser();
      await site.close();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const imagePath = path.join(dir, "image.png");
    await fs.writeFile(
      imagePath,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ekAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    let checkpoint = 0;
    const input = {
      id: "fixture",
      version: 2,
      title: "两种不同的检索方式",
      paragraphs: ["## 借用工具", "卷尺测量**书架**。", "- 核对部件。\n- 还回原处。"],
      imagePath,
      inlineImages: [],
      dir,
      onSubmitting: () => {
        checkpoint++;
      },
    };
    const draft = await adapter.publish({ ...input, prepareOnly: true });
    assert.equal(draft.prepared, true, draft.message);
    assert.equal(checkpoint, 0);
    assert.equal(site.works.length, 0);
    const ok = await adapter.publish(input);
    assert.equal(ok.status, "reviewing", ok.message);
    assert.equal(ok.account, "验收测试账号");
    assert.equal(site.works[0].title, input.title);
    assert.equal(site.works[0].image, "image.png");
    assert.doesNotMatch(site.works[0].html, /<img\b/i);
    assert.match(site.works[0].html, /<h2.*?>借用工具<\/h2>/);
    assert.match(site.works[0].html, /<(strong|b).*?>书架<\/(strong|b)>/);
    assert.match(site.works[0].html, /<li.*?>核对部件。<\/li>/);
    assert.doesNotMatch(site.works[0].body, /##|\*\*/);
    assert.equal(ok.platformState, "审核中");
    assert.equal(checkpoint, 1);
    const inlineImages=[];
    for (const after of [1,2]) {
      const file=path.join(dir,"figure-"+after+".png");
      const image = new PNG({ width: after + 2, height: 2 });
      image.data.fill(after === 1 ? 128 : 255);
      await fs.writeFile(file, PNG.sync.write(image));
      inlineImages.push({after,imagePath:file});
    }
    const multi={...input,id:"multi",title:"借用工具的两步",inlineImages};
    const result=await adapter.publish({...multi,prepareOnly:true});
    assert.equal(result.prepared,true,result.message);
    const {getToutiaoPage}=await import("../src/toutiao-browser.mjs");
    const {page}=await getToutiaoPage();
    const pictures=page.locator(".ProseMirror img");
    assert.deepEqual(await pictures.evaluateAll(imgs=>imgs.map(i=>i.alt)),["figure-1.png","figure-2.png"]);
    const assertImagesNotSent = async () => {
      const changed = await adapter.publish(multi);
      assert.equal(changed.status, "needs_attention", changed.message);
      assert.match(changed.message, /正文图片/);
      assert.equal(site.works.length, 1);
      assert.equal(checkpoint, 1);
    };
    await checkInlineEdits(pictures, assertImagesNotSent);
    await pictures.first().evaluate(async img => {
      img.dataset.originalSrc = img.src;
      const px = document.createElement("canvas");
      px.width = px.height = 4;
      px.getContext("2d").fillRect(0, 0, 4, 4);
      const replacement = await new Promise(resolve => px.toBlob(resolve, "image/png"));
      img.src = URL.createObjectURL(replacement);
      await img.decode();
    });
    await assertImagesNotSent();
    await pictures.first().evaluate(img => { img.src = img.dataset.originalSrc; return img.decode(); });
    const multiResult=await adapter.publish(multi);
    assert.equal(multiResult.status,"reviewing",multiResult.message);
    assert.match(site.works[1].html,/借用工具[\s\S]*figure-1.png[\s\S]*书架[\s\S]*figure-2.png[\s\S]*核对部件/);
    const duplicate = await adapter.publish(input);
    assert.equal(duplicate.status, "needs_attention");
    assert.equal(checkpoint, 2);
    const mismatch = await adapter.reconcile({
      ...input,
      previousReceipt: { account: "另一账号" },
    });
    assert.equal(mismatch.status, "uncertain");
    assert.equal(site.works.length, 2);

    const late = {
      ...multi, id: "late", title: "确认时检查图片",
      inlineImages: [{ ...inlineImages[0], caption: "图 <A> &amp; B" }, inlineImages[1]],
    };
    const prepared = await adapter.publish({ ...late, prepareOnly: true });
    assert.ok(prepared.prepared, prepared.message);
    await dropImageAtConfirmation(page.locator(".publish-btn-last"));
    const interrupted = await adapter.publish(late);
    assert.equal(interrupted.status, "uncertain");
    assert.match(interrupted.message, /正文图片/);
    assert.equal(site.works.length, 2);
    assert.equal(checkpoint, 3);
  },
);
