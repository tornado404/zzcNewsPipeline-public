import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

const xHosts = new Set(['x.com','twitter.com']);
function checked(raw, hosts, pathname) {
  if (typeof raw !== 'string' || raw.length > 2048) throw Error('X 来源链接无效');
  const u = new URL(raw);
  if (u.protocol !== 'https:' || !hosts.has(u.host) || u.username || u.password || !pathname.test(u.pathname))
    throw Error('X 来源链接无效');
  return u;
}
const post = /^\/(?:[A-Za-z0-9_]+\/status|i\/web\/status)\/\d+(?:\/.*)?$/;
const article = /^\/(?:i\/(?:article|articles)|[A-Za-z0-9_]+\/article)\/\d+\/?$/;
const cdn = new Set(['pbs.twimg.com']);
const media = /^\/(?:media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\/[A-Za-z0-9_./-]+$/;
const bounded = (value, max) => {
  if (typeof value !== 'string' || value.length > max) throw Error('X 采集字段超出允许长度');
  return value;
};
export function xSnapshot(url, input) {
  checked(url,xHosts,/^\//);
  if (!post.test(new URL(url).pathname) && !article.test(new URL(url).pathname)) throw Error('来源不是 X 帖子或长文章');
  const {author='',articleUrl='',blocks,replies,completion,initialReplies=0,expandClicks=0,replyClicks=0,warning=''}=input;
  if (!Array.isArray(blocks) || blocks.length > 400 || !Array.isArray(replies) || replies.length>80 ||
      !['settled','limit','article-only'].includes(completion)) throw Error('X 采集结构无效');
  const count = n => { if(!Number.isSafeInteger(n)||n<0||n>1000) throw Error('X 采集计数无效'); return n; };
  return {
    author:bounded(author,300), articleUrl:articleUrl ? checked(articleUrl,xHosts,article).href : '',
    blocks:blocks.map(b=>{
      if (b?.type==='image') {
        const u=checked(b.url,cdn,media);
        const fmt=u.searchParams.get('format');
        u.search=''; u.hash='';
        if (['jpg','jpeg','png'].includes(fmt)) u.searchParams.set('format',fmt);
        u.searchParams.set('name','large');
        return {type:'image',url:u.href,text:bounded(b.text||'',500)};
      }
      if (!['paragraph','heading','code','quote','list'].includes(b?.type)) throw Error('X 正文块类型无效');
      return {type:b.type,text:bounded(b.text,200000)};
    }),
    replies:replies.map(r=>({author:bounded(r.author,300),text:bounded(r.text,3500),url:checked(r.url,xHosts,post).href})),
    completion,initialReplies:count(initialReplies),expandClicks:count(expandClicks),
    replyClicks:count(replyClicks),warning:bounded(warning,500),
  };
}
const maxImageBytes=2*1024*1024;
// Node fetch does not inherit the desktop's system HTTPS proxy on macOS.
// Keep this adapter scoped to the already validated public X image CDN.
async function desktopProxy() {
  if (process.platform !== 'darwin') return null;
  try {
    const {stdout}=await run('/usr/sbin/scutil',['--proxy'],{timeout:1500,maxBuffer:16384});
    const host=stdout.match(/^[ \t]*HTTPSProxy : (127\.0\.0\.1|localhost)[ \t]*$/m)?.[1];
    const port=Number(stdout.match(/^[ \t]*HTTPSPort : (\d+)[ \t]*$/m)?.[1]);
    return /^[ \t]*HTTPSEnable : 1[ \t]*$/m.test(stdout)&&host&&port>=1&&port<=65535 ? 'http://'+host+':'+port : null;
  } catch { return null; }
}
async function proxyImage(url,proxy) {
  const {stdout}=await run('/usr/bin/curl',['--disable','--silent','--show-error','--fail','--max-time','7',
    '--max-filesize',String(maxImageBytes),'--proto','=https','--proxy',proxy,'--write-out','\n%{http_code}\n%{content_type}','--',url],
    {encoding:'buffer',timeout:8500,maxBuffer:maxImageBytes+1024});
  const tail=stdout.lastIndexOf(10);
  const status=stdout.lastIndexOf(10,tail-1);
  if(status<0||tail<0) throw Error('X 图片响应不可用');
  return new Response(stdout.subarray(0,status),{status:Number(stdout.subarray(status+1,tail)),headers:{'content-type':stdout.subarray(tail+1).toString()}});
}
const imageId=url=>'x-'+createHash('sha256').update(url).digest('hex').slice(0,24);
export const xImageId=imageId;
export async function saveXImages(dir,excerpts,fetchImage) {
  const images=new Map();
  for(const excerpt of excerpts) for(const block of excerpt.x?.blocks||[])
    if(block.type==='image' && !images.has(block.url)) images.set(block.url,block);
  if(!images.size) return {sourceImages:[],missingImages:0};
  const assetDir=path.join(dir,'source-assets');
  await fs.mkdir(assetDir,{recursive:true,mode:0o700});
  const list=[...images.values()].slice(0,16);
  const out=[];
  const proxy=fetchImage ? null : await desktopProxy();
  fetchImage ||= proxy ? url=>proxyImage(url,proxy) : fetch;
  async function save(block) {
    const response=await fetchImage(block.url,{signal:AbortSignal.timeout(7000),redirect:'error',credentials:'omit'});
    const type=response.headers.get('content-type')?.split(';')[0];
    if(!response.ok || !['image/jpeg','image/png'].includes(type) || Number(response.headers.get('content-length'))>maxImageBytes || !response.body) {
      await response.body?.cancel();
      throw Error('X 图片不可用');
    }
    const parts=[];
    let size=0;
    for await (const part of response.body) {
      size+=part.length;
      if(size>maxImageBytes) throw Error('X 图片超过 2 MiB');
      parts.push(part);
    }
    const bytes=Buffer.concat(parts);
    const png=bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
    const jpg=bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'));
    if(!(png&&type==='image/png') && !(jpg&&type==='image/jpeg')) throw Error('X 图片类型不匹配');
    const id=imageId(block.url);
    const digest=createHash('sha256').update(bytes).digest('hex').slice(0,16);
    const file=id+'-'+digest+(png?'.png':'.jpg');
    try { await fs.writeFile(path.join(assetDir,file),bytes,{flag:'wx',mode:0o600}); }
    catch (error) { if(error.code!=='EEXIST') throw error; }
    return {id,file,alt:block.text,sourceType:'x'};
  }
  for(let i=0;i<list.length;i+=4) out.push(...await Promise.allSettled(list.slice(i,i+4).map(save)));
  const sourceImages=out.filter(x=>x.status==='fulfilled').map(x=>x.value);
  return {sourceImages,missingImages:images.size-sourceImages.length};
}
