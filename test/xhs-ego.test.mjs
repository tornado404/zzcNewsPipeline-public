import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createEgoXhsPublisher } from "../src/xhs-ego.mjs";

async function fixture(t, states) {
  const dir = await mkdtemp(path.join(tmpdir(), "zzc-xhs-test-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const files = ["cover.png","01.jpg","02.jpg"].map(f => path.join(dir,f));
  await Promise.all(files.map(f => writeFile(f,"fixture")));
  const stages = [];
  const scripts = [];
  const adapter = createEgoXhsPublisher({binary:()=>"/test/ego",run:async (bin,script)=>{
    stages.push("ego"); scripts.push(script); assert.equal(bin,"/test/ego");
    const state=states.shift(); if(state instanceof Error) throw state; return state;
  }});
  const input = {prepareOnly:true,confirm:true,version:3,title:"测试小红书",paragraphs:["第一段","第二段"],
    imagePath:files[0],inlineImages:files.slice(1).map(imagePath=>({imagePath})),
    onFirstUpload:async()=>stages.push("checkpoint"),onSubmitting:async()=>assert.fail("must never submit")};
  return {adapter,input,stages,scripts,files};
}
test("Ego account check stays read-only and distinguishes login and unknown", async t => {
  const {adapter,scripts} = await fixture(t,["signed_in","signed_out",new Error("no IPC")]);
  assert.equal((await adapter.account()).loggedIn,true);
  assert.equal((await adapter.account()).loggedIn,false);
  assert.equal((await adapter.account()).status,"unknown");
  assert.ok(scripts.every(s=>!s.includes("page.setInputFiles")));
});
test("Ego prepares only after a fresh page and durable upload checkpoint, preserving file order", async t => {
  const {adapter,input,stages,scripts,files}=await fixture(t,["ready","filled"]);
  await assert.rejects(adapter.publish({...input,prepareOnly:false}), /人工/);
  await assert.rejects(adapter.publish({...input,confirm:false}), /确认/);
  const result = await adapter.publish(input);
  assert.equal(result.prepared,true);
  assert.deepEqual(stages,["ego","checkpoint","ego"]);
  assert.ok(!scripts[0].includes("page.setInputFiles"));
  assert.ok(scripts[1].includes(JSON.stringify(files)));
  assert.doesNotMatch(scripts[1],/\.submit\(|\.click\(/);
});
test("unverified empty page cannot upload; a lost response after upload is not retried",async t=>{
  const a=await fixture(t,["blocked"]);
  assert.equal((await a.adapter.publish(a.input)).status,"needs_attention");
  assert.deepEqual(a.stages,["ego"]);
  const b=await fixture(t,["ready",new Error("lost response")]);
  const failed=await b.adapter.publish(b.input);
  assert.match(failed.message,/不要重复上传/);
  assert.deepEqual(b.stages,["ego","checkpoint","ego"]);
});
