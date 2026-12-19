import {draftAngle} from "./shared-angle.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { articleMarkdown, digest, readIllustration } from "./illustrations.mjs";

const explicitCover = /^(?:(?:请|帮我|先|只|仅|把这篇的)\s*)*(?:重新(?:生成|制作|绘制|设计|更新|重画|做)|重画|重做|更换|换|更新)(?:一下|一张|新的)?\s*(?:文章(?:的)?)?(?:封面(?:图)?|首图|首页图)(?:\s*(?:[，,、。；;]\s*)?(?:正文(?:和配图)?(?:不变|别动|不动)|保留(?:原)?正文(?:和配图)?|其他(?:保持不变|不改|不动)))?[。！!\s]*$/u;
export const isCoverOnly = input => typeof input==="string" && explicitCover.test(input.trim());

export async function replaceCover({dir,article,generate,observe=()=>{},save}) {
  const v=article.versions.at(-1);
  const {image,imageType,imageText}=await generate({title:v.title,paragraphs:v.paragraphs,channel:article.channel,observe});
  if(!Buffer.isBuffer(image)||!image.length||!["image/png","image/jpeg"].includes(imageType))
    throw Object.assign(Error("DSH 生图未返回可用封面，原稿已保留"),{code:"image_result"});
  const coverHash=digest(image);
  if(coverHash===v.coverHash)throw Object.assign(Error("新首图与原图相同，未新增版本"),{code:"image_unchanged"});
  const version=v.version+1, assetDir="v"+version+"-"+randomUUID().slice(0,8);
  const previous=path.join(dir,v.assetDir), out=path.join(dir,assetDir);
  const next={...v,sharedAngle:draftAngle(article)??undefined,version,assetDir,imageFile:imageType==="image/png"?"illustration.png":"illustration.jpg",
    coverHash,imageText,createdAt:new Date().toISOString(),instruction:"只重新生成首图，保留正文和配图"};
  delete next.coverImageId;
  await fs.mkdir(out,{mode:0o700});
  let committed=false;
  try{
    await fs.writeFile(path.join(out,next.imageFile),image,{flag:"wx",mode:0o600});
    for(const entry of next.illustrations||[])
      await fs.writeFile(path.join(out,entry.file),await readIllustration(previous,entry),{flag:"wx",mode:0o600});
    await fs.writeFile(path.join(out,"article.md"),articleMarkdown(next,article.sourceImages||[]),{flag:"wx",mode:0o600});
    await save(next);
    committed=true;
  }finally{
    if(!committed)await fs.rm(out,{force:true,recursive:true});
  }
}
