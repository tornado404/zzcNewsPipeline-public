import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const script=await readFile(new URL('../extension/x-extract.js',import.meta.url),'utf8');
const node=(innerText='', attrs={})=>({innerText,isConnected:true,getAttribute:k=>attrs[k]??null,querySelector:()=>null,querySelectorAll:()=>[]});
function mockCard(id, author, initial, { promoted=false }={}){
  const body=node(initial);
  const user=node(author);
  const link=node('',{href:'/person/status/'+id});
  const card=node();
  card.querySelector=s=>s.includes("promotedIndicator") && promoted ? node("Ad") : ({'[data-testid="User-Name"]':user,'[data-testid="tweetText"]':body}[s]);
  card.querySelectorAll=s=>s.startsWith('a[href*=')?[link]:s.startsWith('[data-testid="tweet-text-show-more-link"]')?card.buttons:[];
  card.buttons=[];
  return {card,body};
}
async function run({main,replies=[],loadMore,root,path='/person/status/123'}){
  let time=0, visible=[main,...replies];
  const timeline=node();
  const more=node('显示更多回复');
  more.click=()=>{visible.push(loadMore);timeline.querySelectorAll=()=>[];};
  timeline.querySelectorAll=()=>loadMore?[more]:[];
  const document={title:'帖子 / X',querySelectorAll:s=>s.startsWith('article')?visible:[],
    querySelector:s=>s.includes('primaryColumn')?timeline:s.includes('twitterArticleReadView')?root:null,
    scrollingElement:{scrollHeight:900}};
  timeline.querySelectorAll=s=>s.startsWith('article')?visible:loadMore?[more]:[];
  if(loadMore) more.click=()=>{visible.push(loadMore);timeline.querySelectorAll=s=>s.startsWith('article')?visible:[];};
  return await vm.runInNewContext(script,{document,URL,location:{pathname:path,origin:'https://x.com'},
    Date:{now:()=>time},setTimeout:(fn,ms)=>{ time+=ms;fn();},window:{innerHeight:900,scrollY:0,scrollBy(){}}});
}
test('expands post text then loads X replies with deduplication',async()=>{
  const a=mockCard('123','作者','前半段');
  const b=mockCard('456','读者','第一条评论');
  const c=mockCard('789','另一位','后加载评论');
  const show=node('显示更多',{'data-testid':'tweet-text-show-more-link'});
  show.click=()=>{ a.body.innerText='前半段\n\n完整结尾'; a.card.buttons=[]; show.isConnected=false; };
  a.card.buttons=[show];
  const out=await run({main:a.card,replies:[b.card,b.card],loadMore:c.card});
  assert.equal(out.expandClicks,1); assert.equal(out.replyClicks,1);
  assert.deepEqual(Array.from(out.blocks,b=>b.text),['前半段','完整结尾']);
  assert.deepEqual(Array.from(out.replies,r=>r.url),['https://x.com/person/status/456','https://x.com/person/status/789']);
});
test('native article keeps paragraph, heading and pbs image in order',async()=>{
  const p=node('首段'); p.tagName='P';
  const h=node('后续小标题'); h.tagName='H2';
  const img=node('',{src:'https://pbs.twimg.com/media/ABC?format=jpg&name=small',alt:'说明'});img.tagName='IMG';
  const root=node();root.children=[p,img,h];
  const u=await run({root,path:'/i/article/999'});
  assert.deepEqual(Array.from(u.blocks,x=>x.type),['paragraph','image','heading']);
  assert.equal(u.blocks[1].url,'https://pbs.twimg.com/media/ABC?format=jpg&name=large');
  assert.equal(u.completion,'article-only');
});

test('excludes promoted cards from the source post and discussion sample',async()=>{
  const ad=mockCard('123','Ad','同链接广告',{promoted:true});
  const a=mockCard('123','作者','真正的原帖');
  const promotedReply=mockCard('456','Ad','不是评论',{promoted:true});
  const b=mockCard('789','读者','正常回复');
  const out=await run({main:ad.card,replies:[a.card,promotedReply.card,b.card]});
  assert.deepEqual(Array.from(out.blocks,b=>b.text),['真正的原帖']);
  assert.deepEqual(Array.from(out.replies,r=>r.text),['正常回复']);
});
