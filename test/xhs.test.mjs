import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { checkXhsContent, xhsNoteLink } from "../src/xhs-content.mjs";
import { createWorkbench } from "../src/api.mjs";
import { createXhsPublisher } from "../src/xhs-publisher.mjs";

const cover = PNG.sync.write(new PNG({width: 9, height: 12}));
const inline = { after: 1, brief: "解释图", imageText: "", imageType: "image/png",
  image: PNG.sync.write(new PNG({width: 12, height: 16})) };
const draft = { title: "社区图书馆还能借工具", paragraphs: ["居民可以借卷尺。", "还工具时记得清点配件。", "#社区生活"],
  image: cover, imageType: "image/png", illustrations: [inline] };

test("XHS title/body count includes whitespace between paragraphs and emoji, without silent truncation", () => {
  assert.deepEqual(checkXhsContent(draft), {title: draft.title, body: draft.paragraphs.join("\n\n")});
  assert.ok(checkXhsContent({title: "中".repeat(18)+"😀", paragraphs:["文".repeat(998),""]}));
  assert.throws(() => checkXhsContent({title: "中".repeat(19)+"😀", paragraphs:["文"]}), /20/);
  assert.throws(() => checkXhsContent({title: "多\n行", paragraphs:["文"]}), /单行/);
  assert.throws(() => checkXhsContent({title: "标题", paragraphs:["文".repeat(998),"词"]}), /1000/);
  assert.throws(() => xhsNoteLink("https://www.xiaohongshu.com.evil.test/explore/0123456789abcdef01234567"), /网页笔记/);
  assert.throws(() => xhsNoteLink("https://xhslink.com/a/example"), /短链/);
});

test("XHS browser adapter rejects publish before any browser access", async () => {
  const adapter = createXhsPublisher(() => assert.fail("browser must not be called"));
  await assert.rejects(adapter.publish({prepareOnly:false}), /人工确认/);
});

test("XHS counterpart has independent versions and receipts, and only records publication as user-reported", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"zzc-xhs-"));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const id = randomUUID();
  const prepares = [];
  const a = createWorkbench({
    root,
    creative: {
      createAngles: () => ["社区", "教学", "工具"],
      createDraft: options => {
        if (options.channel === "xiaohongshu") assert.deepEqual(options.sourceImages, []);
        return draft;
      },
    },
    xhsPublisher: {
      supportsIllustrations: true,
      publish: async input => {
        prepares.push(input);
        assert.equal(input.prepareOnly, true);
        assert.equal(input.confirm, true);
        await input.onFirstUpload();
        return {status:"preview",prepared:true};
      },
    },
  });
  await a.capture({id, excerpts:[{url:"https://example.com", title:"社区", text:"社区借工具", note:"", capturedAt:new Date().toISOString()}]});
  for (let i=0; i<100 && (await a.dispatch("get",{id})).status!=="choose_angle"; i++)
    await new Promise(resolve=>setTimeout(resolve,20));
  const original = await a.dispatch("generate",{id,channel:"toutiao",angleIndex:0,style:"科普解读"});
  assert.equal(original.status,"preview");
  const sibling = await a.dispatch("other_channel",{id,version:1,targetChannel:"xiaohongshu"});
  const target = {id:sibling.id,version:1};
  assert.equal(sibling.channel,"xiaohongshu");
  assert.equal(sibling.xhsOriginId,id);
  assert.equal((await a.dispatch("other_channel",{id,version:1,targetChannel:"xiaohongshu"})).id,sibling.id);
  await assert.rejects(a.dispatch("publish",{...target,confirm:true}), /人工确认/);
  await assert.rejects(a.dispatch("reconcile",target), /人工确认/);
  await assert.rejects(a.dispatch("prepare_publish", target), /明确确认/);
  await assert.rejects(a.dispatch("prepare_publish", {...target, confirm: "true"}), /明确确认/);
  await assert.rejects(a.dispatch("prepare_publish", {...target, version:0, confirm:true}), /版本/);
  assert.equal(prepares.length, 0);
  const prepared = await a.dispatch("prepare_publish",{...target, confirm:true});
  assert.equal(prepared.status,"preview");
  assert.equal(prepared.receipt.prepared,true);
  assert.equal(prepares[0].inlineImages.length,1);
  assert.match(prepares[0].inlineImages[0].imagePath,/inline-1\.png$/);
  await assert.rejects(a.dispatch("prepare_publish",{...target,confirm:true}), /重复上传/);
  await assert.rejects(a.dispatch("record_xhs_note",{...target,url:"https://example.com",confirm:true}), /网页笔记/);
  await assert.rejects(a.dispatch("record_xhs_note",{...target,url:"https://www.xiaohongshu.com/explore/0123456789abcdef01234567"}), /确认/);
  await a.dispatch("reset_xhs_fill",{...target,confirm:true,attemptId:prepared.xhsFill.id});
  const record = await a.dispatch("record_xhs_note",{...target,confirm:true,url:"https://www.xiaohongshu.com/discovery/item/0123456789abcdef01234567?xsec_token=secret"});
  assert.equal(record.status,"submitted_manually");
  assert.equal(record.receipt.platformId, undefined);
  assert.equal(record.receipt.url,"https://www.xiaohongshu.com/explore/0123456789abcdef01234567");
  assert.equal((await a.dispatch("get",{id})).receipt,undefined);
  await assert.rejects(a.dispatch("withdraw",{...target,confirm:true}),/仅支持在原平台手动撤回/);
});

test("preflight can retry, but a partial or interrupted upload remains blocked across restart and revisions", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"zzc-xhs-checkpoint-"));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const id = randomUUID();
  const filename = path.join(root, "articles", id, "article.json");
  const attempts = [];
  let interrupted, preflightDisk, mode = "preflight";
  const options = {
    root,
    creative: { createAngles: () => ["社区", "教学", "工具"], createDraft: () => draft },
    xhsPublisher: { supportsIllustrations:true, async publish(input) {
      attempts.push(input.version);
      if (mode === "preflight") {
        preflightDisk = JSON.parse(await fs.readFile(filename, "utf8"));
        return {status:"needs_login", message:"未进入编辑器"};
      }
      await input.onFirstUpload();
      interrupted = JSON.parse(await fs.readFile(filename, "utf8"));
      throw Error("模拟上传后丢失响应");
    } },
  };
  const app = createWorkbench(options);
  await app.capture({id,excerpts:[{url:"https://example.com", title:"社区", text:"借工具", note:"", capturedAt:new Date().toISOString()}]});
  for (let i=0; i<100 && (await app.dispatch("get",{id})).status!=="choose_angle"; i++)
    await new Promise(resolve=>setTimeout(resolve,20));
  await app.dispatch("generate",{id,channel:"xiaohongshu",angleIndex:0,style:"科普解读"});
  const fill = {id,version:1,confirm:true};
  const before = await app.dispatch("prepare_publish", fill);
  assert.equal(before.status, "needs_login");
  assert.equal(before.xhsFill, undefined);
  assert.equal(preflightDisk.status, "preparing");
  await fs.writeFile(filename, JSON.stringify(preflightDisk));
  const retryable = await createWorkbench(options).dispatch("get", {id});
  assert.equal(retryable.status, "preview");
  assert.equal(retryable.xhsFill, undefined);
  mode = "partial";
  const partial = await app.dispatch("prepare_publish", fill);
  assert.equal(partial.status, "needs_attention");
  assert.equal(partial.xhsFill.phase, "review_required");
  assert.equal(interrupted.xhsFill.version, 1);
  assert.equal(interrupted.xhsFill.phase, "upload_started");
  assert.deepEqual(attempts,[1,1]);
  // Reconstruct the durable state a killed process would have left on disk.
  await fs.writeFile(filename, JSON.stringify(interrupted));
  const restarted = createWorkbench(options);
  const recovered = await restarted.dispatch("get", {id});
  assert.equal(recovered.xhsFill.id, interrupted.xhsFill.id);
  assert.equal(recovered.xhsFill.phase, "review_required");
  assert.equal(recovered.status, "needs_attention");
  await assert.rejects(restarted.dispatch("prepare_publish", fill), /重复上传/);
  const v2 = await restarted.dispatch("revise",{id,version:1,instruction:"换一个说法"});
  assert.equal(v2.xhsFill.version, 1);
  const v3 = await restarted.dispatch("place_illustrations",{id,version:2,
    placements:[{id:v2.versions.at(-1).illustrations[0].id,after:2}]});
  assert.equal(v3.xhsFill.id, interrupted.xhsFill.id);
  await assert.rejects(restarted.dispatch("prepare_publish",{...fill,version:3}), /重复上传/);
  assert.deepEqual(attempts,[1,1]);
  await assert.rejects(restarted.dispatch("reset_xhs_fill",{...fill,version:3,attemptId:"stale"}), /填写记录/);
  await assert.rejects(restarted.dispatch("reset_xhs_fill",{...fill,version:3,attemptId:interrupted.xhsFill.id,confirm:false}), /标签页/);
  const cleared = await restarted.dispatch("reset_xhs_fill",{...fill,version:3,attemptId:interrupted.xhsFill.id});
  assert.equal(cleared.xhsFill, undefined);
  mode = "preflight";
  await restarted.dispatch("prepare_publish",{...fill,version:3});
  assert.deepEqual(attempts,[1,1,3]);
});
