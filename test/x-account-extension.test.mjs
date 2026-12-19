import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../extension/background.js", import.meta.url), "utf8");
const sender = { id:"extension", frameId:0, url:"http://127.0.0.1:3088/news/?article=x", tab:{windowId:4} };
function setup({token="a".repeat(64), tabs=[{id:3,status:"complete",url:"https://x.com/home",windowId:4}], href="/test_x", path="/home", origin="http://127.0.0.1:3088", valid=true, conflicting=false}={}) {
  const calls=[]; let onMessage;
  const event={ addListener() {} };
  const chrome={ action:{onClicked:event}, contextMenus:{onClicked:event},
    runtime:{id:"extension",onInstalled:event,onMessage:{addListener(f){onMessage=f;}}},
    storage:{local:{get:async()=>({origin,token})}},
    tabs:{query:async filters=>{calls.push(["tabs",filters]);return tabs;}},
    scripting:{executeScript:async ({target,func})=>{
      calls.push(["script",target.tabId]);
      const h=conflicting && target.tabId===4?"/other_x":href;
      const ctx={location:{origin:"https://x.com",pathname:path},document:{querySelector(sel){
        if(sel.includes("Profile_Link") && h) return {getAttribute:()=>h};
        if(sel.includes("Switcher") && h) return {};
        return null;
      }}};
      return [{result:vm.runInNewContext("("+func.toString()+")()",ctx)}];
    }}
  };
  const fetch=async(url,opts)=>{calls.push(["ping",url,JSON.parse(opts.body).action]);
    assert.equal(opts.redirect,"error"); assert.equal(opts.credentials,"omit");
    return {ok:valid,status:valid?200:401,json:async()=>({connected:true})};
  };
  vm.runInNewContext(source,{chrome,URL,fetch,AbortSignal});
  return {calls,check:sender=>new Promise(resolve=>assert.equal(onMessage({action:"check-x-account"},sender,resolve),true))};
}
test("reads only the X tab in the paired workbench window",async()=>{
  const s=setup(); const r=await s.check(sender);
  assert.equal(r.status,"signed_in"); assert.equal(r.account,"@test_x");
  assert.deepEqual(s.calls.map(x=>x[0]),["ping","tabs","script"]);
});
test("rejects other origins, frames, missing or revoked pairing before looking at X",async()=>{
  for(const [opts,input] of [[{}, {...sender,frameId:1}], [{}, {...sender,url:"http://127.0.0.1:3060/news/"}], [{token:null},sender], [{valid:false},sender]]) {
    const s=setup(opts); assert.equal((await s.check(input)).status,"unpaired"); assert.equal(s.calls.some(x=>x[0]==="tabs"),false);
  }
});
test("distinguishes no tab, login redirect, missing selectors and mixed accounts",async()=>{
  for(const [opts,want] of [[{tabs:[]},"no_tab"],[{path:"/i/flow/login",href:null},"signed_out"],[{href:null},"unknown"],[{tabs:[{id:3,status:"complete",url:"https://x.com/home",windowId:4},{id:4,status:"complete",url:"https://x.com/home",windowId:4}],conflicting:true},"conflict"]])
    assert.equal((await setup(opts).check(sender)).status,want);
});
