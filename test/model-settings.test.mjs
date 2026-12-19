import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { createWorkbench } from "../src/api.mjs";
import { regenerateCover } from "../src/creative.mjs";
import { ask } from "../src/dsh-runner.mjs";
import { imageModelRoute, textModelRoute } from "../src/model-settings.mjs";

const TEXT = "txt-synthetic-0123456789";
const ART = "art-synthetic-9876543210";
const text = { role:"text", provider:"Test text provider", protocol:"openai-completions",
  model:"test-text", baseURL:"https://text.example.test/v1", keyAction:"replace", apiKey:TEXT };
const image = { role:"image", provider:"Test image provider", protocol:"openai-responses",
  model:"test-image", baseURL:"https://image.example.test/v1", keyAction:"replace", apiKey:ART };

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "zzc-model-settings-"));
  t.after(() => rm(root, {recursive:true, force:true}));
  return {root, app:createWorkbench({root, analyzeVideo:async()=>{}})};
}

test("model settings independently save, mask, replace and clear keys at the API boundary", async t => {
  const {app, root} = await fixture(t);
  const save = config => app.dispatch("save_model_setting", config);
  assert.equal((await app.dispatch("model_settings")).text.configured, false);
  await save(text);
  const result = await save(image);
  assert.equal(result.text.keyMask, "txt********789");
  assert.equal(result.image.keyMask, "art********210");
  const file = path.join(root, "workbench-models.json");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(result), /synthetic/);
  assert.deepEqual(await app.dispatch("model_settings"), result);
  await assert.rejects(save({...text, keyAction:"keep", baseURL:image.baseURL}), /重新输入密钥/);
  await assert.rejects(save({...text, keyAction:"keep", provider:image.provider}), /重新输入密钥/);
  await assert.rejects(save({...text, keyAction:"keep", protocol:"openai-responses"}), /重新输入密钥/);
  await assert.rejects(save({...image, protocol:"openai-completions"}), /无效/);
  await assert.rejects(save({...text, baseURL:"http://remote.example.test/v1"}), /HTTPS/);
  await assert.rejects(save({...text, baseURL:"https://name:pwd@example.test/v1"}), /凭据/);
  await assert.rejects(save({...text, apiKey:result.text.keyMask}), /完整/);
  await save({...text, model:"test-text-updated", keyAction:"keep"});
  assert.equal((await app.dispatch("model_settings")).text.keyMask, result.text.keyMask);
  const cleared = await save({...text, keyAction:"clear", baseURL:image.baseURL});
  assert.equal(cleared.text.configured, false);
  assert.equal(cleared.text.keyMask, "");
  assert.deepEqual(cleared.image, result.image);
  assert.equal((await readFile(file,"utf8")).includes(TEXT), false);
});

test("cover-only override sends only the independent image key to its configured path", async t => {
  const requests = [];
  const png = PNG.sync.write(new PNG({width:12,height:6}));
  const server = createServer(async (req,res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts));
    requests.push({auth:req.headers.authorization, path:req.url, model:body.model, tools:body.tools, image:body.input[0].content[0].type});
    const output = body.tools ? [{type:"image_generation_call",result:png.toString("base64")}] :
      [{type:"message",content:[{type:"output_text",text:'{"imageText":""}'}]}];
    res.writeHead(200, {"content-type":"text/event-stream"});
    res.end("data: "+JSON.stringify({type:"response.completed",response:{output}})+"\n\n");
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const route = imageModelRoute({...image, key:ART, baseURL:"http://127.0.0.1:"+server.address().port+"/other"});
  const result = await regenerateCover({title:"首图", paragraphs:["正文"], imageOverride:route});
  assert.deepEqual(result.image,png);
  assert.equal(requests.length,2);
  assert.equal(requests[0].tools[0].type,"image_generation");
  assert.equal(requests[1].image,"input_image");
  assert.ok(requests.every(r => r.auth === "Bearer "+ART && r.path === "/other/responses" && r.model === "test-image"));
});

test("DSH native text process reaches the override with scoped skills and only the text master key", {
  skip: !process.env.ZZC_TEST_CUSTOM_DSH,
}, async t => {
  const {root} = await fixture(t);
  const env = {...process.env};
  Object.assign(process.env, {DSH_HOME:root, DSH_TELEMETRY_MODE:"OFF"});
  delete process.env.ZZC_DSH_BIN;
  t.after(()=>{
    for(const k of ["DSH_HOME","DSH_TELEMETRY_MODE","ZZC_DSH_BIN"])
      if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  });
  const requests = [];
  const server = createServer(async (req,res) => {
    let raw = "";
    for await (const part of req) raw += part;
    requests.push({auth:req.headers.authorization, url:req.url, raw});
    res.writeHead(200, {"content-type":"text/event-stream"});
    const chunk = (delta, finish_reason) => "data: "+JSON.stringify({id:"mock", choices:[{index:0,delta,finish_reason}]})+"\n\n";
    res.end(chunk({role:"assistant",content:'{"checked":true}'},null) + chunk({},"stop") + "data: [DONE]\n\n");
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const route = textModelRoute({...text, key:TEXT, baseURL:"http://127.0.0.1:"+server.address().port+"/creative"}, "headless");
  const skill = {name:"fixture-tone", description:"A test style", body:"ZZC_MODEL_STYLE_MARKER"};
  const result = await ask("Respond with JSON object.", root, "read-only", route, {events:true,editorialSkills:[skill]});
  assert.deepEqual(result,{checked:true});
  assert.equal(requests.length,1);
  assert.equal(requests[0].auth,"Bearer "+TEXT);
  assert.equal(requests[0].url,"/creative/chat/completions");
  assert.equal(JSON.parse(requests[0].raw).model,"test-text");
  assert.deepEqual(JSON.parse(requests[0].raw).tools?.map(t=>t.function.name), ["skill"]);
  assert.doesNotMatch(requests[0].raw,/synthetic/);
  assert.match(requests[0].raw,/ZZC_MODEL_STYLE_MARKER/);
  assert.doesNotMatch(await readFile(path.join(root,"text-model.patch.json"),"utf8"), /synthetic/);
});
