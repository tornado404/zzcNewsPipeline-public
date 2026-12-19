import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { checkEnglish } from "./x-content.mjs";

export const maxIllustrations = 4;
export const digest = data => createHash("sha256").update(data).digest("hex");

export function checkCount(count) {
  if (count !== "auto" && !(Number.isInteger(count) && count >= 0 && count <= maxIllustrations))
    throw Error("正文配图数量无效");
  return count;
}

export function validatePlan(plan, paragraphs, count = "auto", english = false) {
  checkCount(count);
  if (!Array.isArray(plan) || plan.length > maxIllustrations ||
      (count !== "auto" && plan.length !== count))
    throw Error("正文配图数量与要求不符");
  const positions = new Set();
  for (const item of plan) {
    if (!Number.isInteger(item?.after) || item.after < 1 || item.after > paragraphs.length || positions.has(item.after))
      throw Error("每张正文配图需对应不同的有效段落");
    positions.add(item.after);
    if (typeof item.brief !== "string" || !item.brief.trim() || item.brief.length > 2000)
      throw Error("正文配图说明无效");
    if (english) checkEnglish(item.brief, "正文配图说明");
  }
  return [...plan].sort((a,b) => a.after - b.after);
}

export function checkAssets(images, cover, english) {
  const seen = new Set([digest(cover)]);
  for (const item of images) {
    if (!Buffer.isBuffer(item.image) || !item.image.length || item.image.length > 5 * 1024 * 1024 ||
        !["image/jpeg","image/png"].includes(item.imageType) || typeof item.imageText !== "string")
      throw Error("正文配图缺失或无效");
    if (english && item.imageText) checkEnglish(item.imageText,"正文配图文字");
    const hash = digest(item.image);
    if (seen.has(hash)) throw Error("封面与正文配图不能重复");
    seen.add(hash);
  }
}

export async function saveIllustrations(dir, images) {
  const entries = [];
  for (const [index,{after,brief,image,imageType,imageText}] of images.entries()) {
    const id = "inline-" + (index+1);
    const file = id + (imageType === "image/png" ? ".png" : ".jpg");
    await fs.writeFile(path.join(dir,file), image, {mode:0o600});
    entries.push({id,file,after,brief,imageText,sha256:digest(image)});
  }
  return entries;
}

export async function readIllustration(dir, item) {
  if (!item || !/^inline-[1-4]\.(png|jpg)$/.test(item.file)) throw Error("正文配图不存在");
  const image = await fs.readFile(path.join(dir, item.file));
  if (digest(image) !== item.sha256) throw Error("正文配图已变化，请重新核对");
  return image;
}

// Generated images belong to a version. Imported originals belong to the article.
export function layout(v, sources = []) {
  const originals = (v.bodyImages || []).map(({id,after}) => {
    const source = sources.find(x => x.id === id);
    if (!source) throw Error("找不到对应的来源原图");
    return {id,after,file:"../source-assets/"+source.file,source:true,caption:source.caption || ""};
  });
  return [...originals, ...(v.illustrations || [])].sort((a,b)=>a.after-b.after);
}

export function articleMarkdown(v, sources) {
  const images = layout(v, sources);
  const parts = ["# " + v.title];
  const cover = images.find(x=>x.id===v.coverImageId);
  if (!cover) parts.push("![](" + v.imageFile + ")");
  for(let i=0;i<=v.paragraphs.length;i++){
    if(i) parts.push(v.paragraphs[i-1]);
    for (const img of images.filter(x=>x.after===i)){
      parts.push("![]("+img.file+")");
      if(img.caption) parts.push(img.caption);
    }
  }
  return parts.join("\n\n")+"\n";
}
