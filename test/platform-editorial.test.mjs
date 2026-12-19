import assert from "node:assert/strict";
import test from "node:test";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createPlatformEditorial } from "../src/platform-editorial.mjs";
import { stageEditorialSkills } from "../src/dsh-editorial-skills.mjs";

test("each platform has an independent prompt and skill; exposes no skill body in discovery and scopes the DSH catalog",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"zzc-editorial-test-"));
  t.after(()=>fs.rm(tmp,{force:true,recursive:true}));
  const root=path.join(tmp,"data"),home=path.join(tmp,"home");
  const local=path.join(home,"skills","custom-x-writing");
  await fs.mkdir(local,{recursive:true});
  await fs.writeFile(path.join(local,"SKILL.md"),
    "---\nname: custom-x-writing\ndescription: Custom English editorial writing\nuser-invocable: true\n---\nZZC_EDITORIAL_BODY_ONLY_FOR_DSH");
  const escaped=path.join(tmp,"escaped");
  await fs.mkdir(escaped);
  await fs.writeFile(path.join(escaped,"SKILL.md"),"---\nname: writing-escape\ndescription: custom writing\n---\nshould not read outside roots");
  await fs.symlink(escaped,path.join(home,"skills","writing-escape"));
  const hidden=path.join(home,"skills","hidden-writing");
  await fs.mkdir(hidden);
  await fs.writeFile(path.join(hidden,"SKILL.md"),"---\nname: hidden-writing\ndescription: custom writing\nuser-invocable: false\n---\nshould not offer");
  const settings=createPlatformEditorial({root,home,readJson:async f=>JSON.parse(await fs.readFile(f,"utf8")),
    withLock:async(_,fn)=>fn(),atomicWrite:async(f,v)=>fs.writeFile(f,JSON.stringify(v))});
  const before=await settings.list();
  assert.equal(before.skills.length,4);
  assert.equal(before.skills.find(x=>x.id==="dsh:custom-x-writing").source,"本机 DSH");
  assert.doesNotMatch(JSON.stringify(before),/ZZC_EDITORIAL_BODY_ONLY_FOR_DSH|writing-escape|hidden-writing/);
  assert.deepEqual(Object.keys(before.channels),["toutiao","x","xiaohongshu"]);
  const change={channel:"x",revision:null,writing:"One concrete takeaway.",visuals:"Wide and clean",skillIds:["dsh:custom-x-writing"]};
  const saved=await settings.save(change);
  assert.equal((await settings.list()).channels.x.writing,change.writing);
  assert.deepEqual((await settings.list()).channels.toutiao,before.channels.toutiao);
  await assert.rejects(settings.save(change),/另一个页面/);
  await assert.rejects(settings.save({...change,revision:saved.revision,skillIds:["dsh:writing-escape"]}),/不在可用/);
  const run=await settings.forRun("x");
  const scope=await stageEditorialSkills(tmp,run.skills);
  assert.equal(scope.prefix,"/custom-x-writing\n\n");
  assert.equal(scope.patch.config.includeDefaultRoots,false);
  const only=scope.patch.config.customSkillDirs[0];
  assert.deepEqual(await fs.readdir(only),["custom-x-writing"]);
  assert.match(await fs.readFile(path.join(only,"custom-x-writing","SKILL.md"),"utf8"),/ZZC_EDITORIAL_BODY_ONLY_FOR_DSH/);
  assert.deepEqual((await settings.forRun("x",{coverOnly:true})).skills,[]);
});
