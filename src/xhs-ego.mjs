import {xhsSubmitPage} from "./xhs-submit-page.mjs";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { egoCreatorStep } from "./xhs-ego-page.mjs";
import { checkXhsContent, xhsEditorUrl, xhsLimits } from "./xhs-content.mjs";

const accountText = {
  signed_in: "当前 Ego Lite 已登录小红书创作平台。",
  signed_out: "小红书创作平台显示登录入口，请在 Ego Lite 登录。",
  unknown: "暂未确认小红书登录状态。请在 Ego Lite 检查创作平台是否正常打开。",
};
const result = (status, message) => ({ status, message });

export function egoBinary() {
  if (process.env.ZZC_XHS_EGO_BIN === "off") return;
  const bin = process.env.ZZC_XHS_EGO_BIN || path.join(homedir(), ".local/bin/ego-browser");
  if (!path.isAbsolute(bin)) return;
  try { accessSync(bin, constants.X_OK); return bin; } catch {}
}

async function runEgo(bin, script, limit) {
  if (!bin) throw Error("没有可用的 Ego Lite 浏览器连接");
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["nodejs"], { stdio: ["pipe", "pipe", "pipe"], shell: false });
    const timer = setTimeout(() => { child.kill(); reject(Error("Ego Lite 操作超时")); }, limit);
    const output = [];
    for (const stream of [child.stdout, child.stderr]) {
      let out = "";
      output.push(() => out);
      stream.setEncoding("utf8");
      stream.on("data", chunk => { out = (out + chunk).slice(-4096); });
    }
    child.on("error", reject);
    child.on("close", code => {
      clearTimeout(timer);
      const match = output.map(read => read()).join("\n").match(/^ZZC_XHS:(signed_in|signed_out|unknown|ready|filled|filled_pinned|blocked|reviewing|submitted)$/m);
      if (code === 0 && match) resolve(match[1]);
      else reject(Error("Ego Lite 未返回可核实的页面状态"));
    });
    child.stdin.on("error", reject);
    child.stdin.end(script);
  });
}

export function createEgoXhsPublisher({ binary = egoBinary, run = runEgo } = {}) {
  const source = egoCreatorStep.toString();
  const submitPage = xhsSubmitPage.toString();
  const resume = name => `
    const name = ${JSON.stringify(name)};
    const entry = (await listTaskSpaces()).find(x=>x.name===name);
    if(!entry || entry.ownership==="agentDelegatedToUser") throw Error("原编辑页未就绪");
    const task = entry.ownership==="user" ? await claimTaskSpace(name) : await useTaskSpace(name);
    const page = task.page("p1");
    const check = ${submitPage};`;
  const report = 'console.log("ZZC_XHS:" + status);';
  const open = (name) => `
    const task = await createTaskSpace(${JSON.stringify(name)});
    const page = task.page("p1");
    const inspect = ${source};
    await page.goto(${JSON.stringify(xhsEditorUrl)});
    const until = async (args, accepted, attempts = 30) => {
      let s;
      for (let i=0;i<attempts;i++) {
        s = await page.evaluate(inspect,args);
        if (accepted.includes(s)) return s;
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      return s;
    };`;
  return {
    supportsIllustrations: true,
    browserConnection() {
      const configured = !!binary();
      return { configured, autofillAvailable: configured, submitAvailable: configured };
    },
    login: () => ({ url: xhsEditorUrl }),
    async account() {
      let status;
      try {
        status = await run(binary(), `${open("小红书登录检查 " + randomBytes(6).toString("hex"))}
          const status = await until({action:"account"},["signed_in","signed_out"]);
          await task.finish({keep:status==="signed_out"?["p1"]:[]});
          ${report}`, 22000);
      } catch { status = "unknown"; }
      return { status, message: accountText[status] ?? accountText.unknown,
        ...(status === "signed_in" ? { loggedIn: true } : status === "signed_out" ? { loggedIn: false } : {}) };
    },
    async publish(input) {
      if (!input.prepareOnly) throw Error("请在小红书创作平台人工确认并发布");
      if (input.confirm !== true || !Number.isInteger(input.version) || input.version < 1)
        throw Error("请明确确认最新版本后再填写小红书草稿");
      if (typeof input.onFirstUpload !== "function") throw Error("找不到小红书上传检查点，未填写");
      const { title, body } = checkXhsContent(input);
      const paths = [input.imagePath, ...(input.inlineImages || []).map(x => x.imagePath)];
      if (paths.length > xhsLimits.images || !paths.every(p => typeof p === "string" && path.isAbsolute(p) && /\.(?:png|jpe?g)$/i.test(p)))
        throw Error("小红书图文需包含 1–18 张 PNG 或 JPEG 图片");
      for (const file of paths) {
        const info = await fs.stat(file);
        if (!info.isFile() || !info.size || info.size > 32_000_000) throw Error("小红书图片为空或超出 32 MB");
      }
      const key = randomBytes(16).toString("hex");
      const name = "小红书图文填写 " + key.slice(0, 8);
      const bin = binary();
      let started = false;
      try {
        const preflight = await run(bin, `${open(name)}
          const status = await until(${JSON.stringify({action:"preflight",key})},["ready","signed_out"]);
          if (status !== "ready") await task.finish({keep:status==="signed_out"?["p1"]:[]});
          ${report}`, 22000);
        if (preflight === "signed_out") return result("needs_login", accountText.signed_out);
        if (preflight !== "ready") return result("needs_attention", "未能核实小红书已打开全新的空白图文上传页。未上传、未填写。");
        await input.onFirstUpload();
        started = true;
        const status = await run(bin,`
          const task = await useTaskSpace(${JSON.stringify(name)});
          const page = task.page("p1");
          const inspect = ${source};
          const args = ${JSON.stringify({key,count:paths.length,title,body})};
          let status = "blocked";
          if (await page.evaluate(inspect,{...args,action:"arm"}) === "ready") {
            await page.setInputFiles(${JSON.stringify('[data-zzc-xhs-upload="' + key + '"]')},${JSON.stringify(paths)});
            for (let i=0;i<60;i++) {
              const state = await page.evaluate(inspect,{...args,action:"fill"});
              if (state === "entered") {
                // Let the real editor reconcile the input/paste events before readback.
                await new Promise(resolve=>setTimeout(resolve,400));
                status = await page.evaluate(inspect,{...args,action:"verify"});
                if(status==="filled"){
                  const pin=${submitPage};
                  for(let attempt=0;attempt<10;attempt++){
                    const mark=await page.evaluate(pin,{...args,action:"pin"});
                    if(mark==="ready"){status="filled_pinned";break;}
                    if(mark!=="waiting")break;
                    await new Promise(resolve=>setTimeout(resolve,500));
                  }
                }
                break;
              }
              if (state !== "waiting") break;
              await new Promise(resolve=>setTimeout(resolve,500));
            }
          }
          if (["filled","filled_pinned"].includes(status)) await task.finish({keep:["p1"]});
          ${report}`, 55000);
        if (["filled","filled_pinned"].includes(status)) return {
          ...result("preview", `已填写标题和正文，页面显示 ${paths.length} 张图片，未提交。请在小红书核对账号、可见范围及声明。`),
          prepared:true, ...(status==="filled_pinned"?{anchor:{key,count:paths.length}}:{})
        };
      } catch {
        // Pending/partial uploads must not be retried automatically.
      }
      return result("needs_attention", started
        ? "未能核对全部填写结果。小红书标签页可能已收到部分内容；请先检查该页，不要重复上传。未提交。"
        : "未能通过 Ego Lite 核实空白图文上传页，未上传、未填写。可手动打开创作平台。");
    },
    async submitPrepared(input) {
      const {anchor}=input;
      if(input.confirm!==true||!Number.isInteger(input.version)||input.version<1||
          !/^[0-9a-f]{32}$/.test(anchor?.key||"")||!Number.isInteger(anchor?.count)||
          anchor.count<1||anchor.count>xhsLimits.images||typeof input.onSubmitting!=="function")
        throw Error("请确认已核对这个小红书版本的账号、可见范围和声明");
      const args=JSON.stringify({...checkXhsContent(input),key:anchor.key,count:anchor.count});
      const name="小红书图文填写 "+anchor.key.slice(0,8), bin=binary();
      let state;
      try{
        state=await run(bin,`${resume(name)}
          const status=await page.evaluate(check,{...${args},action:"verify"});
          await task.finish({keep:["p1"]});
          ${report}`,18000);
      }catch{}
      if(state!=="ready")return result("needs_attention","无法核对原小红书编辑页、账号或图文，未提交。请先检查原标签页。");
      await input.onSubmitting();
      try{
        state=await run(bin,`${resume(name)}
          const args=${args};
          let status="blocked";
          if(await page.evaluate(check,{...args,action:"verify"})==="ready"){
            const account=await page.evaluate(()=>document.querySelector(".user-info .name-box")?.textContent?.trim());
            const attemptAt=Date.now();
            // Use the browser's exact role locator for this site's closed
            // custom element. Do not follow or approve further dialogs.
            await page.click('loc=role:button[name="发布"]',{timeout:3000});
            status="unknown";
            for(let i=0;i<18;i++){
              const seen=await page.evaluate(check,{...args,action:"receipt"});
              if(["reviewing","submitted"].includes(seen)){status=seen;break;}
              await new Promise(resolve=>setTimeout(resolve,500));
            }
            // Some creator UI builds clear the editor without a toast.
            // Only in that case consult the official works list, never click Publish again.
            if(status==="unknown" && account && await page.evaluate(name=>location.origin==="https://creator.xiaohongshu.com" &&
                location.pathname==="/publish/publish" && !document.querySelector(".tiptap") &&
                document.querySelector(".user-info .name-box")?.textContent?.trim()===name,account)){
              await page.goto("https://creator.xiaohongshu.com/new/note-manager");
              for(let i=0;i<10;i++){
                const seen=await page.evaluate(check,{...args,action:"manager_receipt",account,attemptAt});
                if(["reviewing","submitted"].includes(seen)){status=seen;break;}
                await new Promise(resolve=>setTimeout(resolve,500));
              }
            }
          }
          await task.finish({keep:["p1"]});
          ${report}`,42000);
      }catch{state="unknown";}
      if(state==="reviewing")return result("reviewing","小红书提示笔记已提交审核，尚未核实公开状态。");
      if(state==="submitted")return result("submitted","小红书已确认接收发布请求，尚未核实公开状态。");
      if(state==="blocked")return result("uncertain","发布前复核失败，未得到发布回执；请核对原编辑页再决定是否继续。");
      return result("uncertain","已进入提交步骤，未得到小红书明确回执。请检查作品列表，不要再次发布。");
    },
  };
}
