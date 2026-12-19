// Offline UI acceptance; use only an explicitly selected headless test Firefox.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
const { firefox } = await import(process.env.ZZC_TEST_PLAYWRIGHT_ENTRY ?
  pathToFileURL(process.env.ZZC_TEST_PLAYWRIGHT_ENTRY).href : "playwright-core");
import { apply } from "../dsh/workbench.mjs";

const executablePath = process.env.ZZC_TEST_FIREFOX;
assert.ok(executablePath, "set ZZC_TEST_FIREFOX to your headless test browser");
const root = await mkdtemp(path.join(os.tmpdir(), "zzc-model-browser-"));
process.env.ZZC_DATA_DIR = root;
let handler;
let browser;
const server = createServer((req,res) => handler(req,res));
server.listen(0,"127.0.0.1");
await once(server,"listening");
const origin = "http://127.0.0.1:" + server.address().port;
apply({
  webServer:{getOrigin:()=>origin,register:route=>{handler=route.handler;},tapIndex(){}},
  connection:{admit:()=>({})}, on(){},
});
const TEXT = "txt-browser-test-456789";
const IMAGE = "img-browser-test-987432";
try {
  browser = await firefox.launch({headless:true, executablePath});
  const page = await browser.newPage({acceptDownloads:"internal-browser-default",viewport:{width:390,height:780}});
  await page.goto(origin+"/news/");
  await page.getByRole("button",{name:"模型设置",exact:true}).click();
  const dialog = page.getByRole("dialog",{name:"模型设置"});
  const card = role => dialog.locator("form").filter({has:page.getByRole("heading",{name:role+"大模型"})});
  const text = card("文本"), image=card("生图");
  const status = dialog.getByRole("status");
  const fill = async (form, provider, model, url, key) => {
    await form.getByLabel("供应商").fill(provider);
    await form.getByLabel("模型 ID").fill(model);
    await form.getByLabel(/服务地址/).fill(url);
    await form.getByRole("button",{name:"输入密钥"}).click();
    await form.getByLabel("新 API 密钥").fill(key);
  };
  await fill(text,"Fixture Text","text-model","https://text.example.test/v1",TEXT);
  await text.getByRole("button",{name:"保存文本大模型"}).click();
  await status.getByText(/文本大模型已保存/).waitFor();
  await fill(image,"Fixture Image","image-model","https://image.example.test/v1",IMAGE);
  await image.getByRole("button",{name:"保存生图大模型"}).click();
  await status.getByText(/生图大模型已保存/).waitFor();
  assert.equal(await text.getByLabel("已保存 API 密钥（脱敏）").inputValue(),"txt********789");
  assert.doesNotMatch(await dialog.innerText(), /browser-test/);
  await text.getByLabel("模型 ID").fill("unsaved-text-model");
  await image.getByRole("button",{name:"更换",exact:true}).click();
  await image.getByLabel("新 API 密钥").fill("draft-key-for-prior-service");
  await image.getByRole("button",{name:"从文本大模型一键拷贝"}).click();
  assert.equal(await image.locator("input[type=password]").inputValue(),"");
  assert.equal(await image.getByLabel("模型 ID").inputValue(), "text-model");
  assert.equal(await image.getByLabel("供应商").inputValue(), "Fixture Text");
  assert.equal(await image.getByLabel(/服务地址/).inputValue(), "https://text.example.test/v1");
  assert.equal(await text.getByLabel("模型 ID").inputValue(), "unsaved-text-model");
  assert.equal(await image.getByLabel("已保存 API 密钥（脱敏）").inputValue(),"img********432");
  await image.getByRole("button",{name:"保存生图大模型"}).click();
  await status.getByText(/请重新输入密钥/).waitFor();
  await image.getByRole("button",{name:"更换",exact:true}).click();
  assert.equal(await image.getByLabel("新 API 密钥").inputValue(),"");
  const password = image.getByLabel("新 API 密钥");
  assert.equal(await password.getAttribute("type"),"password");
  await password.fill("wrong-test-key");
  await password.press("Enter");
  assert.equal(await password.inputValue(),"");
  assert.equal(JSON.parse(await readFile(path.join(root,"workbench-models.json"),"utf8")).image.key, IMAGE);
  await password.fill("another-unsaved-key");
  await image.getByRole("button",{name:"清空输入",exact:true}).click();
  assert.equal(await password.inputValue(),"");
  await image.getByRole("button",{name:"取消密钥变更"}).click();
  assert.equal(await image.locator("input[type=password]").inputValue(),"");
  assert.equal(await image.getByLabel("已保存 API 密钥（脱敏）").inputValue(),"img********432");
  await image.getByLabel("已保存 API 密钥（脱敏）").click();
  assert.equal(await image.getByLabel("新 API 密钥").inputValue(),"");
  await image.getByRole("button",{name:"取消密钥变更"}).click();
  await image.getByRole("button",{name:"移除已保存密钥"}).click();
  await image.getByRole("button",{name:"保存生图大模型"}).click();
  await status.getByText(/生图大模型已保存/).waitFor();
  await image.getByText("当前使用 DSH 配置").waitFor();
  assert.equal(await text.getByLabel("模型 ID").inputValue(), "unsaved-text-model");
  assert.equal(await dialog.evaluate(node=>node.scrollWidth <= node.clientWidth),true);
  await dialog.getByRole("button",{name:"关闭",exact:true}).click();
  await page.getByRole("button",{name:"模型设置",exact:true}).click();
  assert.equal(await text.getByLabel("已保存 API 密钥（脱敏）").inputValue(),"txt********789");
  assert.equal(await text.getByLabel("模型 ID").inputValue(), "text-model");
  const stored = await readFile(path.join(root,"workbench-models.json"),"utf8");
  assert.equal(stored.includes(TEXT), true);
  assert.equal(stored.includes(IMAGE), false);
  assert.equal(await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes("browser-test")), false);
  console.log("Offline model settings UI: copy, masking, cancel, blocked endpoint/key reuse, persisted clear and mobile width passed.");
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(root,{recursive:true,force:true});
}
