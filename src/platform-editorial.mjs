import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { parse } from "yaml";
import { dshHome } from "./paths.mjs";
import { platformNames, platformPresets, builtinSkills } from "./platform-presets.mjs";

const maxSkillBytes=32_768, maxPicked=3;
const safeName=/^[a-z0-9][a-z0-9-]{0,63}$/;
const writingSkill=/(?:writing|copywriting|editorial|storytelling|brand.voice|unslop|humaniz|小红书|推文|头条|文案|写作|编辑风格)/i;
const ensure=(ok,message)=>{if(!ok)throw Error(message);};
const publicSkill=({body,...row})=>row;
const presets = channel => platformPresets[channel];
const within=(parent,child)=>child.startsWith(parent+path.sep);

async function installed(name, home) {
  if(!safeName.test(name))return null;
  const root=path.join(home,"skills");
  const folder=path.join(root,name);
  try{
    const base=await fs.realpath(folder);
    const allowed=[root,path.join(os.homedir(),".config/magpie/library/skills"),
      path.join(os.homedir(),".agents/skills"),path.join(os.homedir(),".codex/skills")];
    const canonical=await Promise.all(allowed.map(dir=>fs.realpath(dir).catch(()=>null)));
    if(!canonical.some(dir=>dir&&within(dir,base)))return null;
    const fp=await fs.open(path.join(base,"SKILL.md"),constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try{
      const stat=await fp.stat();
      if(!stat.isFile()||stat.size<1||stat.size>maxSkillBytes)return null;
      const buffer=Buffer.alloc(maxSkillBytes+1);
      const {bytesRead}=await fp.read(buffer,0,buffer.length,0);
      if(bytesRead>maxSkillBytes)return null;
      const text=buffer.toString("utf8",0,bytesRead);
      const match=text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/);
      if(!match)return null;
      const meta=parse(match[1],{logLevel:"silent",maxAliasCount:0});
      if(meta?.name!==name||typeof meta.description!=="string"||meta["user-invocable"]===false||
        !writingSkill.test(name+" "+meta.description))return null;
      return {id:"dsh:"+name,name,title:name,description:meta.description.trim().slice(0,220),body:match[2].trim(),source:"本机 DSH"};
    }finally{await fp.close();}
  }catch{return null;}
}

export function createPlatformEditorial({root,home=dshHome(),readJson,atomicWrite,withLock}) {
  const file=path.join(root,"platform-editorial.json");
  async function stored(){
    try{return await readJson(file);}
    catch(error){if(error.code==="ENOENT")return {};throw error;}
  }
  const effective=(saved,channel)=>saved[channel]||{...presets(channel),revision:null};
  async function skill(id){
    if (typeof id!=="string") return null;
    return builtinSkills.find(x=>x.id===id) || (id.startsWith("dsh:") ? installed(id.slice(4),home) : null);
  }
  async function list(){
    const entries=await fs.readdir(path.join(home,"skills")).catch(error=>{if(error.code==="ENOENT")return [];throw error;});
    const selected=await Promise.all(entries.filter(x=>safeName.test(x)).slice(0,500).map(x=>installed(x,home)));
    const saved=await stored();
    return {channels:Object.fromEntries(Object.keys(platformNames).map(k=>[k,effective(saved,k)])),
      defaults:platformPresets,skills:[...builtinSkills,...selected.filter(Boolean)].map(publicSkill)};
  }
  async function save(payload){
    const {channel,revision,writing,visuals,skillIds}=payload;
    ensure(Object.hasOwn(platformNames,channel),"不支持的平台");
    ensure(typeof writing==="string"&&writing.length<=4000&&typeof visuals==="string"&&visuals.length<=1800,
      "文案提示最多 4000 字，配图提示最多 1800 字");
    ensure(Array.isArray(skillIds)&&skillIds.length<=maxPicked&&new Set(skillIds).size===skillIds.length,
      "每个平台最多选择 3 项不重复的 Skill");
    await fs.mkdir(root,{recursive:true,mode:0o700});
    return withLock(root,async()=>{
      const saved=await stored(), previous=effective(saved,channel);
      ensure(previous.revision===revision,"平台配置已被另一个页面更新，请刷新并核对");
      const resolved=await Promise.all(skillIds.map(skill));
      ensure(resolved.every(Boolean),"选中的 Skill 不在可用列表，请刷新后重新选择");
      ensure(new Set(resolved.map(k=>k.name)).size===resolved.length,"两个同名 Skill 不能同时启用");
      const next={ writing:writing.trim(),visuals:visuals.trim(),skillIds,revision:randomUUID() };
      saved[channel]=next;
      await atomicWrite(file,saved);
      return next;
    });
  }
  async function forRun(channel,{coverOnly=false}={}){
    if(!Object.hasOwn(platformNames,channel))return undefined;
    const current=effective(await stored(),channel);
    const skills=coverOnly?[]:await Promise.all(current.skillIds.map(skill));
    ensure(skills.every(Boolean),"有选中的 Skill 已不可用，请在「平台风格」重新选择");
    return {...current,skills};
  }
  return {list,save,forRun};
}
