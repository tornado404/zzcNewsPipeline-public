import test from "node:test";
import assert from "node:assert/strict";
import {publicationPlan,publishPlatforms} from "../dsh/publish-picker.js";
const v = version => ({version,title:"标题"});
const t = {id:"t",channel:"toutiao",status:"preview",versions:[v(2)],counterpartId:"x",xhsCounterpartId:"h"};
const x = {id:"x",channel:"x",status:"preview",versions:[v(4)],counterpartId:"t",receipt:{prepared:true,version:4,account:"@test",draftId:"draft"}};
const h = {id:"h",channel:"xiaohongshu",status:"preview",versions:[v(1)],xhsOriginId:"t"};
const c = Object.fromEntries(["toutiao","x","xiaohongshu"].map(k=>[k,{capabilities:{automatic:{publish:true}}}]));

test("uses linked drafts and a verified X receipt; XHS never submits automatically",()=>{
  const p=publicationPlan(h,[t,x,h],c);
  assert.deepEqual(p.map(i=>i.mode),["automatic","automatic","manual"]);
  assert.deepEqual(p[1].payload,{id:"x",version:4,account:"@test",draftId:"draft",confirm:true});
  assert.equal(publicationPlan(t,[t],c)[2].mode,"blocked");
  assert.equal(publicationPlan(t,[t,{...x,receipt:{...x.receipt,version:3}},h],c)[1].mode,"manual");
});

test("sequential progress, no duplicate retry on unknown, no write on manual",async()=>{
  const calls=[],progress=[];
  await publishPlatforms(publicationPlan(t,[t,x,h],c),async (action,p)=>{
    calls.push([action,p.id]);
    if(action==="get") return p.id==="t" ? t : x;
    if(p.id==="t") throw Error("response lost");
    return {status:"reviewing",receipt:{channel:"x",version:4}};
  },(i,kind)=>progress.push([i.channel,kind]));
  assert.deepEqual(calls,[["get","t"],["publish","t"],["get","x"],["publish","x"]]);
  assert.deepEqual(progress.map(p=>p[1]),["running","unknown","running","done","manual"]);
});

test("stale versions skip writes; a bare success response is not a receipt",async()=>{
  const plan=publicationPlan(t,[t,x,h],c);
  const handled=[];
  await publishPlatforms(plan, async(action,p)=>{
    if(action==="get") return p.id==="t" ? {...t,versions:[v(3)]} : x;
    assert.equal(p.id,"x");
    return {status:"published"};
  },(i,kind)=>handled.push([i.channel,kind]));
  assert.deepEqual(handled.filter(p=>p[1]!=="running"),[["toutiao","blocked"],["x","unknown"],["xiaohongshu","manual"]]);
});

test("connected Xiaohongshu uses prepare only and requires a readback receipt",async()=>{
  const hCaps={xiaohongshu:{capabilities:{automatic:{prepare:true,publish:false}}}};
  const item=publicationPlan(h,[h],hCaps).find(i=>i.channel==="xiaohongshu");
  assert.equal(item.mode,"prepare");
  const calls=[], notes=[];
  await publishPlatforms([item], async(action,payload)=>{
    calls.push(action);
    if(action==="get") return h;
    assert.equal(action,"prepare_publish");
    assert.deepEqual(payload,{id:"h",version:1,confirm:true});
    return {status:"preview",receipt:{prepared:true,channel:"xiaohongshu",version:1},xhsFill:{id:"attempt"}};
  },(i,kind,note)=>notes.push([kind,note]));
  assert.deepEqual(calls,["get","prepare_publish"]);
  assert.deepEqual(notes.at(-1),["done","已填写，待人工发布"]);
});
