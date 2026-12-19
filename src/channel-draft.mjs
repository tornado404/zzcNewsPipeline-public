import {draftAngle} from "./shared-angle.mjs";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { articleMarkdown, readIllustration, validatePlan } from "./illustrations.mjs";
import { checkXContent } from "./x-content.mjs";
import { checkXhsContent } from "./xhs-content.mjs";
import { xhsPlainText } from "./xhs-plain.mjs";

const ensure = (ok, msg) => { if (!ok) throw Error(msg); };
export const noWorkingDraft = article => ensure(!article.workingDraft, "这个渠道还有未定稿的编辑，请先确认发布版本");
export function channelDraftPreview(channel, title, paragraphs) {
  return channel === "xiaohongshu"
    ? {title:xhsPlainText(title), paragraphs:paragraphs.map(xhsPlainText)}
    : {title,paragraphs};
}

export async function channelDraft({ action, article, dir, payload, save }) {
  const version = article.versions.at(-1);
  ensure(version && ["preview","needs_login","needs_attention"].includes(article.status) &&
    !article.pendingPublicationAction, "当前状态不能编辑该渠道稿");
  ensure(version.version === payload.version, "稿件版本已变化。请保留当前输入，刷新后核对");
  ensure((article.workingDraft?.revision ?? null) === (payload.revision ?? null), "另一页面已保存此渠道，请保留当前输入并刷新核对");
  if (action === "save_channel_draft") {
    const { title, paragraphs, placements } = payload;
    ensure(typeof title === "string" && title.length <= 300 && Array.isArray(paragraphs) &&
      paragraphs.length <= 200 && paragraphs.every(p=>typeof p==="string") &&
      paragraphs.join("").length <= 50000, "标题或正文超出可保存长度");
    const images = version.illustrations || [];
    ensure(Array.isArray(placements) && placements.length === images.length &&
      images.every(i=>placements.filter(p=>p?.id===i.id && Number.isInteger(p.after) &&
        p.after>=1 && p.after<=Math.max(1,paragraphs.length)).length===1), "请选择有效的配图位置");
    const draft={ title, paragraphs, placements, revision:randomUUID(), updatedAt:new Date().toISOString() };
    article.workingDraft=draft;
    await save(dir,article);
    return { ...draft, preview:channelDraftPreview(article.channel,title,paragraphs) };
  }
  const draft = article.workingDraft;
  ensure(draft, "没有需要定稿的编辑");
  ensure(!article.xhsFill, "请先处理原小红书填写记录，避免生成重复稿");
  const title = draft.title.trim();
  const paragraphs = draft.paragraphs.map(p=>p.trim());
  ensure(title && paragraphs.length && paragraphs.every(Boolean), "请填好标题并移除空段后定稿");
  if (article.channel === "x") checkXContent({title,paragraphs});
  if (article.channel === "xiaohongshu") checkXhsContent({title,paragraphs});
  const illustrations = validatePlan((version.illustrations||[]).map(i=>({
    ...i, after:draft.placements.find(p=>p.id===i.id).after,
  })),paragraphs,"auto",article.channel==="x");
  const assetDir = "v"+(version.version+1)+"-"+randomUUID().slice(0,8);
  const out = path.join(dir,assetDir), previous=path.join(dir,version.assetDir);
  const bodyImages=(version.bodyImages||[]).map(i=>({...i,after:Number.isInteger(i.after)?Math.min(i.after,paragraphs.length):i.after}));
  const next={...version,sharedAngle:draftAngle(article)??undefined,assetDir,version:version.version+1,title,paragraphs,illustrations,bodyImages,
    instruction:"手动编辑渠道稿",createdAt:new Date().toISOString()};
  await fs.mkdir(out,{mode:0o700});
  try {
    await fs.copyFile(path.join(previous,version.imageFile),path.join(out,version.imageFile));
    for(const image of illustrations)
      await fs.writeFile(path.join(out,image.file),await readIllustration(previous,image),{mode:0o600});
    await fs.writeFile(path.join(out,"article.md"),articleMarkdown(next,article.sourceImages||[]),{mode:0o600});
    article.versions.push(next);
    delete article.workingDraft;
    delete article.receipt;
    delete article.error;
    article.status="preview";
    await save(dir,article);
  } catch(error) {
    await fs.rm(out,{force:true,recursive:true});
    throw error;
  }
}
