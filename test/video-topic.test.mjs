import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { apply } from "../dsh/workbench.mjs";
import { createVideoTopic, youtubeWatch } from "../src/video-topic.mjs";
import { createWorkbench } from "../src/api.mjs";
const exec = promisify(execFile);

async function bind(t, fn) {
  const s = http.createServer(fn);
  await new Promise(resolve=>s.listen(0,"127.0.0.1",resolve));
  t.after(()=>{ s.closeAllConnections(); s.close(); });
  return "http://127.0.0.1:"+s.address().port;
}

test("video source canonicalizes only exact YouTube watch links",()=>{
  assert.equal(youtubeWatch("https://youtu.be/17N1DfNdus0?t=4"),"https://www.youtube.com/watch?v=17N1DfNdus0");
  for (const bad of ["http://youtube.com/watch?v=17N1DfNdus0","https://user@youtube.com/watch?v=17N1DfNdus0",
    "https://youtube.com.evil/watch?v=17N1DfNdus0","http://169.254.169.254","https://youtube.com:3000/watch?v=17N1DfNdus0",
    "https://youtube.com/redirect?v=17N1DfNdus0","https://youtube.com/watch?v=17N1DfNdus0&v=evil","file:///etc/passwd"]) {
    assert.throws(()=>youtubeWatch(bad));
  }
});

test("workbench route: extension metadata only, MP4 frames and ASR, model-stage retry, three selectable angles, no publish",async t=>{
  try { await exec("ffmpeg",["-version"]); await exec("ffprobe",["-version"]); }
  catch { t.skip("FFmpeg/ffprobe not installed"); return; }
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"zzc-video-topic-test-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,"fixture.mp4"), silent=path.join(root,"no-audio.mp4");
  const generate = ["-hide_banner","-loglevel","error","-f","lavfi","-i","testsrc2=size=160x90:rate=10"];
  await exec("ffmpeg",[...generate,"-f","lavfi","-i","sine=frequency=220","-c:v","mpeg4","-c:a","aac","-t","4",file]);
  await exec("ffmpeg",[...generate,"-c:v","mpeg4","-t","4",silent]);
  const asr=path.join(root,"asr");
  await fs.writeFile(asr,'#!/bin/sh\nprintf \'%s\\n\' \'{"segments":[{"start":0.2,"end":1,"text":"这是测试的音频证据"}]}\'\n',{mode:0o700});
  const requests = [];
  let stage = 0;
  const gateway = await bind(t,async(req,res)=>{
    const body=[];
    for await (const chunk of req) body.push(chunk);
    requests.push({url:req.url,key:req.headers.authorization,body:JSON.parse(Buffer.concat(body))});
    stage++;
    if(stage===2) return res.writeHead(502).end();
    const output=stage===1 ? {visual:[{frame:1,evidence:"首格色条"},{frame:5,evidence:"中间格图案"}],
      audio:[{segment:1}],unknowns:"测试片段，不能确认其他内容"} : {angles:["画面角度","音频角度","核验角度"]};
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(output)},finish_reason:"stop"}]}));
  });
  for (const [key,value] of Object.entries({ZZC_DATA_DIR:root,ZZC_VIDEO_ASR:asr,ZZC_VIDEO_API_BASE:gateway+"/v1",ZZC_VIDEO_API_KEY:"fixture-secret"})) {
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{ if(old===undefined) delete process.env[key]; else process.env[key]=old; });
  }

  let handler;
  const origin=await bind(t,(req,res)=>handler(req,res));
  apply({newsCreative:{createAngles(){ throw Error("text-only generation must never run"); }},
    connection:{admit:()=>({})}, webServer:{getOrigin:()=>origin,register:x=>{handler=x.handler;},tapIndex(){}},on(){}});
  const send = async (action,payload={},bearer)=>{
    const response = await fetch(origin+"/news/"+(bearer!==undefined?"extension":"api"),{method:"POST",
      headers:{"Content-Type":"application/json",Origin:origin,...(bearer ? {Authorization:"Bearer "+bearer}:{})},
      body:JSON.stringify({action,payload})});
    return {status:response.status,body:await response.json()};
  };
  const get = async id => (await send("get",{id})).body;
  async function until(id, predicate) {
    for(let i=0;i<200;i++) {
      const article=await get(id);
      if(predicate(article)) return article;
      await wait(50);
    }
    assert.fail("waited for queued video workflow "+JSON.stringify(await get(id)));
  }
  assert.match(await (await fetch(origin+"/news/")).text(),/新建视频选题/);
  const {body:{code}}=await send("extension_pair");
  const {body:{token}}=await send("pair",{code},"");
  const post={url:"https://x.com/BollFILMS/status/2132106244181672335",kind:"youtube",author:"BollFILMS",
    youtubeUrl:"https://youtu.be/17N1DfNdus0",text:"原帖测试",replies:["未经确认的旧字段不能入库"]};
  const replies = [{url:"https://x.com/reader/status/123",author:"@reader",text:"仅用于观察讨论焦点"}];
  assert.equal((await send("video_capture",{post},"wrong")).status,401);
  assert.equal((await send("video_capture",{post,url:"https://youtu.be/17N1DfNdus0"},token)).status,400);
  const {body:task,status}=await send("video_capture",{post},token);
  assert.equal(status,202);
  assert.equal(task.workflow,"video_topic_v1");
  assert.equal(task.status,"uploaded");
  assert.equal(task.video.post.youtubeUrl,"https://www.youtube.com/watch?v=17N1DfNdus0");
  assert.equal(task.video.post.replies,undefined);
  assert.deepEqual(task.video.post.replyContext, {status:"not_collected",replies:[]});
  const unverified = await send("video_capture", {post:{...post,replyContext:{sourceUrl:post.url,status:"sampled",replies}}},token);
  assert.equal(unverified.status,202);
  assert.deepEqual((await get(unverified.body.id)).video.post.replyContext,{status:"not_collected",replies:[]});
  assert.equal(requests.length,0);
  const bytes=(await fs.readFile(file)).toString("base64");
  assert.equal((await send("video_provide",{id:task.id,base64:bytes,filename:"fixture.mp4"})).status,200);
  const failed=await until(task.id,a=>a.status==="uploaded" && a.error);
  assert.match(failed.error,/HTTP 502/);
  const cache=path.join(root,"articles",task.id,"video-evidence");
  const sheet=(await fs.stat(path.join(cache,"frames.jpg"))).mtimeMs;
  assert.equal((await send("video_retry",{id:task.id})).status,200);
  const done=await until(task.id,a=>a.status==="choose_angle");
  assert.equal(requests.length,3);
  assert.equal((await fs.stat(path.join(cache,"frames.jpg"))).mtimeMs,sheet);
  assert.equal(requests[0].url,"/v1/chat/completions");
  assert.equal(requests[0].key,"Bearer fixture-secret");
  assert.equal(requests[0].body.model,"group/zen");
  assert.ok(requests[0].body.messages[1].content[1].image_url.url.startsWith("data:image/jpeg;base64,"));
  assert.equal(typeof requests[2].body.messages[1].content,"string");
  assert.doesNotMatch(JSON.stringify(requests), /原帖测试|仅用于观察讨论焦点/);
  assert.equal(done.videoCard.audio[0].evidence,"这是测试的音频证据");
  assert.equal(done.videoCard.visual.length,2);
  assert.match((await send("video_sheet",{id:task.id})).body.dataUrl,/^data:image\/jpeg;base64,/);
  assert.equal(done.angles.length,3);
  assert.doesNotMatch(JSON.stringify(done),/fixture-secret/);
  assert.equal((await send("video_select",{id:task.id,angleIndex:1})).body.angleIndex,1);
  assert.equal((await send("publish",{id:task.id})).status,400);
  const bad=(await send("video_create",{base64:(await fs.readFile(silent)).toString("base64")})).body;
  assert.match((await until(bad.id,a=>a.status==="uploaded" && a.error)).error,/缺少音频轨/);
  assert.equal(requests.length,3);
});

test("abandoned startup lock becomes explicitly retryable without a background model call",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-video-recover-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const id="188f5fe6-e52c-405a-ad40-cbe63bbeb679";
  const dir=path.join(root,"articles",id), lock=dir+".lock";
  await fs.mkdir(dir,{recursive:true});
  const task={id,workflow:"video_topic_v1",video:{kind:"local"},status:"angles_queued",angles:[],versions:[]};
  await fs.writeFile(path.join(dir,"article.json"),JSON.stringify(task));
  await fs.mkdir(lock);
  let calls=0;
  const app=createWorkbench({root,analyzeVideo:async()=>{calls++; return {card:null,angles:["一","二","三"]};}});
  await app.resumeCaptures();
  await wait(80);
  assert.equal((await app.dispatch("get",{id})).status,"angles_queued");
  const stale=new Date(Date.now()-60000);
  await fs.utimes(lock,stale,stale);
  const recovered=(await app.dispatch("list")).articles[0];
  assert.equal(recovered.status,"uploaded");
  assert.match(recovered.error,/重试/);
  assert.equal(calls,0);
  await app.dispatch("video_retry",{id});
  for(let i=0;i<30 && (await app.dispatch("get",{id})).status!=="choose_angle";i++) await wait(20);
  assert.equal((await app.dispatch("get",{id})).status,"choose_angle");
  assert.equal(calls,1);
});

test("out-of-range cached or fresh ASR cannot warrant an audio claim",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-video-bad-asr-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const cache=path.join(dir,"video-evidence");
  await fs.mkdir(cache);
  for(const f of ["input.mp4","video-evidence/audio.wav","video-evidence/frames.jpg"]) await fs.writeFile(path.join(dir,f),"synthetic");
  await fs.writeFile(path.join(cache,"extracted-v1.json"),JSON.stringify({duration:4,frames:[0.5,1.5]}));
  await fs.writeFile(path.join(cache,"asr-v1.json"),JSON.stringify({segments:[{start:4.1,end:4,text:"stale backwards interval"}]}));
  const asr=path.join(dir,"asr");
  await fs.writeFile(asr,"#!/bin/sh\ncat <<'EOF'\n"+JSON.stringify({segments:[{start:4.1,end:4.2,text:"outside interval"}]})+"\nEOF\n",{mode:0o700});
  let calls=0;
  const analyze=createVideoTopic({env:{ZZC_VIDEO_ASR:asr,ZZC_VIDEO_API_BASE:"http://127.0.0.1:1/v1",ZZC_VIDEO_API_KEY:"fixture"},
    fetcher:async()=>{calls++;throw Error("no invalid evidence may reach a gateway");}});
  await assert.rejects(analyze(dir,{}),/ASR 时间戳或内容无效/);
  assert.equal(calls,0);
  await assert.rejects(fs.stat(path.join(cache,"asr-v1.json")), {code:"ENOENT"});
});

test("a text-only gateway cannot supply speech when local ASR is unavailable",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-video-no-asr-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const cache=path.join(dir,"video-evidence");
  await fs.mkdir(cache);
  for(const f of ["input.mp4","video-evidence/audio.wav","video-evidence/frames.jpg"]) await fs.writeFile(path.join(dir,f),"synthetic");
  await fs.writeFile(path.join(cache,"extracted-v1.json"),JSON.stringify({duration:4,frames:[0.5,1.5]}));
  let calls=0;
  const analyze=createVideoTopic({env:{ZZC_VIDEO_API_BASE:"http://127.0.0.1:1/v1",ZZC_VIDEO_API_KEY:"fixture"},
    fetcher:async()=>{
      const content= calls++===0 ? {visual:[{frame:1,evidence:"first frame"},{frame:2,evidence:"second frame"}],
        audio:[{at:1,evidence:"invented speech"}],unknowns:"unverified"} : {angles:["一","二","三"]};
      return Response.json({choices:[{message:{content:JSON.stringify(content)}}]});
    }});
  await assert.rejects(analyze(dir,{}),/本地 ASR.*待人工核验/);
  assert.equal(calls,0);
});

test("previous unproven speech, invalid transcript intervals and positional replies are not served as evidence",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-video-legacy-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  for(const [index,card] of [
    {audioMethod:"model_audio",duration:4,audio:[{at:1,evidence:"Previously fabricated"}]},
    {audioMethod:"local_asr",duration:4,audio:[{at:4.1,end:4,evidence:"Invalid interval"}]},
  ].entries()) {
    const id="188f5fe6-e52c-405a-ad40-cbe63bbeb67"+index;
    const dir=path.join(root,"articles",id);
    await fs.mkdir(dir,{recursive:true});
    const video={kind:"local",post:{replyContext:{status:"sampled",replies:[{text:"Unrelated adjacent card"}]}}};
    await fs.writeFile(path.join(dir,"article.json"),JSON.stringify({id,workflow:"video_topic_v1",video,
      videoCard:card,status:"choose_angle",angles:["Derived unsafely"],angleIndex:0,versions:[]}));
    const workbench=createWorkbench({root});
    const article=await workbench.dispatch("get",{id});
    assert.equal(article.status,"uploaded");
    assert.match(article.error,/未经核实/);
    assert.deepEqual(article.angles,[]);
    assert.equal(article.videoCard,undefined);
    assert.deepEqual(article.video.post.replyContext,{status:"not_collected",replies:[]});
  }
});
