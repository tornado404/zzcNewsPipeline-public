export const platformNames = { toutiao:"头条", x:"X 英文长文", xiaohongshu:"小红书" };
export const platformPresets = {
  toutiao: {
    skillIds:["builtin:zzc-toutiao-editorial"],
    writing:"从一个具体的读者问题或生活场景开头。用短段解释为什么，再给一条可实践的建议。事实、原作者的看法、编辑推断分开，不靠夸张标题吸引点击。",
    visuals:"横版编辑插画，画面只突出一个主体；按阅读顺序让每张配图解释一个不同点。不要伪造截图、数据或引用。",
  },
  x: {
    skillIds:["builtin:zzc-x-longform"],
    writing:"Write in natural English, not as translated Chinese. State the thesis in the first screen, distinguish observations from inference, include a concrete example or counterpoint, and close with a useful takeaway.",
    visuals:"Wide centered 5:2 cover, with the key subject within the center safe area. No lettering, brand marks, or fake charts; inline images must support a distinct point.",
  },
  xiaohongshu: {
    skillIds:["builtin:zzc-xiaohongshu-carousel"],
    writing:"用一个可信的日常场景或问题开场，按轮播图推进，每段集中讲一个点。短句自然口语，结尾留一个有用的判断或提问。不编造个人体验，不写外链或 Markdown 引用。",
    visuals:"3:4 竖版轮播。首图要能单独读懂，首图之后每张图承担一个章节，缩小到手机缩略图也能区分。保持画风一致，不把长正文塞进图片。",
  }
};

// These are real bundled skill definitions. Materialized in the per-job DSH
// skill directory when selected; no global installation is needed.
export const builtinSkills = [
  {name:"zzc-toutiao-editorial", title:"头条 · 科普与实用长文", description:"事实先行，短段解释，把素材转成可信且能落地的长文。", platform:"toutiao",
    body:"Use a reader's concrete problem to open. Explain the mechanism with one verifiable example, then a useful next action. Distinguish reported facts, source opinions and your inference. Avoid clickbait, filler and unsupported certainty. Keep paragraphs short and place illustrations beside the idea they explain."},
  {name:"zzc-x-longform", title:"X · 原生英文长文", description:"明确立场、自然英文、事实与反例，避免翻译腔和套话。",platform:"x",
    body:"Write naturally in English. Make the first screen give a specific thesis and stake. Use a concrete example or counterpoint and close on a useful decision. Prefer short paragraphs and simple transitions; avoid translated cadence, generic motivation, invented evidence, and Markdown."},
  {name:"zzc-xiaohongshu-carousel",title:"小红书 · 图文轮播文案",description:"首图抓住一个问题，每张图推进一个要点，正文短而真实。",platform:"xiaohongshu",
    body:"以真实的日常情境或问题开头。图比文字先行：首图立题，其余图各推进一点，段落和图片顺序相配。使用简体中文纯文本，避免外链、Markdown、虚构体验和卖弄式开场。把事实与个人判断说清楚。"},
].map(s=>({...s,id:"builtin:"+s.name,source:"内置"}));
