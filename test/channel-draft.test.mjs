import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { createWorkbench } from "../src/api.mjs";

test("independent working copy persists through restart, rejects stale writers and blocks publishing until finalized", async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-channel-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const creative={
    createAngles:()=>["社区","教学","工具"],
    createDraft:({channel})=>({title:channel==="xiaohongshu"?"小红书初稿":"头条初稿", paragraphs:["第一段","第二段"],
      image:PNG.sync.write(new PNG({width:8,height:9})),imageType:"image/png",
      illustrations:[{after:1,brief:"配图",imageText:"",imageType:"image/png",image:PNG.sync.write(new PNG({width:9,height:12}))}]}),
  };
  const xhsPublisher={supportsIllustrations:true,publish:()=>assert.fail("must not publish")};
  let app=createWorkbench({root,creative,xhsPublisher});
  const id=randomUUID();
  await app.capture({id,excerpts:[{url:"https://example.com",title:"社区",text:"社区素材",note:"",capturedAt:new Date().toISOString()}]});
  for(let i=0;i<100&&(await app.dispatch("get",{id})).status!=="choose_angle";i++)await new Promise(r=>setTimeout(r,20));
  await app.dispatch("generate",{id,channel:"toutiao",angleIndex:0,style:"科普解读"});
  const h=await app.dispatch("other_channel",{id,version:1,targetChannel:"xiaohongshu"});
  const working={id:h.id,version:1,revision:null,title:"小红书新版",paragraphs:["看[作者](https://example.com)","第二段"],placements:[{id:"inline-1",after:2}]};
  const saved=await app.dispatch("save_channel_draft",working);
  assert.equal(saved.preview.paragraphs[0],"看作者");
  app=createWorkbench({root,creative,xhsPublisher});
  assert.equal((await app.dispatch("get",{id:h.id})).workingDraft.title,working.title);
  assert.equal((await app.dispatch("get",{id})).workingDraft,undefined);
  assert.equal((await app.dispatch("get",{id})).versions[0].title,"头条初稿");
  await assert.rejects(app.dispatch("save_channel_draft",working),/另一页面/);
  await assert.rejects(app.dispatch("prepare_publish",{id:h.id,version:1,confirm:true}),/未定稿/);
  const done=await app.dispatch("finalize_channel_draft",{id:h.id,version:1,revision:saved.revision});
  assert.equal(done.workingDraft,undefined);
  assert.deepEqual(done.versions.map(v=>v.title),["小红书初稿","小红书新版"]);
  assert.equal(done.versions[1].illustrations[0].after,2);
  assert.equal(done.xhsNote.body,"看作者\n\n第二段");
  assert.equal((await app.dispatch("image",{id:h.id,version:1,imageId:"inline-1"})).dataUrl,
    (await app.dispatch("image",{id:h.id,version:2,imageId:"inline-1"})).dataUrl);
});
