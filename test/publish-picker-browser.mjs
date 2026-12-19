import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
const driver=process.env.ZZC_TEST_PLAYWRIGHT_ENTRY;
const {firefox}=await import(driver ? pathToFileURL(driver).href : "playwright-core");
const executablePath=process.env.ZZC_TEST_FIREFOX;
if(!executablePath) throw Error("请指定本机 Firefox；不会启动 Chrome");
const bundle=await readFile(new URL("../dsh/publish-picker.js",import.meta.url));
const css=await readFile(new URL("../dsh/style.css",import.meta.url));
const html=`<!doctype html><meta charset=utf-8><link rel=stylesheet href="/style.css"><main></main>
<script type=module>
import {createPublishPicker} from "/picker.js";
const versions=[{version:1,title:"离线测试"}];
const t={id:"t",channel:"toutiao",status:"preview",versions,counterpartId:"x",xhsCounterpartId:"h"};
const x={id:"x",channel:"x",status:"preview",versions,receipt:{prepared:true,version:1,account:"@test",draftId:"draft"}};
const h={id:"h",channel:"xiaohongshu",status:"preview",versions};
const capabilities={toutiao:{capabilities:{automatic:{publish:true}}},x:{capabilities:{automatic:{publish:true}}}};
window.sent=[];
window.releases={};
document.querySelector("main").append(createPublishPicker({
 article:t,articles:[t,x,h],capabilities,run:fn=>fn(),notice:()=>{},navigate:()=>{},
 request:async(action,{id})=>{
   if(action==="get") return id==="t"?t:x;
   window.sent.push(id);
   await new Promise(done=>window.releases[id]=done);
   return {status:id==="t"?"reviewing":"published",receipt:{channel:id==="t"?"toutiao":"x",version:1}};
 }
}));
</script>`;
const server=createServer((req,res)=>{
 if(req.url==="/picker.js") return res.writeHead(200,{"Content-Type":"text/javascript"}).end(bundle);
 if(req.url==="/style.css") return res.writeHead(200,{"Content-Type":"text/css"}).end(css);
 res.writeHead(200,{"Content-Type":"text/html"}).end(html);
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
let browser;
try {
 browser=await firefox.launch({executablePath,headless:true});
 const page=await browser.newPage({viewport:{width:420,height:720}});
 page.on("dialog",dialog=>dialog.accept());
 await page.goto("http://127.0.0.1:"+server.address().port);
 const publish=page.getByRole("button",{name:"一键发布",exact:true});
 await publish.waitFor();
 assert.ok(await publish.isDisabled());
 for(const name of [/^头条/,/^X 长文/,/^小红书/]) await page.getByRole("checkbox",{name}).check();
 await publish.click();
 const running=page.getByRole("button",{name:"发布处理中…"});
 assert.ok(await running.isDisabled());
 await page.getByText("核对版本并提交中…",{exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.sent),["t"]);
 assert.equal(await page.getByRole("progressbar",{name:"头条 处理进度",exact:true}).getAttribute("value"),null);
 assert.equal(await page.getByRole("progressbar",{name:"X 长文 处理进度",exact:true}).getAttribute("value"),"0");
 if(process.env.ZZC_PICKER_SCREEN) await page.screenshot({path:process.env.ZZC_PICKER_SCREEN});
 await running.evaluate(el=>el.click());
 await page.evaluate(()=>window.releases.t());
 await page.getByText("已提交，平台审核中",{exact:true}).waitFor();
 await page.waitForFunction(()=>window.sent.join()==="t,x");
 await page.evaluate(()=>window.releases.x());
 await page.getByText("待人工发布，未提交",{exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.sent),["t","x"]);
 assert.equal(await page.getByRole("progressbar",{name:/已处理平台进度/}).getAttribute("value"),"3");
 assert.ok(await page.getByText("已发布",{exact:true}).isVisible());
 console.log("PASS: 三平台勾选、独立进度、双击防护、审核/发布/人工分别显示，零真实提交");
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
