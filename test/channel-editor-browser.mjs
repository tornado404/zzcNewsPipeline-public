import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {pathToFileURL} from "node:url";

const { firefox } = await import(process.env.ZZC_TEST_PLAYWRIGHT_ENTRY ?
  pathToFileURL(process.env.ZZC_TEST_PLAYWRIGHT_ENTRY).href : "playwright-core");
const executablePath=process.env.ZZC_TEST_FIREFOX;
if(!executablePath)throw Error("用独立 Firefox 仅验收本机假数据");
const js=await readFile(new URL("../dsh/channel-editor.js",import.meta.url));
const drafts=new Map();
let attempts=0, fail=false, finalized=0;
const index=`<!doctype html><meta charset=utf-8><nav><button id="tt">头条</button><button id="xhs">小红书</button></nav><main></main><script type="module">
import {channelEditor,flushChannelEdit} from "/channel-editor.js";
let id=location.hash.slice(1) || "tt";
async function api(action,payload){const r=await fetch("/request",{method:"POST",body:JSON.stringify({action,payload})});
  const body=await r.json();if(!r.ok)throw Error(body.error);return body;}
async function select(target){
  id=target;location.hash=id;
  const article={id,channel:id==="tt"?"toutiao":"xiaohongshu",versions:[{version:1,title:id==="tt"?"头条原标题":"小红书原标题",paragraphs:["前言","第二段"],illustrations:[{id:"inline-1",after:1}]}],
    workingDraft:await api("read",{id})||undefined};
  document.querySelector("main").replaceChildren(channelEditor({article,request:api,image:async()=>"data:image/gif;base64,R0lGODlhAQABAIAAAAUEBA==",run:async fn=>fn()}));
}
for(const key of ["tt","xhs"])document.getElementById(key).onclick=async()=>{await flushChannelEdit(id);await select(key)};
await select(id);
</script>`;
const server=createServer(async(req,res)=>{
  if(req.url==="/channel-editor.js")return res.writeHead(200,{"Content-Type":"text/javascript"}).end(js);
  if(req.url!=="/request")return res.writeHead(200,{"Content-Type":"text/html"}).end(index);
  const chunks=[];for await(const part of req)chunks.push(part);
  const {action,payload}=JSON.parse(Buffer.concat(chunks));
  const answer=(value,status=200)=>res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(value));
  if(action==="read")return answer(drafts.get(payload.id)??null);
  if(action==="save_channel_draft"){
    attempts++;
    if(fail)return answer({error:"本机模拟断连"},500);
    const draft={...payload,revision:"r"+attempts,preview:{title:payload.title,paragraphs:payload.paragraphs}};
    drafts.set(payload.id,draft);return answer(draft);
  }
  if(action==="finalize_channel_draft"){finalized++;return answer({ok:true});}
  throw Error("浏览器用例不应进入发布");
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const browser=await firefox.launch({executablePath,headless:true});
try{
  const page=await browser.newPage();
  await page.goto("http://127.0.0.1:"+server.address().port);
  await page.getByText("编辑本渠道文案与配图").click();
  await page.getByRole("textbox",{name:"渠道标题"}).fill("头条自己的标题");
  await page.getByRole("combobox",{name:"配图 1 的位置"}).selectOption("2");
  await page.getByRole("button",{name:"小红书",exact:true}).click();
  await page.getByText("编辑本渠道文案与配图").click();
  assert.equal(await page.getByRole("textbox",{name:"渠道标题"}).inputValue(),"小红书原标题");
  fail=true;
  await page.getByRole("textbox",{name:/渠道正文/}).fill("小红书自己的开头\n\n另一个版本");
  await page.getByText("保存未完成：本机模拟断连").waitFor();
  await page.reload();
  await page.getByText("保存未完成：本机模拟断连").waitFor();
  assert.equal(await page.getByRole("textbox",{name:/渠道正文/}).inputValue(),"小红书自己的开头\n\n另一个版本");
  fail=false;
  await page.getByRole("button",{name:"重试保存"}).click();
  await page.getByText("已自动保存，未定稿").waitFor();
  await page.getByRole("button",{name:"头条",exact:true}).click();
  await page.getByRole("textbox",{name:"渠道标题"}).waitFor();
  assert.equal(await page.getByRole("textbox",{name:"渠道标题"}).inputValue(),"头条自己的标题");
  assert.deepEqual(drafts.get("tt").placements,[{id:"inline-1",after:2}]);
  assert.notEqual(drafts.get("tt").paragraphs[0],drafts.get("xhs").paragraphs[0]);
  assert.equal(finalized,0);
  console.log("PASS: channel switch flushes, independent drafts and photo placement, reload restoration, retry, no finalize or publish");
}finally {await browser.close();await new Promise(r=>server.close(r));}
