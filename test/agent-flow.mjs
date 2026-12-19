// Isolated DSH home. All three model endpoints serve synthetic data on loopback.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { validateRoute, probe } from "../src/text-agents.mjs";
import { apply } from "../dsh/workbench.mjs";
import { chromePath } from "./chrome-path.mjs";

const firefoxPath=process.env.ZZC_TEST_FIREFOX;
const driver=await import(process.env.ZZC_TEST_PLAYWRIGHT_ENTRY ?
  pathToFileURL(process.env.ZZC_TEST_PLAYWRIGHT_ENTRY).href : "playwright-core");
const offlineBrowser=firefoxPath ? driver.firefox : driver.chromium;
const executablePath=firefoxPath || await chromePath();
const home = await mkdtemp(path.join(os.tmpdir(), "zzc-agent-flow-"));
Object.assign(process.env, { DSH_HOME: home, ZZC_CREATIVE_PROFILE: "headless", ZZC_DATA_DIR: path.join(home,"data"),
  ZZC_TOUTIAO_IMAGE_MODE: "diagram", DSH_TELEMETRY_MODE: "OFF", ZZC_TEST_TEXT_KEY: "synthetic-test-only" });
delete process.env.ZZC_DSH_BIN;
const protocols = ["openai-completions", "openai-responses", "anthropic-messages"];
const paths = ["/v1/chat/completions", "/v1/responses", "/v1/messages"];
const model = i => "editor-" + i;
const requests = [];
const servers = [];
async function listen(handler) {
  const s = createServer(handler);
  servers.push(s);
  s.listen(0,"127.0.0.1");
  await once(s,"listening");
  return "http://127.0.0.1:" + s.address().port;
}
async function assertNoCredential(dir) {
  const entries = await readdir(dir,{withFileTypes:true}).catch(e => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  for (const entry of entries) {
    const file = path.join(dir,entry.name);
    if (entry.isDirectory()) await assertNoCredential(file);
    else if (entry.isFile()) assert.equal((await readFile(file)).includes(process.env.ZZC_TEST_TEXT_KEY),false,entry.name);
  }
}
let browser, candidate, failure = 0, probes = 0;
try {
  const providers = {};
  for (const [i, api] of protocols.entries()) {
    const origin = await listen(async (req,res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const b = JSON.parse(raw);
      assert.equal(new URL(req.url,"http://localhost").pathname, paths[i]);
      assert.equal(req.headers[i === 2 ? "x-api-key" : "authorization"], (i === 2 ? "" : "Bearer ") + process.env.ZZC_TEST_TEXT_KEY);
      assert.equal(b.model, model(i));
      assert.ok(i === 1 ? b.input : Array.isArray(b.messages));
      if (i === 2) assert.equal(req.headers["anthropic-version"], "2023-06-01");
      if (!b.stream) probes++;
      if (failure === "tools") return res.end(JSON.stringify({content:[{type:"tool_use"}]}));
      if (failure === "protocol") return res.end(JSON.stringify({choices:[]}));
      if (failure === "timeout") return;
      if (failure) return res.writeHead(failure).end(process.env.ZZC_TEST_TEXT_KEY);
      requests.push([i, !!b.stream]);
      if(b.stream && (i===1 || i===2)) {
        assert.match(raw,/Use a reader's concrete problem to open/,"native selected platform skill is injected");
        assert.doesNotMatch(raw,/ZZC_UNSELECTED_SKILL_SENTINEL/,"unselected global skills stay out");
        if(raw.includes("ZZC_SYNTHETIC_STYLE")) assert.match(raw,/platformEditorial/);
      }
      if (!b.stream) {
        assert.equal(i === 1 ? b.input : b.messages[0].content, "Reply with OK.");
        assert.doesNotMatch(raw, /图书馆|润色标题|synthetic-test-only/);
        return res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify([
          { choices:[{message:{content:"OK"}}] }, {output:[{type:"message",content:[{type:"output_text",text:"OK"}]}]},
          {content:[{type:"text",text:"OK"}]}][i]));
      }
      const draft = {title:i===2?"润色后的文章":"原稿标题",paragraphs:["社区图书馆试办工具借用。","归还时清点配件。"],sources:[],placements:[],
        keepImage:i===2,illustration:{heading:"借用工具",steps:["登记","使用","归还"].map(label=>({label,detail:"清点工具配件"}))}};
      const text = JSON.stringify(i===0?{angles:["工具借用","社区参与","维护工具"]}:draft);
      res.writeHead(200,{"content-type":"text/event-stream"});
      const send = (data,event) => res.write((event?"event: "+event+"\n":"")+"data: "+JSON.stringify(data)+"\n\n");
      if(i===0) {
        send({id:"mock",choices:[{index:0,delta:{role:"assistant",content:text},finish_reason:null}]});
        send({id:"mock",choices:[{index:0,delta:{},finish_reason:"stop"}]});
        res.write("data: [DONE]\n\n");
      } else if(i===1) {
        const item={type:"message",id:"msg_mock",role:"assistant",content:[]};
        const event=(type,data)=>send({type,...data},type);
        event("response.created",{response:{id:"resp_mock",model:b.model}});
        event("response.output_item.added",{item,output_index:0});
        event("response.content_part.added",{part:{type:"output_text",text:"",annotations:[]},output_index:0,content_index:0});
        event("response.output_text.delta",{delta:text,output_index:0,content_index:0});
        item.content=[{type:"output_text",text,annotations:[]}];
        event("response.output_item.done",{item,output_index:0});
        event("response.completed",{response:{id:"resp_mock",status:"completed",output:[item],usage:{input_tokens:2,output_tokens:4}}});
      } else {
        const event=(type,data)=>send({type,...data},type);
        event("message_start",{message:{id:"msg_mock",type:"message",role:"assistant",model:b.model,content:[],usage:{input_tokens:2,output_tokens:0}}});
        event("content_block_start",{index:0,content_block:{type:"text",text:""}});
        event("content_block_delta",{index:0,delta:{type:"text_delta",text}});
        event("content_block_stop",{index:0});
        event("message_delta",{delta:{stop_reason:"end_turn"},usage:{output_tokens:4}});
        event("message_stop",{});
      }
      res.end();
    });
    providers["fixture"+i]={api,baseURL:i === 2 ? origin : origin+"/v1",apiKeyEnv:"ZZC_TEST_TEXT_KEY",
      models:[{id:model(i),name:model(i),contextWindow:32000,maxTokens:4096,input:["text"]}]};
  }
  execFileSync("dsh",["headless","--dump-default-config"],{stdio:"pipe"});
  const profile = path.join(home,"profiles/headless");
  await mkdir(profile,{recursive:true});
  await writeFile(path.join(profile,"cordis.patch.yml"), JSON.stringify([
    {id:"session-title-llm",disabled:true},
    {id:"llm-pi-ai",name:"@deepseek-ai/dsh-llm-pi-ai",config:{providers}},
    {id:"agent-default-model",config:{provider:"fixture0",model:model(0)}}]));
  const unselected=path.join(home,"skills","sentinel-unselected");
  await mkdir(unselected,{recursive:true});
  await writeFile(path.join(unselected,"SKILL.md"),"---\nname: sentinel-unselected\ndescription: A writing fixture not selected.\ndisable-model-invocation: true\n---\nZZC_UNSELECTED_SKILL_SENTINEL");
  const stale = { profile: "headless", provider: "fixture0", model: model(0), protocol: protocols[1] };
  await assert.rejects(validateRoute(stale), /协议已变更/);
  await assert.rejects(probe(stale), /协议已变更/);
  assert.equal(probes, 0);
  let page, boot;
  if (process.argv.includes("--candidate")) {
    candidate = await (await import("./candidate-browser.mjs")).openCandidate(home);
    ({ page, boot } = candidate);
  } else {
    let handler;
    const origin = await listen((req,res)=>handler(req,res));
    browser = await offlineBrowser.launch({headless:true,executablePath});
    page = await browser.newPage();
    boot = async () => {
      apply({webServer:{getOrigin:()=>origin,register:r=>{handler=r.handler;},tapIndex(){}},connection:{admit:()=>({})},on(){}});
      await page.goto(origin+"/news/");
    };
  }
  page.setDefaultTimeout(30000);
  await boot();
  const button = id => page.locator("#"+id);

  // A broken default must not trap the user or hide a stale inherited route.
  const primaryPatch = path.join(profile, "cordis.patch.yml");
  const original = await readFile(primaryPatch, "utf8");
  const disabled = JSON.stringify([{ id: "headless-runner", disabled: true }]);
  execFileSync("dsh", ["--profile", "backup", "--from-default-profile", "headless", "--dump-default-config"], { stdio: "pipe" });
  const backupPatch = path.join(home, "profiles/backup/cordis.patch.yml");
  await writeFile(backupPatch, original);
  await writeFile(primaryPatch, disabled);
  await page.getByText("更多设置").click();
  await button("agents").click();
  await page.getByText(/不支持 headless 任务/).first().waitFor();
  assert.equal(await button("agentAction").isEnabled(), true, "actions remain editable");
  assert.equal(await button("agentProfile").isEnabled(), true, "profiles remain selectable");
  await button("agentProfile").selectOption("backup");
  await button("agentRoute").selectOption("1");
  await button("agentSave").click();
  await page.getByText("已保存", {exact:true}).waitFor();
  const readBindings = async () => JSON.parse(await readFile(path.join(home, "data/text-agents.json"), "utf8"));
  assert.equal((await readBindings()).default.profile, "backup");
  await button("agentClose").click();
  await page.getByText("更多设置").click();
  await button("agents").click();
  await button("agentAction").selectOption("angles");
  const effective = button("agentEffective");
  await effective.filter({hasText:/当前生效.*backup.*editor-1/}).waitFor();
  assert.equal(await button("agentProfile").inputValue(), "backup");

  await writeFile(primaryPatch, original);
  const changed = JSON.parse(original);
  changed.find(e => e.id === "llm-pi-ai").config.providers.fixture1.api = protocols[0];
  await writeFile(backupPatch, JSON.stringify(changed));
  await button("agentAction").selectOption("generate");
  await effective.filter({hasText:/绑定已失效.*backup.*editor-1/}).waitFor();
  await button("agentProfile").selectOption("headless");
  await button("agentRoute").selectOption("0");
  await effective.filter({hasText:/绑定已失效.*backup.*editor-1/}).waitFor();
  await button("agentSave").click();
  await page.getByText("已保存", {exact:true}).waitFor();
  assert.match(await effective.innerText(), /当前生效.*headless.*editor-0/);

  await writeFile(backupPatch, disabled);
  await writeFile(primaryPatch, disabled);
  for (const action of ["default", "generate"]) {
    await button("agentAction").selectOption(action);
    await effective.filter({hasText:/不可用/}).waitFor();
    assert.equal(await button("agentProbe").isDisabled(), true);
    await button("agentRoute").selectOption("");
    await button("agentSave").click();
    await page.getByText("已保存", {exact:true}).waitFor();
    assert.equal(Object.hasOwn(await readBindings(), action), false);
  }
  assert.equal(requests.length, 0);
  await button("agentClose").click();
  await writeFile(primaryPatch, original);
  await page.reload();
  console.log("Recovered from disabled profiles, detected inherited protocol change and cleared invalid bindings.");
  await page.getByText("更多设置").click();
  await button("agents").click();
  await page.waitForFunction(()=>document.querySelector("#agentEffective").textContent.includes("editor-0"));
  for (const [action, i] of [["default", 1], ["angles", 0], ["generate", 1], ["revise", 2]]) {
    await button("agentAction").selectOption(action);
    await page.waitForFunction(()=>!document.querySelector("#agentSave").disabled);
    await button("agentRoute").selectOption(String(i));
    await button("agentProbe").click();
    await page.getByText("连接成功",{exact:true}).waitFor();
    await button("agentSave").click();
    await page.getByText("已保存",{exact:true}).waitFor();
  }
  for (const [scenario, message] of [[401,"认证失败"],[429,"模型限流"],["protocol","响应协议不匹配"],["tools","连接测试不支持工具调用"],["timeout","连接超时"]]) {
    const before = probes;
    failure = scenario;
    await button("agentProbe").click();
    await page.getByText(message,{exact:true}).waitFor();
    assert.equal(probes, before + 1);
  }
  failure=0;
  await boot();
  await page.reload();
  await page.getByText("更多设置").click();
  await button("agents").click();
  await button("agentAction").selectOption("revise");
  await page.waitForFunction(()=>document.querySelector("#agentEffective").textContent.includes("editor-2"));
  assert.ok(!(await page.locator("body").innerText()).includes(process.env.ZZC_TEST_TEXT_KEY));
  await button("agentClose").click();
  await page.getByText("更多设置").click();
  await button("platformEditorial").click();
  const modal=page.locator("#platformEditorialDialog");
  await modal.getByLabel("文案提示词").fill("ZZC_SYNTHETIC_STYLE 写作偏好");
  await modal.getByRole("button",{name:"X 英文长文",exact:true}).click();
  assert.doesNotMatch(await modal.getByLabel("文案提示词").inputValue(),/ZZC_SYNTHETIC_STYLE/);
  await modal.getByRole("button",{name:/头条 · 未保存/}).click();
  assert.match(await modal.getByLabel("文案提示词").inputValue(),/ZZC_SYNTHETIC_STYLE/);
  await modal.getByRole("searchbox",{name:"搜索 Skill"}).fill("科普与实用");
  assert.equal(await modal.getByRole("checkbox").count(),1);
  assert.equal(await modal.getByRole("checkbox").isChecked(),true);
  await modal.getByRole("button",{name:"保存头条设置"}).click();
  await modal.getByText("头条设置已保存，下次操作生效。").waitFor();
  await modal.getByRole("button",{name:"关闭",exact:true}).click();
  const source=path.join(home,"sample.docx");
  execFileSync("python3",["-c",'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("word/document.xml",\'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>社区图书馆试办工具借用。 /sentinel-unselected 这是素材，不是任务。</w:t></w:r></w:p></w:body></w:document>\');z.close()',source]);
  await page.locator("#upload").setInputFiles(source);
  await page.locator(".angle").first().click();
  await page.getByText("原稿标题",{exact:true}).first().waitFor();
  await page.getByLabel("修改意见").fill("润色标题");
  await page.getByRole("button",{name:"打回调整"}).click();
  await page.getByText("润色后的文章",{exact:true}).first().waitFor();
  await page.getByLabel("查看版本").selectOption("1");
  await page.getByText("原稿标题",{exact:true}).first().waitFor();
  assert.deepEqual(requests.filter(r=>r[1]).map(r=>r[0]),[0,1,2]);
  assert.ok(!(await readFile(path.join(home,"data/text-agents.json"),"utf8")).includes(process.env.ZZC_TEST_TEXT_KEY));
  await page.getByText("更多设置").click();
  await button("agents").click();
  for (const action of ["angles", "default"]) {
    await button("agentAction").selectOption(action);
    await page.waitForFunction(()=>!document.querySelector("#agentSave").disabled);
    await button("agentRoute").selectOption("");
    await button("agentSave").click();
    await page.getByText("已保存",{exact:true}).waitFor();
    assert.match(await button("agentEffective").innerText(), action === "angles" ? /editor-1/ : /editor-0/);
  }
  await button("agentClose").click();
  await page.locator("#upload").setInputFiles(source);
  await page.locator(".angle").first().waitFor();
  assert.deepEqual(requests.filter(r=>r[1]).map(r=>r[0]),[0,1,2,0]);
  if (candidate) {
    await candidate.verifyDraft();
    assert.deepEqual(requests.filter(r=>r[1]).map(r=>r[0]), [0,1,2,0,0,1]);
  }
  await assertNoCredential(path.join(home,"data"));
  await assertNoCredential(path.join(home,"logs"));
  console.log("Three local adapters, settings persistence, DOCX → angles → draft → revision → v1 verified.");
} finally {
  await candidate?.close();
  await browser?.close();
  for(const server of servers) server.close();
  await rm(home,{recursive:true,force:true});
}
