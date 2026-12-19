import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {clickConfirmedXPublish} from "./x-ego-submit.mjs";
import {prepareEgoXDraft} from "./x-ego-draft-script.mjs";
import {inspectXEditor,inspectXPreview} from "./x-ego-page.mjs";

const compose="https://x.com/compose/articles";
const normalize=s=>String(s||"").normalize("NFC").replace(/[\s\u200b\ufeff]/g,"");
const prose=s=>String(s||"").normalize("NFC").replace(/\s+/g," ").trim();
const accountPattern=/^@[a-zA-Z0-9_]{1,15}$/;
const mediaPattern=/^https:\/\/pbs\.twimg\.com\/media\/[A-Za-z0-9_-]+$/;
export function xEgoBinary() {
  const bin=process.env.ZZC_X_EGO_BIN??path.join(homedir(),".local/bin/ego-browser");
  if (!path.isAbsolute(bin)) return;
  try {accessSync(bin,constants.X_OK);return bin;} catch {}
}

export function xImageOffsets(paragraphs,images) {
  const offsets=[];
  let at=0;
  for(let i=0;i<=paragraphs.length;i++){
    if(i)at+=normalize(paragraphs[i-1]).length;
    for(const img of images.filter(x=>x.after===i)){
      offsets.push(at);
      at+=normalize(img.caption).length;
    }
  }
  if(offsets.length!==images.length)throw Error("有 X 正文图片未绑定对应段落");
  return offsets;
}

export async function runXEgo(bin,script,limit) {
  if(!bin)throw Error("未配置 Ego Lite");
  const marker="ZZC_X_"+randomBytes(12).toString("hex")+":";
  return await new Promise((resolve,reject)=>{
    const child=spawn(bin,["nodejs"],{stdio:["pipe","pipe","pipe"],shell:false});
    const timer=setTimeout(()=>{child.kill();reject(Error("Ego Lite 操作超时"));},limit);
    // Ego Lite versions route sandbox script console output to either pipe.
    // Read each independently to avoid interleaving chunks from the two pipes.
    let stdout="",stderr="";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data",chunk=>{stdout=(stdout+chunk).slice(-32768);});
    child.stderr.on("data",chunk=>{stderr=(stderr+chunk).slice(-32768);});
    child.on("error",()=>{clearTimeout(timer);reject(Error("Ego Lite 未能启动"));});
    child.on("close",code=>{
      clearTimeout(timer);
      const rows=[...stdout.split("\n"),...stderr.split("\n")].filter(s=>s.startsWith(marker));
      if(code!==0||rows.length!==1)return reject(Error("Ego Lite 未返回可核实状态"));
      try {resolve(JSON.parse(rows[0].slice(marker.length)));}
      catch{reject(Error("Ego Lite 返回状态无法解析"));}
    });
    child.stdin.on("error",()=>{clearTimeout(timer);reject(Error("无法向 Ego Lite 发送操作"));});
    child.stdin.end("const reply = result => console.log("+JSON.stringify(marker)+"+JSON.stringify(result));\n"+script);
  });
}

export function sameEgoXDraft(actual,expected) {
  return actual?.state==="ready"&&actual.account===expected.account&&actual.draftId===expected.draftId&&
    actual.title===expected.title&&String(actual.text||"").normalize("NFC").replace(/\s+/g," ").trim()===expected.text&&
    !!actual.cover&&actual.cover===expected.cover&&
    Array.isArray(actual.images)&&actual.images.length===expected.images.length&&
    actual.images.every((x,i)=>!!x.key&&x.key===expected.images[i].key&&x.offset===expected.images[i].offset);
}

function expectedDraft(input,receipt) {
  if(!receipt?.prepared||receipt.version!==input.version||!accountPattern.test(receipt.account||"")||
      !/^\d{1,30}$/.test(receipt.draftId||"")||!mediaPattern.test(receipt.cover?.replace(/\.(jpe?g|png|webp)$/i,"")||""))
    throw Error("缺少与本版本对应的可核对 X 草稿记录");
  const images=input.inlineImages??[], offsets=xImageOffsets(input.paragraphs,images);
  if(!Array.isArray(receipt.inlineKeys)||receipt.inlineKeys.length!==images.length||
    new Set(receipt.inlineKeys).size!==images.length||receipt.inlineKeys.some(k=>!mediaPattern.test(k)))
    throw Error("X 正文配图没有完整的可核对记录");
  return {account:receipt.account,draftId:receipt.draftId,title:input.title,text:prose(input.paragraphs.join("\n")),
    cover:receipt.cover.replace(/\.(jpe?g|png|webp)$/i,""),
    images:offsets.map((offset,i)=>({offset,key:receipt.inlineKeys[i]}))};
}

const probePrelude=(name,url)=>`
  const task=await createTaskSpace(${JSON.stringify(name)});
  const page=task.page("p1");
  const inspect=${inspectXEditor.toString()};
  await page.goto(${JSON.stringify(url)});
  const until=async args=>{
    let result;
    for(let i=0;i<15;i++){
      result=await page.evaluate(inspect,args);
      if(result.state!=="waiting") return result;
      await new Promise(r=>setTimeout(r,400));
    }
    return result;
  };`;
const name=label=>"X 工作台："+label+" "+randomBytes(6).toString("hex");

export function createEgoX({binary=xEgoBinary,run=runXEgo,submitEnabled=()=>process.env.ZZC_X_EGO_SUBMIT==="1"}={}) {
  const probeAccount=()=>run(binary(),`${probePrelude(name("检查账号"),compose)}
    const {state,account}=await until({action:"account"});
    await task.finish({keep:state==="signed_out"?["p1"]:[]});
    reply({state,account});`,22000);
  return {
    available:()=>!!binary(),
    submitAvailable:()=>!!binary()&&submitEnabled(),
    async account(){
      const result=await probeAccount().catch(()=>null);
      if(result?.state==="ready"&&accountPattern.test(result.account||""))return {
        status:"signed_in",loggedIn:true,account:result.account,message:"已连接 Ego Lite，可自动填写并核对 X 草稿。"+(this.submitAvailable()?"":"正式发布需在 X 编辑器确认。")
      };
      if(result?.state==="signed_out")return {status:"signed_out",loggedIn:false,message:"请在 Ego Lite 登录 X，再检查账号。"};
      return {status:"unknown",message:"Ego Lite 未返回可核实的 X 登录状态。"};
    },
    async prepare(input){
      if(input.previousReceipt?.prepared&&input.previousReceipt.version===input.version)return this.checkDraft(input);
      if(input.confirm!==true||typeof input.onPrepareStarted!=="function")throw Error("请确认当前版本及登录账号后再填写 X 草稿");
      const images=input.inlineImages??[];
      if(images.some(x=>x.caption))throw Error("X 自动填写暂不支持独立图片说明，可手动填写");
      const files=[input.imagePath,...images.map(i=>i.imagePath)];
      for(const file of files){
        if(typeof file!=="string"||!path.isAbsolute(file)||!/[.](?:jpe?g|png)$/i.test(file))throw Error("X 配图要求 PNG 或 JPEG");
        const stat=await fs.stat(file);
        if(!stat.isFile()||!stat.size||stat.size>6_000_000)throw Error("X 配图为空或过大");
      }
      const account=await probeAccount();
      if(account?.state!=="ready"||!accountPattern.test(account.account||""))
        return {status:"needs_login",message:"未能核对 Ego Lite 的 X 登录账号，未填写。"};
      await input.onPrepareStarted();
      const expected={title:input.title,text:normalize(input.paragraphs.join("\n")),prose:prose(input.paragraphs.join("\n")),images:xImageOffsets(input.paragraphs,images).map(offset=>({offset}))};
      const args={expected,files,paragraphs:input.paragraphs,initialAccount:account.account};
      const result=await run(binary(),`${probePrelude(name("填写长文"),compose)}
        const initialAccount=${JSON.stringify(account.account)};
        const session=await until({action:"account"});
        const prepare=${prepareEgoXDraft.toString()};
        const preview=${inspectXPreview.toString()};
        const status=session.account===initialAccount?await prepare({page,inspect,preview,...${JSON.stringify(args)}}):{state:"blocked",stage:"账号"};
        await task.finish({keep:["p1"]});
        reply(status);`,140000).catch(()=>null);
      const valid=result?.state==="ready"&&result.account===account.account&&/^\d{1,30}$/.test(result.draftId||"")&&
        mediaPattern.test(result.cover||"")&&Array.isArray(result.inlineKeys)&&result.inlineKeys.length===images.length&&
        new Set(result.inlineKeys).size===images.length&&result.inlineKeys.every(k=>mediaPattern.test(k));
      if(!valid){
        const stage=typeof result?.stage==="string"&&/^(?:账号|空白稿入口|确认空白草稿|标题和正文|第 [1-4] 张正文图|封面上传|封面上传或裁剪|图片位置核对|草稿保存后复查|私密预览的配图核对)$/.test(result.stage)?result.stage:"当前页面";
        return {status:"needs_attention",message:"X 未通过核对："+stage+"；可能有部分内容已保存，请检查原页面，不会重试或发布。"};
      }
      return {status:"preview",prepared:true,transport:"ego",account:result.account,draftId:result.draftId,
        cover:result.cover,inlineKeys:result.inlineKeys,
        message:"Ego Lite 已核对 X 草稿账号、标题、正文、封面和 "+images.length+" 张正文图（刷新后再次确认），未发布。"};
    },
    async submit(input){
      if(!this.submitAvailable()||input.confirm!==true||typeof input.onSubmitting!=="function")
        throw Error("请在 X 编辑器确认发布；工作台未启用 Ego Lite 正式提交");
      const receipt=input.previousReceipt;
      if(receipt?.transport!=="ego")throw Error("请核对原浏览器准备的草稿，不混用发布通道");
      const expected=expectedDraft(input,receipt);
      const preflight=await this.checkDraft(input,false);
      if(preflight.status!=="preview")return preflight;
      await input.onSubmitting({
        account:receipt.account,draftId:receipt.draftId,inlineKeys:receipt.inlineKeys,
        cover:receipt.cover,title:input.title,transport:"ego",
      });
      const outcome=await run(binary(),`${probePrelude(name("确认提交"),compose+"/edit/"+expected.draftId+"/preview")}
        const expected=${JSON.stringify(expected)};
        const submit=${clickConfirmedXPublish.toString()};
        const read=${inspectXPreview.toString()};
        const same=${sameEgoXDraft.toString()};
        let previewReady=false;
        for(let i=0;i<15;i++){
          const state=await page.evaluate(read,expected);
          if(same(state,expected)){previewReady=true;break;}
          if(state.state==="blocked")break;
          await new Promise(r=>setTimeout(r,350));
        }
        let status={state:"blocked"};
        if(previewReady){
          await page.goto(${JSON.stringify(compose+"/edit/"+expected.draftId)});
          for(let i=0;i<15;i++){
            const state=await until(expected);
            if(state.state==="blocked")break;
            if(state.state==="ready"&&state.images.length===expected.images.length&&state.images.every(i=>i.loaded)){
              status=await submit(page,inspect,expected);
              break;
            }
            await new Promise(r=>setTimeout(r,350));
          }
        }
        if(status.state==="uncertain"){
          for(let i=0;i<20;i++){
            const platformId=await page.evaluate(account=>{
              const url=location.origin==="https://x.com"&&location.pathname.split("/");
              if(!url||url.length!==4||url[1]!==account.slice(1)||url[2]!=="status"||!/^\\d{1,30}$/.test(url[3]))return "";
              const href="/"+url[1]+"/article/"+url[3];
              return [...document.querySelectorAll("main a")].some(a=>a.getAttribute("href")===href)?url[3]:"";
            },expected.account);
            if(platformId){
              const url="https://x.com/"+expected.account.slice(1)+"/article/"+platformId;
              await page.goto(url);
              for(let j=0;j<15;j++){
                if(same(await page.evaluate(read,{...expected,platformId}),expected)){
                  status={state:"published",platformId};
                  break;
                }
                await new Promise(r=>setTimeout(r,400));
              }
              break;
            }
            await new Promise(r=>setTimeout(r,400));
          }
        }
        await task.finish({keep:["p1"]});
        reply(status);`,56000).catch(()=>null);
      if(outcome?.state==="published"&&/^\d{1,30}$/.test(outcome.platformId||"")){
        return {status:"published",platformId:outcome.platformId,account:expected.account,cover:expected.cover,
          url:"https://x.com/"+expected.account.slice(1)+"/article/"+outcome.platformId,
          message:"已核实 X 已发布长文的账号、全文和配图。"};
      }
      return {status:"uncertain",message:"X 提交结果未能核实；请在作品列表确认，勿重复提交。"};
    },
    async checkDraft(input,keep=true){
      const receipt=input.previousReceipt;
      const expected=expectedDraft(input,receipt);
      const result=await run(binary(),`${probePrelude(name("核对草稿"),compose+"/edit/"+expected.draftId+"/preview")}
        const expected=${JSON.stringify(expected)};
        const match=${sameEgoXDraft.toString()};
        const preview=${inspectXPreview.toString()};
        let ready=false,state;
        for(let i=0;i<20;i++){
          const actual=await page.evaluate(preview,expected);
          state=actual.state;
          if(match(actual,expected)){ready=true;break;}
          if(state==="blocked")break;
          await new Promise(r=>setTimeout(r,400));
        }
        await task.finish({keep:ready&&${JSON.stringify(keep)}?["p1"]:[]});
        reply({state:ready?"ready":state==="signed_out"?"signed_out":"blocked"});`,24000);
      if(result?.state==="ready")return {...receipt,status:"preview",
        message:"Ego Lite 已核对 X 草稿账号、文字、封面及正文图片，尚未发布。"};
      if(result?.state==="signed_out")return {status:"needs_login",message:"请先在 Ego Lite 登录 X。未改动或发布草稿。"};
      return {status:"needs_attention",message:"X 草稿与本版本的账号、图文或图片位置不吻合。未改动或发布草稿。"};
    },
  };
}
