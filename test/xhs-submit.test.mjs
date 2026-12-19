import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { PNG } from "pngjs";
import {createWorkbench} from "../src/api.mjs";
import {createEgoXhsPublisher} from "../src/xhs-ego.mjs";
const cover=PNG.sync.write(new PNG({width:10,height:10}));

async function fixture(t, dispatch){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-xhs-submit-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const id=randomUUID(),anchor={key:"e".repeat(32),count:1};
  const xhsPublisher={supportsIllustrations:true,
    browserConnection:()=>({configured:true,autofillAvailable:true,submitAvailable:true}),
    publish:async input=>{assert.equal(input.prepareOnly,true);await input.onFirstUpload();return {status:"preview",prepared:true,anchor};},
    submitPrepared:input=>dispatch(input,()=>fs.readFile(path.join(root,"articles",id,"article.json"),"utf8").then(JSON.parse)),
  };
  const app=createWorkbench({root,xhsPublisher,creative:{
    createAngles:()=>["共享角度","另一个题目","第三个题目"],
    createDraft:()=>({title:"隔离测试稿",paragraphs:["本地测试无真实发布"],image:cover,imageType:"image/png"}),
  }});
  await app.capture({id,excerpts:[{url:"https://example.net",title:"夹具",text:"测试",note:"",capturedAt:new Date().toISOString()}]});
  for(let i=0;i<100&&(await app.dispatch("get",{id})).status!=="choose_angle";i++)await new Promise(r=>setTimeout(r,15));
  await app.dispatch("generate",{id,version:1,channel:"xiaohongshu",angleIndex:0,style:"技术随笔"});
  const prepare=()=>app.dispatch("prepare_publish",{id,version:1,confirm:true});
  const submit=(attemptId,add={})=>app.dispatch("publish",{id,version:1,attemptId,confirm:true,xhsConfirmed:true,...add});
  return {app,id,anchor,submit,prepare};
}

test("only the acknowledged prepared version submits; checkpoint exists before the simulated click",async t=>{
  let calls=0;
  const f=await fixture(t,async(input,read)=>{
    calls++;
    assert.equal(input.anchor.key,"e".repeat(32));
    await input.onSubmitting();
    assert.equal((await read()).status,"submitting");
    return {status:"submitted",message:"模拟平台已接收"};
  });
  await assert.rejects(f.submit("old"),/只能发布/);
  const draft=await f.prepare();
  assert.equal(calls,0);
  assert.equal(draft.xhsFill.canSubmit,true);
  assert.equal(draft.xhsFill.anchor,undefined);
  assert.equal(draft.receipt.anchor,undefined);
  await assert.rejects(f.submit(draft.xhsFill.id,{xhsConfirmed:false}),/明确确认/);
  await assert.rejects(f.submit("old"),/只能发布/);
  const result=await f.submit(draft.xhsFill.id);
  assert.equal(calls,1);
  assert.equal(result.status,"submitted");
  assert.equal(result.receipt.version,1);
  await assert.rejects(f.submit(draft.xhsFill.id),/不能发布/);
  assert.equal(calls,1);
});
test("an ambiguous response after click blocks repeat submissions",async t=>{
  let calls=0;
  const f=await fixture(t,async input=>{calls++;await input.onSubmitting();throw Error("simulated lost receipt");});
  const a=await f.prepare();
  const result=await f.submit(a.xhsFill.id);
  assert.equal(result.status,"uncertain");
  assert.match(result.error,/不要再次/);
  await assert.rejects(f.submit(a.xhsFill.id),/不能发布/);
  assert.equal(calls,1);
});
test("Ego submit requires dry readback and commits before passing click script",async()=>{
  const calls=[], adapter=createEgoXhsPublisher({binary:()=>"/fixture/ego",
    run:async (_,script)=>{calls.push(script.includes('await page.click(')?"click":"verify");return calls.at(-1)==="click"?"reviewing":"ready";}});
  const params={anchor:{key:"e".repeat(32),count:1},confirm:true,version:1,title:"夹具",paragraphs:["这不是实际发布"],
    onSubmitting:async()=>calls.push("checkpoint")};
  assert.equal((await adapter.submitPrepared(params)).status,"reviewing");
  assert.deepEqual(calls,["verify","checkpoint","click"]);
  await assert.rejects(adapter.submitPrepared({...params,confirm:false}),/已核对/);
  assert.deepEqual(calls,["verify","checkpoint","click"]);
});
