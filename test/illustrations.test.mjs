import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { PNG } from "pngjs";
import { createWorkbench } from "../src/api.mjs";
import { createDraft } from "../src/creative.mjs";
import { saveIllustrations } from "../src/illustrations.mjs";

const png = width => PNG.sync.write(new PNG({width,height:20}));
const picture = after => ({image: png(40+after),imageType:"image/png",imageText:"",brief:"Chart number "+after,after});
const draft = {title:"How prices change",paragraphs:["One.","Two.","Three."],image:png(50),imageType:"image/png",imageText:"",illustrations:[picture(3),picture(1)]};

async function setup(t, options={}) {
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-inline-"));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const id=randomUUID();
 let current=draft;
 const app=createWorkbench({root,creative:{createAngles:()=>["A","B","C"],createDraft:()=>current},...options});
 await app.capture({id,excerpts:[{url:"https://x.com/example/status/1",title:"Source",text:"Source",note:"",capturedAt:new Date().toISOString(),x:{blocks:[{type:"paragraph",text:"Source"}],replies:[],completion:"settled"}}]});
 const act=(action,payload={})=>app.dispatch(action,{id,...payload});
 await act("angles");
 const generate=(channel="x")=>act("generate",{illustrationCount:2,angleIndex:0,style:"技术随笔",channel});
 return {act,generate,dir:path.join(root,"articles",id),set:value=>current=value};
}

test("X versioned assets, manual reflow, cache keys and receipt invalidation",async t=>{
 let calls=0;
 const {act,dir,generate}=await setup(t,{xPublisher:{supportsIllustrations:true,async publish(input){
  calls++;
  assert.equal(input.prepareOnly,true);
  assert.deepEqual(input.inlineImages.map(x=>x.after),[1,3]);
  for (const x of input.inlineImages) assert.deepEqual(await fs.readFile(x.imagePath),picture(x.after).image);
  return {status:"preview",prepared:true,account:"@test",draftId:"999"};
 }}});
 const a=await generate();
 assert.equal(a.status,"preview",a.error);
 const [first,last]=a.versions[0].illustrations;
 assert.deepEqual([first.after,last.after],[1,3]);
 const read=async version=>(await act("image",{version,imageId:first.id})).dataUrl;
 assert.equal(await read(1),"data:image/png;base64,"+picture(1).image.toString("base64"));
 await assert.rejects(act("image",{version:1,imageId:"../article.json"}),/不存在/);
 await act("prepare_publish",{version:1});
 const placements=[{id:first.id,after:3},{id:last.id,after:2}];
 const b=await act("place_illustrations",{version:1,placements});
 assert.equal(b.receipt,undefined);
 assert.equal(await read(2),await read(1));
 const delta=await act("compare",{base:1,version:2});
 assert.equal(delta.imageChanged,false);
 assert.equal(delta.illustrationsChanged,true);
 assert.equal(calls,1);
 const stored=JSON.parse(await fs.readFile(path.join(dir,"article.json")));
 const v2=path.join(dir,stored.versions[1].assetDir);
 const markdown=await fs.readFile(path.join(v2,"article.md"),"utf8");
 assert.match(markdown,/illustration.png[\s\S]+Two\.[\s\S]+inline-2.png[\s\S]+Three\.[\s\S]+inline-1.png/);
 await assert.rejects(act("place_illustrations",{version:1,placements}),/版本/);
 await assert.rejects(act("publish",{version:2}),/请先填写/);
 await fs.writeFile(path.join(v2,first.file),png(9));
 await assert.rejects(act("prepare_publish",{version:2}),/已变化/);
 assert.equal(calls,1);
});

test("reject incomplete, duplicate or non-English art and preserve the last good version", async t=>{
 const {act,generate,set}=await setup(t,{xPublisher:{publish:assert.fail}});
 await generate();
 for(const [pictures,reason] of [
  [[picture(1)],/数量/],[[picture(0),picture(1)],/段落/],[[picture(1),picture(1)],/段落/],
  [[picture(1),{...picture(1),after:2}],/重复/],[[picture(1),{...picture(2),imageText:"中文"}],/英文/],
  [[picture(1),{...picture(2),image:Buffer.alloc(0)}],/无效/]
 ]){
  set({...draft,illustrations:pictures});
  const a=await act("revise",{version:1,instruction:"test"});
  assert.match(a.error,reason);assert.equal(a.versions.length,1);assert.equal(a.status,"preview");
 }
 await assert.rejects(act("prepare_publish",{version:1}),/不支持正文配图/);
});

test("Agent plans two body images, renders separate files, reuses them without regeneration",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-writer-"));
 const bin=path.join(dir,"dsh"),log=path.join(dir,"log");
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const plans=[{after:1,brief:"A stack of books"},{after:2,brief:"A small shelf"}];
 await fs.writeFile(bin,`#!/usr/bin/env node
 const fs=require("node:fs"),p=fs.readFileSync(0,'utf8');
 fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(p)+"\\n");
 if(process.argv.includes("workspace-write")){
 const images=${JSON.stringify([50,51,52].map(w=>png(w).toString("base64")))};
 const idx=p.includes("A stack of books")?1:p.includes("A small shelf")?2:0;
 fs.writeFileSync("illustration.png",Buffer.from(images[idx],"base64"));
 console.log(JSON.stringify({file:"illustration.png",imageText:""}));
 }else{
 const repeat=p.includes("retain pictures");
 const answer=JSON.stringify({title:"Books and shelves",paragraphs:["Books.","Shelves."],keepImage:repeat,imageBrief:"A library desk",illustrations:${JSON.stringify(plans)}.map((plan,i)=>({...plan,reuseId:repeat?"inline-"+(i+1):undefined}))});
 if(process.argv.includes("--json")){
   console.log(JSON.stringify({type:"session",sessionId:"fixture"}));
   console.log(JSON.stringify({type:"final",sessionId:"fixture",reason:{kind:"completed"},text:answer}));
 }else console.log(answer);
 }`,{mode:0o700});
 for(const [key,value] of Object.entries({ZZC_DSH_BIN:bin,ZZC_IMAGE_TOOL:"local"})){
  const orig=process.env[key];t.after(()=>{if(orig==null)delete process.env[key];else process.env[key]=orig});process.env[key]=value;
 }
 const request={dir,channel:"x",text:"source material",angle:"books",style:"技术随笔"};
 const one=await createDraft(request);
 assert.equal(one.illustrations.length,2);
 const imagePath=path.join(dir,"cover.png");await fs.writeFile(imagePath,one.image);
 const previous={...one,imagePath,illustrations:await saveIllustrations(dir,one.illustrations)};
 const two=await createDraft({...request,previous,instruction:"retain pictures"});
 assert.deepEqual(one.illustrations,two.illustrations);
 const calls=(await fs.readFile(log,"utf8")).trim().split("\n").map(x=>JSON.parse(x));
 assert.equal(calls.length,5);
 assert.match(calls[0],/illustrations/);
 assert.match(calls[1],/5:2/);
 for(const call of calls.slice(2,4)){
  assert.match(call,/16:9/);assert.doesNotMatch(call,/5:2|source material/);
 }
});
