import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const script = await readFile(new URL("../extension/x-video-extract.js",import.meta.url),"utf8");
function card(id,{link,external,video,ad,quotedLink,genericQuote=false}={}) {
  const a = {
    parentElement:{closest:()=>null},
    closest:()=>null,
    querySelector:()=>ad ? {} : null,
  };
  const node = (attributes={}, kind) => ({
    href:attributes.href,
    innerText:attributes.text,
    getAttribute:key=>attributes[key] || null,
    closest:selector=>{
      if(selector.startsWith("article")) return a;
      if(selector.includes('[data-testid="quoteTweet"]') && kind==="quote") return {};
      if(selector.includes('[role="link"]') && kind==="richQuote") return {};
      if(selector.startsWith('[data-testid="card.wrapper"]')) return (kind==="link" || kind==="richQuote") ? {} : null;
      if(selector.startsWith('[data-testid="videoComponent"]')) return kind==="video" ? {} : null;
      return null;
    },
    querySelector:()=>kind==="time" ? {} : null,
  });
  const time=node({href:"https://x.com/Film/status/"+id},"time");
  const outbound=link || external ? [node({href:link || "https://t.co/unresolved"},"link")] : [];
  const quote=quotedLink ? [node({href:quotedLink},genericQuote ? "richQuote" : "quote")] : [];
  const deceptive= genericQuote ? [node({text:"quoted content only"},"richQuote")] : [];
  a.querySelectorAll=selector=>({
    'a[href*="/status/"]':[time],
    'a[href]':[time,...outbound,...quote],
    '[data-testid="User-Name"]':[...deceptive,node({text:"Film"})],
    '[data-testid="tweetText"]':[...deceptive,node({text:"main body "+id})],
    '[data-testid="videoPlayer"],video':video ? [node({}, "video")] : [],
  })[selector] || [];
  return a;
}
const run = cards => vm.runInNewContext(script,{URL,location:{pathname:"/Film/status/123",origin:"https://x.com"},
  document:{querySelector:()=>({querySelectorAll:()=>cards})}});
const link="https://youtu.be/17N1DfNdus0";
test("metadata collector distinguishes original attached media from exact YouTube link",()=>{
  assert.equal(run([card(123,{video:true}),card(456,{link})]).kind,"attached");
  const result=run([card(123,{link}),card(456,{video:true})]);
  assert.equal(result.kind,"youtube");
  assert.equal(result.youtubeUrl,"https://www.youtube.com/watch?v=17N1DfNdus0");
  assert.equal(result.text,"main body 123");
  assert.equal(result.replies,undefined);
});
test("metadata collector ignores unresolved redirects, other posts, quoted links and ads",()=>{
  assert.equal(run([card(123,{external:true,quotedLink:link}),card(456,{link})]).kind,"unverified");
  assert.equal(run([card(123,{ad:true,link}),card(123,{quotedLink:link}),card(456,{link})]).kind,"none");
  assert.throws(()=>run([card(123,{ad:true,link}),card(456,{link})]),/未确认原帖/);
});

test("generic role-link quote is not evidence of root author, body, or video",()=>{
  const result=run([card(123,{genericQuote:true,quotedLink:link}),card(456,{video:true})]);
  assert.deepEqual({...result},{url:"https://x.com/Film/status/123",kind:"none",author:"Film",text:"main body 123"});
});
