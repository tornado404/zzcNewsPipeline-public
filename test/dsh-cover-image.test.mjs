import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { regenerateCover } from "../src/creative.mjs";

test("cover-only uses the configured DSH image profile and no text-agent subprocess", async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-cover-image-"));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const original={...process.env};
  for(const k of ["DSH_HOME","ZZC_IMAGE_PROFILE","ZZC_IMAGE_MODEL","ZZC_IMAGE_TOOL","ZZC_DSH_BIN","MAGPIE_GATEWAY_KEY"])
    t.after(()=>{if(original[k]===undefined)delete process.env[k];else process.env[k]=original[k];});
  Object.assign(process.env,{DSH_HOME:home,ZZC_IMAGE_PROFILE:"fixture-art",ZZC_IMAGE_MODEL:"mock/cover",
    ZZC_DSH_BIN:"/does-not-exist-no-text-agent",MAGPIE_GATEWAY_KEY:"synthetic-local-only"});
  delete process.env.ZZC_IMAGE_TOOL;
  const png=PNG.sync.write(new PNG({width:12,height:6}));
  const requests=[];
  const server=createServer(async(req,res)=>{
    const parts=[];for await(const part of req)parts.push(part);
    const body=JSON.parse(Buffer.concat(parts));
    requests.push({url:req.url,model:body.model,tools:body.tools});
    const output=body.tools ? [{type:"image_generation_call",result:png.toString("base64")}] :
      [{type:"message",content:[{type:"output_text",text:'{"imageText":""}'}]}];
    res.writeHead(200,{"content-type":"text/event-stream"});
    res.end("data: "+JSON.stringify({type:"response.completed",response:{output}})+"\n\n");
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const profile=path.join(home,"profiles","fixture-art");
  await fs.mkdir(profile,{recursive:true});
  await fs.writeFile(path.join(profile,"cordis.patch.yml"),JSON.stringify([{id:"llm-pi-ai",config:{
    providers:{"magpie-responses":{api:"openai-responses",apiKeyEnv:"MAGPIE_GATEWAY_KEY",
      baseURL:"http://127.0.0.1:"+server.address().port+"/v1",models:[{id:"mock/cover"}]}}
  }}]));
  const phases=[];
  const res=await regenerateCover({title:"首图",paragraphs:["原正文"],observe:x=>phases.push(x)});
  assert.deepEqual(res.image,png);
  assert.deepEqual(phases,[{phase:"generate_image",imageModel:"mock/cover"}]);
  assert.equal(requests.length,2);
  assert.equal(requests.filter(r=>r.tools?.[0].type==="image_generation").length,1);
  assert.ok(requests.every(r=>r.url==="/v1/responses"&&r.model==="mock/cover"));
  process.env.ZZC_IMAGE_MODEL="";
  await assert.rejects(regenerateCover({title:"首图",paragraphs:["原正文"]}),/配置 DSH 生图模型/);
  assert.equal(requests.length,2);
});
