import { spawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { parseEnv } from "node:util";

const [, , spaceID, consent] = process.argv;
if (!/^\d+$/.test(spaceID ?? "") || (consent && consent !== "--accept-terms"))
  throw Error("用法：node scripts/toutiao-ego-login.mjs <已有 Ego 空间编号> [--accept-terms]");
const envFile = new URL("../.env", import.meta.url);
const info = await lstat(envFile);
if (!info.isFile() || (info.mode & 0o077) !== 0 || (process.getuid && info.uid !== process.getuid()))
  throw Error("项目 .env 必须是当前用户拥有且仅本人可读写的普通文件。");
const env = parseEnv(await readFile(envFile, "utf8"));
const credentials = [env.TOUTIAO_USERNAME, env.TOUTIAO_PASSWORD];
if (!credentials.every((s) => typeof s === "string" && s.length > 0))
  throw Error("缺少头条登录变量。");

const body = `
const t0=(await listTaskSpaces()).find(s=>s.id===spaceID);
if(!t0) throw Error("没有找到已有 Ego Lite 空间；未创建浏览器窗口");
const task = t0.ownership==="agentDelegatedToUser" ? await takeOverTaskSpace(spaceID)
 : t0.ownership==="user" ? await claimTaskSpace(spaceID) : await taskSpace(spaceID);
const allowed="https://mp.toutiao.com";
const tabs=(await task.tabs()).filter(x=>x.url?.startsWith(allowed+"/auth/page/login"));
const current=tabs.find(x=>x.active) || tabs.find(x=>x.label) || tabs[0];
if(!current) throw Error("指定空间没有现成的头条登录页，未新建标签");
const p=current.label ? task.page(current.label) : await task.adopt(current.page);
const onLogin=async()=>{const u=new URL(await p.url()); return u.origin===allowed && u.pathname==="/auth/page/login";};
if(!await onLogin()) throw Error("原标签已离开头条登录页，停止填入");
const isPassword=()=>p.evaluate(()=>[...document.querySelectorAll('input[type=password]')].some(x=>!!x.getClientRects().length));
if(!await isPassword()) await p.click("text=密码登录",{label:"Open password sign-in"});
await p.waitForSelector('css=input[type=password][placeholder="密码"]',{state:"visible",timeout:5000});
if(!await onLogin()) throw Error("地址已变化，未填入");
await p.fill('css=input[placeholder="手机号/邮箱"]',credentials[0]);
await p.fill('css=input[type=password][placeholder="密码"]',credentials[1]);
if(!await onLogin()) throw Error("地址已变化，未提交");

const getConsent=()=>p.evaluate(()=>[...document.querySelectorAll('[role=checkbox]')].filter(e=>e.getClientRects().length).map(e=>({checked:e.getAttribute('aria-checked'),named:((e.getAttribute('aria-label')||'')+' '+(e.parentElement?.innerText||'')).includes('协议')})));
const boxes=await getConsent();
const only=boxes.length===1?boxes[0]:null;
if(!only) throw Error("未能唯一确认登录协议控件，未提交");
if(only.checked!=="true"){
  if(!acceptTerms){console.log(JSON.stringify({result:"needs_agreement",space:task.spaceId}));await task.handOff();process.exit(0);}
  await p.click('css=[role=checkbox][aria-checked=false]',{label:"Accept authorized login agreement"});
}
if(!((await getConsent()).length===1 && (await getConsent())[0].checked==="true") || !await onLogin())
 throw Error("登录协议未确认，未提交");
await p.click('loc=role:button[name="登录"]',{label:"Sign into Toutiao"});
await p.waitForFunction(()=>location.pathname!=="/auth/page/login" ||
 /密码错误|账号或密码|安全验证|拖动滑块|登录失败|图片验证/.test(document.body?.innerText || ""),undefined,{timeout:8500}).catch(()=>{});
const state=await p.evaluate(()=>{
 const msg=document.body?.innerText || "";
 return {path:location.pathname,site:location.origin,
 account:!![...document.querySelectorAll(".auth-avator-name,.auth-avatar-name")].find(x=>x.innerText?.trim()),
 challenge:/安全验证|拖动滑块|选择正确|图片验证|请完成验证/.test(msg),
 loginError:/密码错误|密码不正确|账号或密码|登录失败|账号不存在/.test(msg),
 sms:[...document.querySelectorAll("input")].some(x=>x.getClientRects().length&&/验证码/.test(x.placeholder))};
});
if(state.site!==allowed) throw Error("头条登录跳转到其它域名，停止");
if(state.path==="/profile_v4/graphic/publish"&&!state.account){
 await p.waitForFunction(()=>!!document.querySelector(".ProseMirror")&&!!document.querySelector("textarea[placeholder*=标题]"),undefined,{timeout:9000}).catch(()=>{});
 state.account=await p.evaluate(()=>location.pathname==="/profile_v4/graphic/publish"&&!!document.querySelector(".ProseMirror")&&!!document.querySelector("textarea[placeholder*=标题]")&&!document.querySelector("input[type=password]"));
}
if(state.path.startsWith("/profile_v4/")&&state.path!=="/profile_v4/graphic/publish"&&!state.account){
 await p.waitForFunction(()=>[...document.querySelectorAll(".auth-avator-name,.auth-avatar-name")].some(x=>x.innerText?.trim()),undefined,{timeout:5500}).catch(()=>{});
 state.account=await p.evaluate(()=>location.pathname.startsWith("/profile_v4/")&&[...document.querySelectorAll(".auth-avator-name,.auth-avatar-name")].some(x=>x.innerText?.trim()));
}
console.log(JSON.stringify({result:state.account?"signed_in":"not_confirmed",path:state.path,challenge:state.challenge,sms:state.sms,loginError:state.loginError,space:task.spaceId}));
if (!state.account) await task.handOff();
`;

const child = spawn(process.env.EGO_BROWSER_BIN || "ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
let transcript = "";
for (const stream of [child.stdout, child.stderr])
  stream.on("data", chunk => { transcript = (transcript + chunk).slice(-6000); });
const completed = new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("close", resolve);
});
child.stdin.on("error", () => {});
child.stdin.end("const credentials=" + JSON.stringify(credentials) + ";const spaceID="+Number(spaceID)+";const acceptTerms="+(consent==="--accept-terms")+";\n"+body);
const code = await completed;
for (const secret of credentials) transcript = transcript.replaceAll(secret,"[redacted]");
const reply = transcript.split("\n").map(line=>line.trim()).filter(line=>line.startsWith('{"result":')).at(-1);
if(reply) console.log(reply);
if (code !== 0) {
  console.error("Ego Lite 登录步骤未完成。保留原标签页，不自动重试。");
  const brief = transcript.split("\n").find(line=>line.startsWith("Error:")||line.startsWith("TypeError:"));
  if(brief) console.error(brief);
  process.exitCode=1;
}
