import {randomUUID} from "node:crypto";
import {promises as fs} from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import test from "node:test";
import {PNG} from "pngjs";
import {createWorkbench} from "../src/api.mjs";
import {familyAngle} from "../src/shared-angle.mjs";
import {publicationPlan} from "../dsh/publish-picker.js";

const image=PNG.sync.write(new PNG({width:9,height:9}));
test("start on Xiaohongshu, all three styles share one locked angle, and retry cannot change it",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-shared-angle-"));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const calls=[];
  let abortX=true;
  const app=createWorkbench({root,creative:{
    createAngles:()=>["从投入成本切入","从读者的矛盾切入","从产品功能切入"],
    createDraft:({angle,channel,editorial})=>{
      calls.push({angle,channel,prompt:editorial.writing,skills:editorial.skillIds});
      if(channel==="x" && abortX)throw Error("模拟英文路由暂不可用");
      return channel==="x"?{title:"A practical idea",paragraphs:["A concrete example helps readers decide."],imageText:"",image,imageType:"image/png"}:
        {title:channel==="xiaohongshu"?"我怎么选":"怎么在预算内做选择",paragraphs:["先看真正的取舍。"],image,imageType:"image/png"};
    },
  }});
  const id=randomUUID(), selected="从读者的矛盾切入";
  await app.capture({id,excerpts:[{url:"https://example.org",title:"合成素材",text:"不同选择的成本",note:"",capturedAt:new Date().toISOString()}]});
  for(let i=0;i<100&&(await app.dispatch("get",{id})).status!=="choose_angle";i++)await new Promise(r=>setTimeout(r,15));
  const h=await app.dispatch("generate",{id,angleIndex:1,style:"科普解读",channel:"xiaohongshu",illustrationCount:0});
  assert.deepEqual(h.sharedAngle,{id,text:selected});
  const t0=await app.dispatch("other_channel",{id,version:1,targetChannel:"toutiao"});
  assert.deepEqual(t0.sharedAngle,h.sharedAngle);
  const x=await app.dispatch("other_channel",{id,version:1,targetChannel:"x"});
  assert.equal(x.status,"choose_angle");
  assert.deepEqual(x.angles,[selected]);
  // Simulate an old client record retaining the original angle candidates.
  const fp=path.join(root,"articles",x.id,"article.json");
  const legacy=JSON.parse(await fs.readFile(fp,"utf8"));
  legacy.angles=[selected,"另一个不相关的题目"];
  await fs.writeFile(fp,JSON.stringify(legacy));
  await assert.rejects(app.dispatch("generate",{id:x.id,angleIndex:1,style:"科普解读",channel:"x"}),/共享选题角度/);
  abortX=false;
  const done=await app.dispatch("generate",{id:x.id,angleIndex:0,style:"科普解读",channel:"x"});
  assert.deepEqual(done.sharedAngle,h.sharedAngle);
  assert.equal(done.versions[0].title,"A practical idea");
  const before=calls.length;
  assert.equal((await app.dispatch("other_channel",{id:t0.id,version:1,targetChannel:"x"})).id,x.id);
  assert.equal(calls.length,before);
  const changed=await app.dispatch("revise",{id:done.id,version:1,instruction:"换一种开场风格"});
  assert.deepEqual(changed.versions[1].sharedAngle,h.sharedAngle);
  assert.deepEqual([...new Set(calls.map(c=>c.angle))],[selected]);
  assert.equal(new Set(calls.map(c=>c.prompt)).size,3);
  const {articles}=await app.dispatch("list");
  assert.equal(articles.length,3);
  const plan=publicationPlan(articles.find(a=>a.id===x.id),articles,{});
  assert.ok(plan.every(p=>p.article?.sharedAngle.text===selected));
});
test("legacy sibling angles follow the originating committed choice",()=>{
  const origin={id:"a",createdAt:"2026-01-01",angles:["原题"],angleIndex:0,versions:[{version:1}]};
  const exportCopy={id:"b",createdAt:"2026-01-02",angles:["旧副本的不同字段"],angleIndex:0,versions:[{version:1}]};
  assert.deepEqual(familyAngle([exportCopy,origin]),{id:"a",text:"原题"});
});
