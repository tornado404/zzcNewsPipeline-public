import test from "node:test";
import assert from "node:assert/strict";
import {publicationPlan} from "../dsh/publish-picker.js";
import {revisionPlan,reviseBatch} from "../dsh/revision-batch.js";

const t={id:"t",channel:"toutiao",counterpartId:"x",status:"preview",versions:[{version:2}]};
const x={id:"x",channel:"x",counterpartId:"t",xhsCounterpartId:"h",status:"preview",versions:[{version:5}]};
const h={id:"h",channel:"xiaohongshu",xhsOriginId:"x",status:"preview",versions:[{version:3}]};
test("feedback targets all related platform versions, or only the current one when deselected",()=>{
  const group=publicationPlan(h,[t,x,h],{});
  assert.deepEqual(revisionPlan(group,h,true).map(x=>[x.id,x.base]),[["t",2],["x",5],["h",3]]);
  assert.deepEqual(revisionPlan(group,h,false).map(x=>x.id),["h"]);
});
test("batch runs the same feedback per channel, preserves per-platform image choice, and never duplicates success or uncertainty",async()=>{
  const plan=revisionPlan(publicationPlan(t,[t,x,h],{}),t,true);
  const docs={t,x,h}, calls=[];
  const results=new Map();
  const context={origin:"t",count:4,instruction:"更新开头，保留风格",results,
    request:async (action,p)=>{
      if(action==="get")return docs[p.id];
      assert.equal(action,"revise");
      calls.push(p);
      if(p.id==="x")throw new TypeError("lost connection");
      if(p.id==="h")return {error:"mock XHS unavailable"};
      return {...t,versions:[{version:3}]};
    },
    report(i,kind,text){results.set(i.channel,{kind,text});},
  };
  await reviseBatch(plan,context);
  assert.deepEqual(calls.map(p=>[p.id,p.version,p.illustrationCount,p.instruction]),
    [["t",2,4,context.instruction],["x",5,undefined,context.instruction],["h",3,undefined,context.instruction]]);
  assert.deepEqual([...results.values()].map(x=>x.kind),["done","unknown","failed"]);
  await reviseBatch(plan,context);
  assert.deepEqual(calls.map(p=>p.id),["t","x","h","h"]);
});
test("never overwrites a working copy, a published article, or a newly changed version",async()=>{
  const working={...h,workingDraft:{title:"本地文字"}};
  const posted={...x,status:"published"};
  const plan=revisionPlan(publicationPlan(t,[t,posted,working],{}),t,true);
  const seen=[];
  await reviseBatch(plan,{origin:t.id,instruction:"更新",results:new Map(),request:async action=>{
    assert.equal(action,"get");
    return {...t,versions:[{version:3}]};
  },report:(i,kind)=>seen.push([i.id,kind])});
  assert.deepEqual(seen,[["t","running"],["t","skipped"],["x","skipped"],["h","skipped"]]);
});
