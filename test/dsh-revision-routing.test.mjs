import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { PNG } from "pngjs";
import { readDshFinal } from "../src/dsh-runner.mjs";
import { isCoverOnly } from "../src/cover-revision.mjs";
import { createWorkbench } from "../src/api.mjs";

const session={type:"session",sessionId:"session-1"};
const final={type:"final",sessionId:"session-1",reason:{kind:"completed"},text:"{\"keepImage\":true}"};
const jsonl=(...x)=>x.map(a=>JSON.stringify(a)).join("\n");
test("DSH revision reads only the completed output of the pinned session",()=>{
  assert.deepEqual(readDshFinal(jsonl(session,{type:"message",text:"not final"},final)),{sessionId:"session-1",text:final.text});
  assert.throws(()=>readDshFinal(jsonl(session,{...final,sessionId:"another"})),/没有可用/);
  assert.throws(()=>readDshFinal(jsonl(session,{...final,reason:{kind:"error"}})),/没有可用/);
  assert.throws(()=>readDshFinal(jsonl(session,final,final)),/还有输出/);
  assert.throws(()=>readDshFinal(jsonl(session)),/没有可用/);
  assert.throws(()=>readDshFinal(jsonl(session,{type:"error"})),/会话失败/);
});
test("only unambiguous cover requests bypass full revision",()=>{
  for(const a of ["重新生成首页图","先帮我重新更新首图","只换封面","重新生成封面，正文和配图不动"])
    assert.equal(isCoverOnly(a),true,a);
  for(const a of ["不要重新生成首页图","重新生成封面，顺便重写正文","保留封面，改正文"])
    assert.equal(isCoverOnly(a),false,a);
});
test("cover-only calls one configured image route, preserves all other content and is replay safe",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-cover-flow-"));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const cover=PNG.sync.write(new PNG({width:8,height:5}));
  const next=PNG.sync.write(new PNG({width:10,height:6}));
  let calls=0, rewrite=0;
  const app=createWorkbench({root,creative:{
    createAngles:()=>["one","two","three"],
    createDraft:({previous})=>{
      if(previous)rewrite++;
      return {title:"首图测试",paragraphs:["原正文","原结论"],sources:["https://example.org"],image:cover,imageType:"image/png",
        illustrations:[{after:1,brief:"配图",imageText:"",imageType:"image/png",image:PNG.sync.write(new PNG({width:4,height:6}))}]};
    },
    regenerateCover:({title,observe})=>{
      calls++;
      assert.equal(title,"首图测试");
      observe({phase:"generate_image",imageModel:"configured-test"});
      return {image:next,imageType:"image/png",imageText:""};
    },
  }});
  const id=randomUUID();
  await app.capture({id,excerpts:[{url:"https://example.org",title:"首图",text:"假的文本样本",note:"",capturedAt:new Date().toISOString()}]});
  for(let i=0;i<100&&(await app.dispatch("get",{id})).status!=="choose_angle";i++)await new Promise(r=>setTimeout(r,15));
  const old=await app.dispatch("generate",{id,angleIndex:0,channel:"toutiao",style:"科普解读"});
  const p={id,version:1,requestId:randomUUID(),instruction:"重新生成首页图"};
  const newArticle=await app.dispatch("revise",p);
  assert.equal(newArticle.status,"preview");
  assert.equal(newArticle.versions[1].version,2);
  assert.equal(newArticle.revisionRun.imageModel,"configured-test");
  assert.deepEqual(newArticle.versions[1].paragraphs,old.versions[0].paragraphs);
  assert.deepEqual(newArticle.versions[1].sources,old.versions[0].sources);
  assert.deepEqual(newArticle.versions[1].illustrations,old.versions[0].illustrations);
  const c=await app.dispatch("compare",{id,base:1,version:2});
  assert.equal(c.imageChanged,true);
  assert.equal((await app.dispatch("revise",p)).versions.length,2);
  assert.equal(calls,1);assert.equal(rewrite,0);
});
