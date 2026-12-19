import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm,chmod} from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {createEgoX,runXEgo,sameEgoXDraft,xImageOffsets} from "../src/x-ego.mjs";
import {inspectXEditor} from "../src/x-ego-page.mjs";

const account="@fixture",draftId="123456",cover="https://pbs.twimg.com/media/cover";
const key="https://pbs.twimg.com/media/inline";
const previousReceipt={status:"preview",prepared:true,transport:"ego",account,draftId,cover,inlineKeys:[key],version:1};
const input={title:"One draft",paragraphs:["Paragraph one.","Paragraph two."],inlineImages:[{after:1}],version:1,confirm:true,previousReceipt};

test("strict preview checks same account, draft, title, whitespace semantics and attachment order/offsets",()=>{
  const expected={state:"ready",account,draftId,title:input.title,text:input.paragraphs.join(" "),cover,images:[{key,offset:13}]};
  assert.deepEqual(xImageOffsets(input.paragraphs,input.inlineImages),[13]);
  assert.equal(sameEgoXDraft({...expected,text:input.paragraphs.join("\n\n")},expected),true);
  for(const mismatch of [{draftId:"999"},{account:"@wrong"},{title:"Other"},{text:"Parag raph one. Paragraph two."},
    {cover:""},{images:[]},{images:[{key,offset:0}]},{images:[{key:"blob:https://x.com/abc",offset:13}]}])
    assert.equal(sameEgoXDraft({...expected,...mismatch},expected),false);
});

test("editor does not count in-image toolbar/caption chrome as article text or placement",async()=>{
  const hit={complete:true,naturalWidth:800,currentSrc:"blob:https://x.com/image",src:"blob:https://x.com/image"};
  const blocks=[
    {innerText:"Paragraph one.",querySelector(){},querySelectorAll(){return [];}},
    {innerText:"编辑\n提供字幕（可选）",querySelector(){return hit;},querySelectorAll(){return [hit];}},
    {innerText:"Paragraph two.",querySelector(){},querySelectorAll(){return [];}},
    {innerText:"\n",querySelector(){},querySelectorAll(){return [];},getAttribute(){return "end-0-0";}},
  ];
  const parent={tagName:"DIV",contains:()=>false,querySelectorAll:()=>[],parentElement:{tagName:"MAIN"}};
  const element={querySelector:()=>null,querySelectorAll:s=>s==="img"?[hit]:blocks};
  const document={querySelectorAll(s){
    if(s.includes("Profile_Link"))return [{getAttribute:()=>"/fixture"}];
    if(s.includes("textarea"))return [{parentElement:parent,value:input.title}];
    return [element];
  }};
  const location={origin:"https://x.com",pathname:"/compose/articles/edit/"+draftId};
  const inspect=Function("document","location","return "+inspectXEditor.toString())(document,location);
  const result=await inspect({account,draftId,action:"anchor",offset:26});
  assert.equal(result.state,"ready");
  assert.equal(result.anchor,"end-0-0");
  assert.equal(result.text.trim(),input.paragraphs.join("\n"));
  assert.deepEqual(result.images,[{key:"",offset:13,loaded:true}]);
});

test("draft fills only after durable start and verifies all media; failures identify stage",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"zzc-x-ego-"));
  try{
    const file=path.join(dir,"sample.jpg");
    await writeFile(file,"fixture");
    const actions=[];
    const run=async (_bin,script)=>{
      if(script.includes("检查账号"))return {state:"ready",account};
      actions.push("fill");
      assert.match(script,/input\[type="file"\]\[multiple\]/);
      assert.match(script,/私密预览的配图核对/);
      return {state:"ready",account,draftId,cover,inlineKeys:[key]};
    };
    const adapter=createEgoX({binary:()=>"/bin/true",run});
    const next={...input,previousReceipt:undefined,imagePath:file,inlineImages:[{after:1,imagePath:file}],
      onPrepareStarted:async()=>actions.push("checkpoint")};
    const r=await adapter.prepare(next);
    assert.deepEqual(actions,["checkpoint","fill"]);
    assert.deepEqual(r.inlineKeys,[key]);assert.equal(r.status,"preview");
    const failed=createEgoX({binary:()=>"/bin/true",run:async(_b,s)=>s.includes("检查账号")?
      {state:"ready",account}:{state:"blocked",stage:"第 1 张正文图"}});
    const f=await failed.prepare(next);
    assert.equal(f.status,"needs_attention");assert.match(f.message,/第 1 张正文图/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("Ego publication is opt-in; lost receipt remains uncertain and only clicks after durable checkpoint",async()=>{
  const events=[];
  let preview="blocked",outcome;
  const run=async (_bin,script)=>{
    if(script.includes("核对草稿")){events.push("verify");return {state:preview};}
    events.push("click");
    assert.match(script,/clickConfirmedXPublish/);
    assert.match(script,/article\/"\+platformId/);
    if(outcome)return outcome;
    throw Error("response lost");
  };
  const request={...input,onSubmitting:async receipt=>{events.push("checkpoint");assert.equal(receipt.draftId,draftId);}};
  const disabled=createEgoX({binary:()=>"/bin/true",run,submitEnabled:()=>false});
  await assert.rejects(disabled.submit(request),/未启用/);
  assert.deepEqual(events,[]);
  const enabled=createEgoX({binary:()=>"/bin/true",run,submitEnabled:()=>true});
  assert.equal((await enabled.submit(request)).status,"needs_attention");
  assert.deepEqual(events,["verify"]);
  preview="ready";
  assert.equal((await enabled.submit(request)).status,"uncertain");
  assert.deepEqual(events,["verify","verify","checkpoint","click"]);
  outcome={state:"published",platformId:"888"};
  const released=await enabled.submit(request);
  assert.equal(released.status,"published");
  assert.equal(released.url,"https://x.com/fixture/article/888");
});


test("Ego bridge accepts exactly one marked structured result on the console pipe",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"zzc-x-ego-console-"));
  try{
    const executable=path.join(dir,"fixture");
    await writeFile(executable,'#!/bin/sh\nexec "'+process.execPath+'" --input-type=module -\n');
    await chmod(executable,0o700);
    assert.deepEqual(await runXEgo(executable,'console.log = console.error; reply({state:"ready"});',2500),{state:"ready"});
    await assert.rejects(runXEgo(executable,'reply({state:"one"}); console.log = console.error; reply({state:"two"});',2500),/未返回可核实状态/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
