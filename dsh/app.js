import {modelSettingsDialog} from "./model-settings.js";
import {platformEditorialDialog} from "./platform-editorial.js";
import {revisionPlan,reviseBatch} from "./revision-batch.js";
import {channelEditor, flushChannelEdit} from "./channel-editor.js";
import {createPublishPicker,publicationPlan} from "./publish-picker.js";
import { createReview } from "./review.js";

const el = (id) => document.getElementById(id);
const menu = el("workbenchSettings");
menu.addEventListener("click", event => {
  if (event.target.closest(".settings-popover button")) menu.open = false;
});
document.addEventListener("click", event => {
  if (!menu.contains(event.target)) menu.open = false;
});
menu.addEventListener("keydown", event => {
  if (event.key === "Escape" && menu.open) {
    menu.open = false;
    menu.querySelector("summary").focus();
  }
});
const labels = {
  uploaded: "素材已导入",
  angles_queued: "等待生成角度",
  generating_angles: "正在生成角度",
  choose_angle: "待选角度",
  writing: "正在写作和配图",
  revising: "正在调整",
  preview: "待审稿",
  preparing: "正在填写草稿",
  submitting: "正在提交",
  needs_login: "需要登录",
  needs_attention: "需要处理",
  uncertain: "待核对",
  reviewing: "审核中",
  submitted: "平台已接收 · 公开状态未核实",
  published: "已公开",
  submitted_manually: "人工已发布 · 未核实",
  withdrawn: "已撤回",
};
const busyStates = [
  "angles_queued",
  "generating_angles",
  "writing",
  "revising",
  "preparing",
  "submitting",
];
const cache = new Map();
let selected = new URLSearchParams(location.search).get("article"),
  data,
  busy = false,
  pollTimer,
  sequence = 0;
let selectedStyle;
let publisherConfigured = false;
let xConfigured = false;
let xhsConfigured = false;
let xhsAutofillAvailable = false;
const channels = { toutiao: "头条 · 中文", x: "X 长文 · English", xiaohongshu: "小红书 · 图文笔记" };
const channelChoices = new Map();
const revisionNotes = new Map();
const revisionBatches = new Map(), revisionScopes = new Map();
let activeButton, finalizingAction = false;
const isConnected = a => ({ x: publicationActions.x?.capabilities?.automatic?.reconcile===true, xiaohongshu: xhsAutofillAvailable }[a.channel] ?? publisherConfigured);
const xhsDisconnected = "工作台尚未连接小红书编辑器，无法检查当前浏览器登录状态；这不表示未登录。";
const xhsManual = "辅助填写未启用。请复制文案、下载图片后手动发布。";
const channelDisconnected = a => a.channel === "x" ? xDisconnected : a.channel === "xiaohongshu" ? (xhsConfigured ? xhsManual : xhsDisconnected) : disconnected;
const xDisconnected = "X 自动发布未连接。登录状态可通过当前浏览器中已配对的「文章素材工作台」扩展检查。也可打开 X Articles 手动发布。";
const publicationActions = {};
const disconnected = "工作台还没连接当前浏览器的自动发布。可从「头条账号」在当前浏览器打开编辑器；不会自动另开窗口。";
async function loadBrowserConnection() {
  try {
    publicationActions.toutiao = await api("browser_connection");
    publisherConfigured = publicationActions.toutiao.configured === true;
  } catch {
    // Older running server: never call its browser-launching API.
    publisherConfigured = false;
  }
  const xhs = await api("browser_connection", { channel: "xiaohongshu" }).catch(() => ({}));
  publicationActions.xiaohongshu = xhs;
  xhsConfigured = xhs.configured === true;
  xhsAutofillAvailable = xhsConfigured && xhs.autofillAvailable === true;
  publicationActions.x = await api("browser_connection", { channel: "x" }).catch(() => ({}));
  xConfigured = publicationActions.x.configured === true;
}
const reviewState = new Map();
const text = (tag, content, cls) => {
  const node = document.createElement(tag);
  node.textContent = content ?? "";
  if (cls) node.className = cls;
  return node;
};
function button(label, fn, cls) {
  const b = text("button", label, cls);
  b.disabled = busy;
  b.onclick = () => run(fn, b);
  return b;
}
const modelSettings=modelSettingsDialog(el("modelsDialog"),api);
el("models").onclick=()=>void modelSettings.open();
const platformEditorial=platformEditorialDialog(el("platformEditorialDialog"),api);
el("platformEditorial").onclick=()=>void platformEditorial.open();
async function api(action, payload = {}) {
  const r = await fetch("./api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, payload }),
  });
  if (r.status === 401)
    throw Error("DSH 登录已过期，请重新打开服务启动时提供的地址。");
  if (!r.headers.get("Content-Type")?.includes("application/json"))
    throw Error("工作台未返回有效结果，请刷新确认稿件状态后再试（HTTP " + r.status + "）。");
  const value = await r.json();
  if (!r.ok) throw Error(value.error || "请求失败");
  return value;
}
function notice(value, kind = "info") {
  const banner = el("notice");
  banner.textContent = value || "";
  banner.dataset.kind = kind;
}
async function run(fn, trigger) {
  if (busy || finalizingAction) return;
  busy = true;
  const original = trigger?.textContent;
  const originalChildren = trigger ? [...trigger.childNodes] : [];
  const controls = new Map();
  // The status sits outside the article's busy subtree, so screen readers can
  // announce it immediately. Disabled state is restored if reloading also fails.
  const area = el("article");
  for (const control of area.querySelectorAll("button,select,textarea,input")) {
    controls.set(control, control.disabled);
    control.disabled = true;
  }
  activeButton = trigger;
  if (trigger) {
    trigger.disabled = true;
    trigger.textContent = "处理中…";
    notice(original + "：正在处理…", "pending");
  } else notice("");
  area.setAttribute("aria-busy", "true");
  try {
    await flushChannelEdit(selected);
    await fn();
    if (el("notice").dataset.kind === "pending") notice("");
  } catch (e) {
    notice(e.message, "error");
  } finally {
    busy = false;
    finalizingAction = true;
    try {
      await reload();
    } catch {
      const last = el("notice").textContent;
      notice((last ? last + " " : "") + "列表刷新失败，请刷新确认当前状态。", "error");
    } finally {
      area.removeAttribute("aria-busy");
      for (const [control, wasDisabled] of controls) control.disabled = wasDisabled;
      if (trigger) {
        trigger.replaceChildren(...originalChildren);
        if (!controls.has(trigger)) trigger.disabled = false;
      }
      activeButton = undefined;
      finalizingAction = false;
    }
  }
}
function select(id) {
  selected = id;
  history.replaceState(
    null,
    "",
    id ? "?article=" + encodeURIComponent(id) : location.pathname,
  );
}
async function reload() {
  const request = ++sequence;
  const listing = await api("list");
  if (request !== sequence) return;
  data = listing;
  if (!data.articles.some((a) => a.id === selected))
    select(data.articles[0]?.id);
  selectedStyle ??= data.lastStyle;
  const nav = el("list");
  nav.replaceChildren();
  el("libraryCount").textContent = data.articles.length;
  el("libraryCount").hidden = !data.articles.length;
  for (const item of data.articles) {
    const b = document.createElement("button");
    b.className = "doc" + (item.id === selected ? " selected" : "");
    if (item.id === selected) b.setAttribute("aria-current", "page");
    b.append(
      text("strong", item.versions.at(-1)?.title || item.filename),
      text("small", [item.versions.length && channels[item.channel], labels[item.status] || item.status, item.versions.length && "v" + item.versions.at(-1).version].filter(Boolean).join(" · ")),
    );
    b.onclick = () => run(async()=>select(item.id));
    nav.append(b);
  }
  const a = data.articles.find((a) => a.id === selected);
  if (!document.activeElement?.closest(".channel-editor") ||
      document.querySelector(".channel-editor")?.dataset.article !== a?.id) await render(a);
  clearTimeout(pollTimer);
  if (data.articles.some((a) => busyStates.includes(a.status)))
    pollTimer = setTimeout(
      () => reload().catch((e) => notice(e.message)),
      1600,
    );
}
async function submit(a, action, details = {}) {
  if (["publish", "prepare_publish", "reconcile"].includes(action) && !isConnected(a))
    throw Error(channelDisconnected(a));
  const progress = {
    generate: "正在生成完整图文…",
    revise: "正在生成新版…",
    regenerate_cover: "正在生成新首图，正文与配图不变…",
    publish: "正在核对标题、正文、封面和插图，随后提交并核对…",
    prepare_publish: "正在填写草稿，不提交…",
    other_channel: "正在用同一角度生成另一渠道的图文…",
    angles: "正在生成三个写作角度…",
    reconcile: "正在核对作品列表…",
    withdraw: "正在核对原作品、撤回并检查公开状态…",
    reconcile_withdrawal: "只核实平台状态，不再次撤回…",
  }[action];
  if (progress) notice(progress, "pending");
  if (action === "prepare_publish" && a.channel === "xiaohongshu" && activeButton)
    activeButton.textContent = "正在填写小红书，不发布…";
  if (action === "revise" && activeButton) activeButton.textContent = "调整中…";
  let result;
  try {
    result = await api(action, { id: a.id, ...details });
  } catch (error) {
    if (action === "revise" && error instanceof TypeError)
      throw Error("未收到调整结果。请先复制当前页的修改意见，再刷新确认是否已生成新版。", { cause: error });
    throw error;
  }
  if (action === "other_channel") select(result.id);
  if (result.error) {
    notice((action === "revise" ? "调整未完成：" : "") + result.error, "error");
  } else if (action === "revise") {
    const latest = result.versions?.at(-1)?.version;
    if (latest > details.version) {
      revisionNotes.delete(a.id);
      notice("已生成 v" + latest + "，可在最新版中审阅或对照旧版。", "success");
    } else {
      notice("没有收到新版。请先复制当前页的修改意见，再刷新确认稿件状态。", "error");
    }
  } else {
    const manuscriptUpdated = ["angles","generate","other_channel"].includes(action);
    notice(result.receipt?.message || (manuscriptUpdated ? "" : "操作已返回，请查看稿件状态。"), "info");
  }
}
async function image(a, v, imageId) {
  const key = [a.id, v.version, imageId || "cover"].join(":");
  if (!cache.has(key)) {
    cache.set(key, (await api("image", { id: a.id, version: v.version, imageId })).dataUrl);
  }
  return cache.get(key);
}
const openedXSources = new Set();
function xSource(a) {
  const details=document.createElement("details");
  details.className="x-source";
  details.open=openedXSources.has(a.id) || !a.versions.length;
  const container=document.createElement("div");
  details.append(text("summary","X 原帖图文预览与评论"),container);
  let loading=false;
  const load=async()=>{
    if(!details.open || loading) return;
    loading=true;
    container.replaceChildren(text("p","正在读取采集内容…","muted"));
    try {
      const key=a.id+":x-source";
      if(!cache.has(key)) cache.set(key,await api("x_source",{id:a.id}));
      const {items,missingImages}=cache.get(key);
      container.replaceChildren();
      if(missingImages) container.append(text("p",missingImages+" 张图片未能保存（网络、类型或大小限制）。","muted"));
      for(const item of items) {
        const paper=document.createElement("section");
        const link=text("a","查看 X 原帖");
        link.href=item.url; link.target="_blank"; link.rel="noopener noreferrer";
        paper.append(text("h2",item.title),text("p",item.author,"muted"),link);
        if(item.warning) paper.append(text("p",item.warning,"error"));
        for(const block of item.blocks) {
          if(block.type!=="image") {
            paper.append(text(({heading:"h3",code:"pre",quote:"blockquote",list:"p"})[block.type]||"p",block.text));
            continue;
          }
          if (!block.id) { paper.append(text("p","一张来源图片未能保存","muted")); continue; }
          const figure=document.createElement("figure");
          const img=document.createElement("img"); img.alt=block.text||"X 原帖配图"; img.decoding="async";
          figure.append(img);
          if(block.text) figure.append(text("figcaption",block.text));
          paper.append(figure);
          const imageKey=a.id+":source:"+block.id;
          if (!cache.has(imageKey)) cache.set(imageKey,api("source_image",{id:a.id,imageId:block.id}).then(r=>r.dataUrl).catch(e=>{cache.delete(imageKey);throw e;}));
          Promise.resolve(cache.get(imageKey)).then(url=>{img.src=url;}).catch(()=>{figure.replaceChildren(text("p","图片读取失败","muted"));});
        }
        const label=item.completion==="limit"?"（已达采集上限）":item.completion==="article-only"?"（文章页不含帖子回复）":"（当前账号可见）";
        paper.append(text("h3","已采集评论 "+item.replies.length+" 条"+label));
        for(const reply of item.replies) {
          const replyBox=document.createElement("div");
          replyBox.className="x-reply";
          const permalink=text("a",reply.author||"查看此评论"); permalink.href=reply.url; permalink.target="_blank"; permalink.rel="noopener noreferrer";
          replyBox.append(permalink,text("p",reply.text)); paper.append(replyBox);
        }
        container.append(paper);
      }
    } catch(e) { loading=false; container.replaceChildren(text("p",e.message,"error")); }
  };
  details.ontoggle=()=>{ if(details.open) openedXSources.add(a.id); else openedXSources.delete(a.id); void load(); };
  if(details.open) void load();
  return details;
}

function illustrationChoice(a, container) {
  const label = text("label", "正文配图 ");
  const select = document.createElement("select");
  select.setAttribute("aria-label","正文配图数量");
  for (const n of ["auto",0,1,2,3,4]) {
    const name = n === "auto" ? "Agent 安排（1–4 张）" : n ? n+" 张" : "仅封面";
    select.append(new Option(name,String(n),false,n===(a.illustrationCount ?? "auto")));
  }
  label.append(select);
  container.append(label);
  return () => select.value === "auto" ? "auto" : Number(select.value);
}

const videoStamp = sec => [Math.floor(sec/60),Math.floor(sec%60)].map(n=>String(n).padStart(2,"0")).join(":");
const mediaTypes = {attached:"检测到原帖原生播放器，不会采集媒体地址，请提供本地 MP4 或公开视频链接。",
  youtube:"在原帖内找到格式有效的 YouTube 链接，需要你确认后才会下载。",
  unverified:"发现外链但不能确认目标视频，请粘贴公开视频链接，或导入 MP4。",
  none:"未识别到可确认的视频；可手动粘贴链接或导入 MP4。"};
function videoInputs(container, article) {
  const url = document.createElement("input");
  url.type = "url";
  url.placeholder = "https://www.youtube.com/watch?v=…";
  url.setAttribute("aria-label","公开 YouTube 视频链接");
  url.value = article?.video.url || article?.video.post?.youtubeUrl || "";
  const file = document.createElement("input");
  file.type = "file";
  file.accept = ".mp4,video/mp4";
  file.setAttribute("aria-label","本地 MP4 文件");
  const readFile = f => new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = ()=>resolve(reader.result.split(",")[1]);
    reader.onerror = ()=>reject(Error("本地文件读取失败"));
    reader.readAsDataURL(f);
  });
  const begin = async payload => {
    const task = await api(article ? "video_provide" : "video_create",{
      ...(article ? {id:article.id} : {}),...payload,
    });
    if (el("videoDialog").open) el("videoDialog").close();
    select(task.id);
  };
  const inline = text("p","","error");
  const submitVideo = async fn => {
    inline.textContent = "";
    try { await fn(); }
    catch (e) { inline.textContent = e.message; throw e; }
  };
  container.append(text("p","仅接受 8 分钟以内的公开视频或本地 MP4（最多 24 MiB）。画面与音频证据将提交至已配置的视频模型网关。","muted"),
    text("div","","video-source"), inline);
  const sources = container.querySelector(".video-source");
  sources.append(url,button("确认链接并分析",()=>submitVideo(()=>begin({url:url.value.trim()})),"primary"),
    file,button("导入 MP4 并分析",()=>submitVideo(async()=>{
      const f = file.files[0];
      if (!f || f.size > 24*1024*1024) throw Error("请选择不超过 24 MiB 的 MP4");
      await begin({base64:await readFile(f),filename:f.name});
    })));
}
function renderVideo(a, area) {
  const post = a.video.post;
  if (post) {
    const link = text("a","打开 X 原帖"); link.href = post.url; link.target="_blank"; link.rel="noopener noreferrer";
    area.append(text("h2","原帖资料（不是已核实事实）"),link,text("p",post.text),text("p",mediaTypes[post.kind],"muted"));
    area.append(text("h3","X 讨论上下文"),
      text("p","未核实评论归属，未保存评论样本，不代表没有评论。","muted"),
      text("p","关键转发、引用帖或特定回复未单独核验；视频来源卡不能替代整帖解读。","muted"));
  }
  if (a.video.url) {
    const link = text("a","打开所选 YouTube 来源"); link.href=a.video.url; link.target="_blank"; link.rel="noopener noreferrer";
    area.append(link);
  }
  if (a.status === "uploaded") {
    if (a.video.kind && a.error) area.append(button("重试分析（保留已有取证）",()=>api("video_retry",{id:a.id}),"primary"));
    const fallback = text("div","","video-inputs");
    area.append(fallback);
    videoInputs(fallback,a);
  }
  if (!a.videoCard) return;
  const card = a.videoCard;
  area.append(text("h2","视频来源卡"),text("p","时长 "+videoStamp(card.duration)+"。以下为模型识别与音频转录，引用前请回看原片。","muted"));
  const sheet = text("details");
  sheet.append(text("summary","查看抽取的 9 格时间线"),text("p","顺序为从左至右、从上至下。","muted"));
  sheet.ontoggle=async()=>{
    if (!sheet.open || sheet.querySelector("img")) return;
    try {
      const {dataUrl} = await api("video_sheet",{id:a.id});
      if (!sheet.isConnected || sheet.querySelector("img")) return;
      const preview=document.createElement("img");
      preview.alt="视频 9 格时间线采样";
      preview.className="video-sheet";
      preview.src=dataUrl;
      sheet.append(preview);
    } catch(e) { if (sheet.isConnected) sheet.append(text("p",e.message,"error")); }
  };
  const timestamped = (item, transcript = false) => {
    const row=text("p");
    const label=videoStamp(item.at)+(transcript && item.end ? "–"+videoStamp(item.end) : "");
    if (a.video.url) {
      const link=text("a",label);
      link.href=a.video.url+"&t="+Math.floor(item.at)+"s";
      link.target="_blank"; link.rel="noopener noreferrer";
      row.append(link);
    } else row.append(label);
    row.append(" · "+item.evidence);
    return row;
  };
  area.append(sheet,text("h3","画面观察"));
  for (const item of card.visual)
    area.append(timestamped(item));
  area.append(text("h3","本地 ASR 转录（说话者陈述）"));
  for (const item of card.audio)
    area.append(timestamped(item,true));
  area.append(text("h3","限制与待核验"),text("p",card.unknowns),text("h2","三个编辑角度（不代表事实）"));
  for (const [index,choice] of a.angles.entries()) {
    const b=button(choice,()=>api("video_select",{id:a.id,angleIndex:index}),"angle");
    b.setAttribute("aria-pressed",String(a.angleIndex===index));
    if (a.angleIndex === index) b.prepend("✓ 已选 · ");
    area.append(b);
  }
  area.append(text("p","选中的角度会保存在此任务，不会自动写稿或发布。","muted"));
}
el("newVideo").onclick = () => {
  el("videoInputs").replaceChildren();
  videoInputs(el("videoInputs"));
  el("videoDialog").showModal();
};
el("closeVideo").onclick = () => el("videoDialog").close();

function sharedAngleCard(angle) {
  const card=text("div","","shared-angle");
  card.setAttribute("role","note");
  card.setAttribute("aria-label","共享选题角度");
  card.append(text("small","共享选题角度"),text("strong",angle));
  return card;
}
function channelPreviewNav(a) {
    const group = publicationPlan(a,data.articles,publicationActions);
    const switcher = text("nav","","channel-switcher");
    switcher.setAttribute("aria-label","渠道预览");
    const seed=a.versions.length ? a : group.find(item=>item.v)?.article;
    for (const item of group) {
      const current = a.channel === item.channel;
      const canGenerate = !current && !!seed?.versions.length && !busyStates.includes(seed.status) && !seed.workingDraft;
      const suffix = item.article?.workingDraft ? " · 有编辑" : item.v ? " · v"+item.v.version : " · 未生成";
      const b = button(item.name+suffix, async() => {
        if(item.article) select(item.article.id);
        else if(canGenerate) await submit(seed,"other_channel",{ version:seed.versions.at(-1).version,
          targetChannel:item.channel });
      },"channel-link");
      b.replaceChildren(text("strong",item.name), text("small",suffix.slice(3)));
      if(current) b.setAttribute("aria-current","page");
      b.disabled ||= current || (!item.article && !canGenerate);
      switcher.append(b);
    }
    const settings=text("button","平台风格","channel-style");
    settings.type="button";
    settings.onclick=()=>void platformEditorial.open(a.channel);
    switcher.append(settings);
    return switcher;
}
async function render(a) {
  const area = el("article");
  const landscape = document.querySelector(".editorial-landscape");
  document.querySelector(".library-foot").before(landscape);
  area.replaceChildren();
  if (!a) {
    const blank = text("section", "", "empty-workspace");
    const intro = text("div", "", "empty-workspace-intro");
    intro.append(text("small","稿件工作区","eyebrow"),text("h1", "上传第一份素材"),
      text("p", "导入一份 Word 文档，从选题开始。"));
    const importButton = text("button", "导入 Word", "primary");
    importButton.type = "button";
    importButton.onclick = () => el("upload").click();
    intro.append(importButton);
    blank.append(intro,landscape);
    area.append(blank);
    return;
  }
  const context = text("div", "", "document-context");
  const stage = text("small", labels[a.status] || a.status, "stage");
  stage.dataset.state = a.status;
  context.append(
    text(a.versions.length && a.workflow !== "video_topic_v1" ? "p" : "h1", a.filename.replace(/\.docx$/i, ""), a.versions.length ? "source-title" : undefined),
    stage,
  );
  area.append(context);
  if (a.error) area.append(text("p", a.error, "error"));
  if (a.workflow === "video_topic_v1") return renderVideo(a,area);
  if(a.sharedAngle?.text)area.append(sharedAngleCard(a.sharedAngle.text));
  if(a.versions.length||a.sharedAngle)area.append(channelPreviewNav(a));
  if (a.hasXSource) area.append(xSource(a));
  else if (a.sourceImages?.length) area.append(text("p", "已保留 " + a.sourceImages.length + " 张 Word 原图", "muted source-meta"));
  if (a.status === "uploaded")
    area.append(button("生成三个角度", () => submit(a, "angles"), "primary"));
  if (a.status === "choose_angle") {
    const label = text("label", "写作风格 ");
    const selectStyle = document.createElement("select");
    for (const s of data.styles)
      selectStyle.append(new Option(s, s, false, s === selectedStyle));
    selectStyle.onchange = () => {
      selectedStyle = selectStyle.value;
    };
    label.append(selectStyle);
    const channelLabel = text("label", "发布渠道 ");
    const channel = document.createElement("select");
    channel.setAttribute("aria-label", "发布渠道");
    for (const [key, name] of Object.entries(channels))
      channel.append(new Option(name, key, false, key === (channelChoices.get(a.id) || a.channel)));
    channel.disabled = !!(a.sharedAngle || a.counterpartId || a.xhsOriginId || a.xhsCounterpartId || Object.keys(a.channelSiblings||{}).length);
    const hint = text("p", "", "muted");
    channel.onchange = () => {
      channelChoices.set(a.id, channel.value);
      hint.textContent = channel.value === "x"
        ? "Agent 将按所选角度写英文长文、生成 5:2 封面和英文正文配图。素材原图仅供参考。"
        : channel.value === "xiaohongshu" ? "生成中文图文笔记，封面置于轮播首位。生成或填写不会发布。"
        : "生成中文头条稿。之后可以用同一角度生成其他渠道稿。";
    };
    channel.onchange();
    channelLabel.append(channel);
    const options = text("div", "", "buttons");
    options.append(channelLabel, label);
    const count = illustrationChoice(a, options);
    const anglesPanel = text("section", "", "angle-panel");
    area.append(anglesPanel);
    const draftWithAngle = (index, label) => button(label, () => submit(a,"generate",{
      channel:channel.value,style:selectStyle.value,angleIndex:index,illustrationCount:count(),
    }),"angle");
    if(a.sharedAngle) {
      const index=a.angles.findIndex(choice=>choice.trim()===a.sharedAngle.text);
      if(index>=0)anglesPanel.append(draftWithAngle(index,"按共享角度生成此平台稿"));
    } else {
      anglesPanel.append(text("small","01 / 选题","eyebrow"),text("h2","选择写作角度"));
      anglesPanel.append(text("p","先选这篇文章要讲什么。其他平台可以沿用同一个角度。","muted"));
      for(const [index,choice] of a.angles.entries()) {
        const choiceButton = draftWithAngle(index,choice);
        choiceButton.append(text("span",String(index+1).padStart(2,"0"),"angle-number"),text("span","→","angle-arrow"));
        choiceButton.lastChild.setAttribute("aria-hidden","true");
        choiceButton.children[0].setAttribute("aria-hidden","true");
        anglesPanel.append(choiceButton);
      }
    }
    const draftOptions = text("details","","draft-options");
    draftOptions.append(text("summary","写稿设置"), options, hint);
    anglesPanel.append(draftOptions);
  }
  if (a.versions.length) {
    const v = a.versions.at(-1);
    const editable = ["preview","needs_login","needs_attention"].includes(a.status) && !a.pendingPublicationAction;
    const editor = editable && channelEditor({article:a,request:api,image:(version,id)=>image(a,version,id),run});
    if(editor)editor.dataset.article=a.id;
    const state = reviewState.get(a.id) ?? {};
    reviewState.set(a.id, state);
    const review = createReview({
      article: a,
      state,
      image: (version, id) => image(a, version, id),
      sourceImage: async imageId => {
        const key = a.id+":source:"+imageId;
        if (!cache.has(key)) cache.set(key,(await api("source_image",{id:a.id,imageId})).dataUrl);
        return await cache.get(key);
      },
      compare: (base, version) => api("compare", { id: a.id, base, version }),
      editor,
      actions: () => editorActions(a, v),
    });
    area.append(review);
    if(editor) editor.onChangeDraft(()=>{
      review.querySelectorAll("button").forEach(b=>{
        if (b.textContent==="一键发布" || b.textContent.includes("填写") ||
            b.textContent==="打回调整" || b.textContent==="重新生成首图" || b.textContent.includes("保存") || b.textContent.includes("记录人工发布"))
          b.disabled=true;
      });
      review.querySelectorAll(".platform-publish input").forEach(input=>input.disabled=true);
    });
  }
  if (a.status === "uncertain" && !a.pendingPublicationAction)
    area.append(isConnected(a)
      ? button(a.channel === "x" ? "核对 X 文章" : "核对头条作品列表", () => submit(a, "reconcile"))
      : text("p", a.channel === "x" ? xDisconnected : disconnected, "muted"));
  if (a.revisionRun?.errorCode) {
    const r = a.revisionRun;
    area.append(text("p",[
      r.action==="cover_only"?"DSH 换首图":"DSH 改稿",
      r.imageModel && ("生图模型："+r.imageModel),
      "失败阶段："+({dsh_text:"DSH 助手",validate_text:"检查改稿结果",resolve_image:"检查生图配置",generate_image:"生成图片",reuse_images:"复用图片"}[r.phase]||r.phase),
      r.sessionId && ("运行编号："+r.sessionId),
    ].filter(Boolean).join(" · "),"muted"));
  }
  if (a.receipt?.message && !a.error)
    area.append(
      text(
        "p",
        a.receipt.message +
          " · " +
          new Date(a.receipt.checkedAt).toLocaleString(),
        "receipt",
      ),
    );
  if (a.channel === "xiaohongshu" && a.status === "submitted_manually" &&
      /^https:\/\/www\.xiaohongshu\.com\/explore\/[a-f\d]{24}$/.test(a.receipt?.url)) {
    const link = text("a", "打开人工记录的小红书笔记");
    link.href = a.receipt.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    area.append(link);
  }
  if (a.channel === "x" && a.status === "published" && a.receipt?.platformId) {
    const link = text("a", "查看已发布的 X 长文");
    link.href = "https://x.com/i/article/" + encodeURIComponent(a.receipt.platformId);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    area.append(link);
  }
}

function xActions(a, v, area, row) {
  const prepared = a.receipt?.prepared && a.receipt.version === v.version;
  const prepare = button(prepared ? "核对已填写的草稿" : "填写 X 草稿，不发布",
    () => {
      if (publicationActions.x?.transport==="ego"&&!prepared&&
          !window.confirm(`将版本 ${v.version} 的英文稿和图片填写到当前 Ego Lite 登录的 X 账号，不发布。继续？`)) return;
      return submit(a,"prepare_publish",{version:v.version,confirm:true});
    }, prepared ? "" : "primary");
  prepare.disabled ||= publicationActions.x?.capabilities?.automatic?.prepare!==true||
    (!prepared&&a.xPreparation?.version===v.version);
  row.append(prepare);
  area.append(text("p", v.imageText ? "Agent 识别的封面文字 · " + v.imageText : "Agent 报告封面无文字", "muted"));
  area.append(row);
  if (!xConfigured) area.append(text("p", xDisconnected, "muted"));
  if(publicationActions.x?.transport==="ego") area.append(text("p",
    publicationActions.x.capabilities.automatic.publish ?
      "Ego Lite 可填写核对，并在明确确认后提交 X 长文。" :
      "Ego Lite 可填写并核对 X 长文草稿；正式发布仍需在 X 编辑器确认。", "muted"));
  if(!prepared&&a.xPreparation?.version===v.version)area.append(text("p",
    "此版本已有 X 填写记录。请在原浏览器检查，避免重复上传。", "muted"));
  const manual = text("div", "", "buttons");
  const link = text("a", "打开 X Articles");
  link.href = "https://x.com/compose/articles";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const copy = (label, value) => button(label, async () => {
    await navigator.clipboard.writeText(value);
    notice("已复制到剪贴板");
  });
  manual.append(link, copy("复制标题", v.title), copy("复制正文", v.paragraphs.join("\n\n")),
    button("下载英文封面", async () => {
      const file = document.createElement("a");
      file.href = await image(a, v);
      file.download = "x-cover-v" + v.version + (file.href.startsWith("data:image/png") ? ".png" : ".jpg");
      file.click();
    }));
  area.append(text("p", "请核对封面和插图上的文字均为英文。X 长文发布需要具备 Articles 权限的账号。", "muted"), manual);
  return area;
}

function xhsActions(a, v, area, row) {
  const {title, body} = a.xhsNote;
  const attempt = a.xhsFill;
  const prepare = button("填写小红书草稿，不发布", () => {
    if (window.confirm(`将版本 ${v.version} 的图片按稿件顺序上传到当前 Ego Lite 登录的小红书账号，并填写标题和正文，不点击发布。确认继续？`))
      return submit(a, "prepare_publish", { version: v.version, confirm: true });
  }, "primary");
  prepare.disabled ||= !xhsAutofillAvailable || !!attempt;
  row.append(prepare);
  if (attempt) {
    const version = attempt.version ? `版本 ${attempt.version}` : "之前的版本";
    row.append(button("已检查原标签页，清除填写记录", () => {
      if (window.confirm(`请确认你已检查并处理${version}的小红书原标签页。清除只允许工作台重新填写，不会关闭标签页或改动小红书。`))
        return submit(a, "reset_xhs_fill", { version: v.version, confirm: true, attemptId: attempt.id });
    }));
    area.append(text("p", `${version}已有填写记录。重新填写前请先检查原标签页，避免重复上传。`, "muted"));
  }
  area.append(row, text("p", `标题 ${title.length}/20 · 正文 ${body.length}/1000 · 图片 ${1 + (v.illustrations?.length || 0)} 张（封面第一）`, "muted"));
  if (!xhsAutofillAvailable) area.append(text("p", xhsConfigured ? "已配置浏览器连接。" + xhsManual : xhsDisconnected + xhsManual, "muted"));
  const manual = text("div", "", "buttons");
  const link = text("a", "在新标签页打开小红书并手动发布");
  link.href = el("xhs-editor").href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  function copy(label, value) {
    return button(label, async () => {
      await navigator.clipboard.writeText(value);
      notice("已复制到剪贴板");
    });
  }
  manual.append(link, copy("复制小红书标题", title), copy("复制小红书正文", body));
  const ordered = [null, ...(v.illustrations || []).slice().sort((x,y)=>x.after-y.after).map(x=>x.id)];
  ordered.forEach((id, i) => manual.append(button(i === 0 ? "下载首图" : "下载轮播图 " + (i + 1), async () => {
    const file = document.createElement("a");
    file.href = await image(a, v, id);
    file.download = "xhs-v" + v.version + "-" + String(i + 1).padStart(2,"0") +
      (file.href.startsWith("data:image/png") ? ".png" : ".jpg");
    file.click();
  })));
  area.append(manual,
    text("p", attempt?.canSubmit && publicationActions.xiaohongshu?.capabilities?.automatic?.publish ?
      "请先在原编辑页核对账号、图文、可见范围和 AI/原创声明，再回工作台选中小红书提交。" :
      "请在小红书确认账号、轮播顺序、话题和 AI/原创声明。纯文本话题不等于已关联站内话题。", "muted"));
  const label = text("label","发布后可记录网页笔记链接 ");
  const url = document.createElement("input");
  url.type = "url";
  url.placeholder = "https://www.xiaohongshu.com/explore/…";
  label.append(url);
  area.append(label, button("记录人工发布", () => {
    if (!url.value.trim()) throw Error("请先粘贴已发布的网页笔记链接");
    if (window.confirm("确认你已在小红书发布此版笔记？工作台仅保存链接，不会提交或核实公开状态。"))
      return submit(a, "record_xhs_note", {version: v.version, url: url.value, confirm: true});
  }));
  return area;
}

const withdrawalChannels = {
  toutiao: {name:"头条", url:"https://mp.toutiao.com/profile_v4/manage/content/all",
    guide:"在作品管理中核对账号、标题和编号；若作品菜单提供「仅我可见」，可选择该项，不要选删除。"},
  x: {name:"X 长文", url:"https://x.com/compose/articles",
    guide:"核对账号和已发布的长文，在三点菜单选择 Edit Article，确认取消发布；不要选 Delete。"},
};

function editorActions(a, v) {
  if (["published", "reviewing", "submitted", "withdrawn"].includes(a.status) || a.pendingPublicationAction) {
    const box = text("div", "", "buttons");
    const platform = withdrawalChannels[a.channel];
    const support = publicationActions[a.channel] || {};
    const {platformId, account} = a.receipt || {};
    if (!platform) {
      box.append(text("p", "该渠道未接入撤回，请在原平台核对作品和账号。", "muted"));
      return box;
    }
    const link = text("a", "打开" + platform.name + "作品管理");
    link.href = platform.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const automatic = a.withdrawalEligible === true;
    if (a.status !== "withdrawn") {
      if (automatic && a.status === "published" && support.withdraw === true) {
        const b = button("一键撤回", async () => {
          const summary = platform.name + "作品《" + v.title + "》\n账号：" + account + "\n作品编号：" + platformId;
          if (!window.confirm("确认停止公开？不会删除原作品。\n\n" + summary)) return;
          await submit(a,"withdraw",{version:v.version,platformId,account,confirm:true});
        });
        b.disabled ||= !support.configured;
        box.append(b);
      }
      if (automatic && support.configured && support.reconcileWithdrawal &&
          (a.status === "published" || a.pendingPublicationAction === "withdraw"))
        box.append(button("核对是否已撤回", () => submit(a,"reconcile_withdrawal")));
      const manual = a.channel === "toutiao" ? "头条暂只支持手动撤回。 "
        : !automatic ? "此回执不是可核实的 X Articles 直链，仅支持手动撤回。 " : "";
      box.append(link, text("p", manual + platform.guide, "muted"));
    } else {
      if (a.channel === "toutiao" && support.repost === true) {
        const b = button("一键重发", async () => {
          if (!window.confirm("确认重发" + platform.name + "作品《" + v.title + "》？")) return;
          await submit(a,"repost",{version:v.version,platformId,confirm:true});
        });
        b.disabled ||= !support.configured || !platformId;
        box.append(b);
      }
      box.append(link);
    }
    return box;
  }

  if (!["preview", "needs_login", "needs_attention"].includes(a.status)) return null;
  const area = text("div", "", "action-panel");
  const revision = text("div", "", "revision-tools");
  const publish = text("div", "", "publishing-tools");
  const box = document.createElement("textarea");
  box.placeholder = "例如：保留首图，把开头改成一个具体的场景。";
  box.setAttribute("aria-label", "修改意见");
  box.setAttribute("aria-describedby", "notice");
  box.value = revisionNotes.get(a.id) ?? "";
  box.oninput = () => revisionNotes.set(a.id, box.value);
  const row = document.createElement("div");
  row.className = "buttons";
  const advanced = text("details","","draft-options");
  advanced.append(text("summary","配图设置"));
  if (v.illustrations?.length) {
    const panel = text("fieldset","");
    panel.className = "image-layout";
    panel.append(text("legend", a.channel === "xiaohongshu" ? "轮播图片顺序（按关联段落排序，首图固定在前）" : "正文配图位置"));
    const picks = v.illustrations.map((img,index)=>{
      const label = text("label","图 "+(index+1)+" ");
      const select = document.createElement("select");
      for(let n=1;n<=v.paragraphs.length;n++)
        select.append(new Option("第 "+n+" 段之后",String(n),false,img.after===n));
      label.append(select);
      panel.append(label);
      return {id:img.id, select};
    });
    panel.append(button("保存插图位置为新版",async()=>{
      const placements=picks.map(({id,select})=>({id,after:Number(select.value)}));
      if(placements.every((x,i)=>x.after===v.illustrations[i].after))throw Error("插图位置没有变化");
      await submit(a,"place_illustrations",{version:v.version,placements});
    }));
    advanced.append(panel);
  }
  const count = illustrationChoice(a,advanced);
  const scope = document.createElement("input");
  scope.type="checkbox";
  scope.checked=revisionScopes.get(a.id) ?? true;
  scope.onchange=()=>revisionScopes.set(a.id,scope.checked);
  const scopeLabel=text("label","");
  scopeLabel.className="revision-scope";
  scopeLabel.append(scope,document.createTextNode(" 同时调整已有的平台稿"));
  const batchList=text("ul","");
  batchList.className="revision-batch";
  batchList.setAttribute("aria-live","polite");
  const renderBatch=batch=>{
    batchList.replaceChildren(...[...batch.results.values()].map(({name,kind,note})=>
      text("li",name+"："+note,kind==="failed"||kind==="unknown"?"error":"")));
  };
  const previousBatch=revisionBatches.get(a.id);
  if(previousBatch)renderBatch(previousBatch);
  const feedbackLabel = text("label","修改意见","feedback-label");
  feedbackLabel.append(box);
  revision.append(feedbackLabel,scopeLabel,batchList);
  revision.append(button("打回调整", async () => {
    const instruction=box.value.trim();
    if (!instruction) throw Error("请先填写修改意见。");
    revisionNotes.set(a.id,box.value);
    const plan=revisionPlan(publicationPlan(a,data.articles,publicationActions),a,scope.checked);
    if(plan.filter(x=>x.id).length===1 && !plan.find(x=>x.id)?.reason) {
      await submit(a,"revise",{version:v.version,instruction,illustrationCount:count(),requestId:crypto.randomUUID()});
      return;
    }
    let batch=revisionBatches.get(a.id);
    if(!batch||batch.instruction!==instruction||batch.all!==scope.checked) {
      batch={instruction,all:scope.checked,results:new Map()};
      revisionBatches.set(a.id,batch);
    }
    if(activeButton)activeButton.textContent="调整中…";
    notice("正在按平台生成新版…","pending");
    await reviseBatch(plan,{instruction,origin:a.id,count:count(),results:batch.results,request:api,
      report(item,kind,note){batch.results.set(item.channel,{name:item.name,kind,note});renderBatch(batch);},
    });
    const outcomes=[...batch.results.values()].map(x=>x.kind);
    const done=outcomes.filter(x=>x==="done").length;
    const pending=outcomes.some(x=>x==="failed"||x==="unknown");
    if(done&&!pending)revisionNotes.delete(a.id);
    notice((done?"已生成 "+done+" 份新版。":"未生成新版。")+(pending?"修改意见已保留，请看各平台结果。":"未生成或不可调整的渠道已跳过。"),pending?"error":"success");
  },"primary"));
  const regen = button("重新生成首图", async()=>{
    if (!window.confirm("只生成一张新首图，正文和其他配图不变，不发布。继续？")) return;
    const result=await api("regenerate_cover",{id:a.id,version:v.version,requestId:crypto.randomUUID()});
    notice(result.error||("新首图已保存为 v"+result.versions.at(-1).version+"，未发布。"),result.error?"error":"success");
  });
  regen.disabled ||= !!a.workingDraft;
  advanced.append(regen);
  revision.append(advanced);
  const extras = text("details","","draft-options");
  extras.append(text("summary","当前平台的填写与手动操作"));
  const platformTools = text("div","","platform-tools");
  extras.append(platformTools);
  const addPicker = () => publish.append(createPublishPicker({
    article: a, articles: data.articles, capabilities: publicationActions,
    request: api, run, notice, navigate: id => run(async () => { select(id); }),
  }));
  function completePanel() {
    addPicker();
    publish.append(extras);
    area.append(revision,publish);
    return area;
  }
  if (a.channel === "x" || a.channel === "xiaohongshu") {
    (a.channel === "x" ? xActions : xhsActions)(a, v, platformTools, row);
    return completePanel();
  }
  const prepare = button("仅填写，不提交", () => submit(a, "prepare_publish", { version: v.version }));
  prepare.disabled ||= !publisherConfigured;
  row.append(prepare);
  if (a.sourceImages?.length) {
    const placement = document.createElement("fieldset");
    placement.append(text("legend", "来源原图位置"));
    const picks = [];
    for (const x of a.sourceImages) {
      const label = text("label", (x.caption || x.id) + " ");
      const select = document.createElement("select");
      const saved = v.bodyImages?.find(y=>y.id===x.id)?.after;
      select.append(new Option("未定位", ""));
      for (let i=0;i<=v.paragraphs.length;i++)
        select.append(new Option(i===0?"正文开头":"第 "+i+" 段之后",String(i),false,saved===i));
      label.append(select);
      placement.append(label,document.createElement("br"));
      picks.push({id:x.id,select});
    }
    const coverLabel = text("label","封面 ");
    const cover = document.createElement("select");
    cover.append(new Option("AI 生成封面",""));
    for (const x of a.sourceImages)
      cover.append(new Option(x.caption || x.id,x.id,false,v.coverImageId===x.id));
    coverLabel.append(cover);
    placement.append(coverLabel,button("保存图文排布为新版",async()=>{
      if(picks.some(x=>x.select.value===""))throw Error("请先定位所有原图");
      await submit(a,"place_source_images",{version:v.version,coverImageId:cover.value,
        placements:picks.map(({id,select})=>({id,after:Number(select.value)}))});
    }));
    advanced.append(placement);
  }
  platformTools.append(row);
  if (!publisherConfigured) platformTools.append(text("p", disconnected, "muted"));
  return completePanel();
}
el("upload").onchange = (event) => {
  const input = event.target,
    file = input.files[0];
  if (!file) return;
  run(async () => {
    if (file.size > 24 * 1024 * 1024)
      throw Error("请选择不超过 24 MiB 的 DOCX");
    notice("正在读取文档…");
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const article = await api("upload", { filename: file.name, base64 });
    select(article.id);
    await reload();
    await submit(article, "angles");
  }).finally(() => (input.value = ""));
};
let accountChannel = "toutiao";
let accountRequest = 0;
function checkBrowserX() {
  return new Promise(resolve => {
    const id = crypto.randomUUID();
    const done = result => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(result);
    };
    const onMessage = e => {
      if (e.source === window && e.origin === location.origin &&
          e.data?.type === "zzc-x-account-response" && e.data.id === id)
        done(e.data.result);
    };
    const timer = setTimeout(() => done({ status: "extension_missing" }), 5500);
    window.addEventListener("message", onMessage);
    window.postMessage({ type: "zzc-x-account-request", id }, location.origin);
  });
}
function browserXMessage(result) {
  if (result?.status === "signed_in" && /^@[A-Za-z0-9_]{1,15}$/.test(result.account))
    return "当前浏览器的 X 已登录 · " + result.account + "。自动发布连接未确认。";
  return ({
    extension_missing: "未收到浏览器扩展响应。请在当前浏览器安装或重载「文章素材工作台」扩展，再刷新本页。",
    unpaired: "请先用「连接 浏览器扩展」配对此浏览器，再检查 X 登录。",
    unavailable: "暂时无法核对浏览器扩展连接，请稍后重试。",
    no_tab: "这个浏览器窗口没有打开 X 标签页。请打开 X 后再检查。",
    signed_out: "当前 X 标签页显示登录入口。请在该标签页登录后再检查。",
    conflict: "这个窗口的 X 标签页显示不同账号。请刷新 X，确认当前账号后再检查。",
    unknown: "暂未确认 X 登录。请在同一窗口打开已加载的 X 首页，再检查。",
  })[result?.status] || "暂未确认 X 登录，请稍后重试。";
}
async function account() {
  const request = ++accountRequest;
  if (accountChannel === "xiaohongshu") {
    el("check").disabled = true;
    el("accountState").textContent = xhsConfigured ? "正在检查…" : xhsDisconnected;
    if (!xhsConfigured) return;
    try {
      const result = await api("account", {channel: "xiaohongshu"});
      if (request === accountRequest) el("accountState").textContent = result.message;
    } catch (error) {
      if (request === accountRequest) el("accountState").textContent = error.message;
    } finally {
      if (request === accountRequest) el("check").disabled = false;
    }
    return;
  }
  const isX = accountChannel === "x";
  const connected = isX ? xConfigured : publisherConfigured;
  el("check").disabled = true;
  if (!isX && !connected) {
    el("accountState").textContent = disconnected;
    return;
  }
  el("accountState").textContent = "正在检查…";
  try {
    let status;
    if (isX && !connected) status = browserXMessage(await checkBrowserX());
    else {
      try {
        const r = await api("account", { channel: accountChannel });
        status = [r.message, r.account].filter(Boolean).join(" · ");
      } catch (error) {
        if (!isX) throw error;
        status = browserXMessage(await checkBrowserX());
      }
    }
    if (request === accountRequest) el("accountState").textContent = status;
  } catch (e) {
    if (request === accountRequest) el("accountState").textContent = e.message;
  } finally {
    if (request === accountRequest) el("check").disabled = false;
  }
}
function openAccount(channel) {
  accountChannel = channel;
  const isX = channel === "x";
  const isXhs = channel === "xiaohongshu";
  el("accountHeading").textContent = isX ? "X 账号" : isXhs ? "小红书账号" : "头条账号";
  el("accountHint").textContent = isX
    ? "请登录具有 X Articles 权限的账号。打开编辑器不会填写或提交稿件。"
    : isXhs ? "打开当前浏览器的小红书创作平台；如果已登录，无需重复登录。打开不会填写或提交。"
    : "可在当前浏览器另开头条编辑器标签页，保留工作台。打开编辑器不会填写或提交稿件。";
  el("x-editor").hidden = !isX;
  el("ego-editor").hidden = isX || isXhs;
  el("xhs-editor").hidden = !isXhs;
  el("login").hidden = isX || isXhs;
  el("accountDialog").showModal();
  account();
}
el("account").onclick = () => openAccount("toutiao");
el("xAccount").onclick = () => openAccount("x");
el("xhsAccount").onclick = () => openAccount("xiaohongshu");
el("check").onclick = account;
el("close").onclick = () => el("accountDialog").close();
loadBrowserConnection().then(reload).catch((e) => notice(e.message));

el("pairExtension").onclick = async () => {
  try { const result = await api("extension_pair", {}); el("pairCode").textContent = result.code; el("pairDialog").showModal(); } catch (error) { el("notice").textContent = error.message; }
};
el("closePair").onclick = () => el("pairDialog").close();
el("revokeExtension").onclick = async () => {
  if (!window.confirm("将断开所有已配对浏览器，未提交的素材仍会保留。确定继续？")) return;
  await api("extension_revoke", {});
  el("pairCode").textContent = "已解除所有连接";
};

window.addEventListener("popstate", () => {
  if (el("pairDialog").open) el("pairDialog").close();
  selected = new URLSearchParams(location.search).get("article");
  reload().catch(error => notice(error.message));
});

let agentSettings, agentRoutes = [], agentRequest = 0;
const routeLabel = route => [route.profile, route.provider, route.protocol, route.model].filter(Boolean).join(" · ");
const matchesRoute = (route, saved) => saved && route.profile === saved.profile &&
  route.provider === saved.provider && route.model === saved.model && route.protocol === saved.protocol;

async function loadAgentRoutes() {
  const seq = ++agentRequest;
  const action = el("agentAction").value;
  const saved = agentSettings.bindings[action];
  const binding = saved || agentSettings.bindings.default;
  const effectiveProfile = binding?.profile || agentSettings.profile;
  const profile = el("agentProfile").value;
  const select = el("agentRoute");
  const effective = el("agentEffective");
  el("agentSave").disabled = el("agentProbe").disabled = true;
  agentRoutes = [];
  select.replaceChildren(new Option(action === "default" ? "沿用 DSH 默认" : "继承全局默认", ""));
  effective.textContent = "正在读取模型配置…";

  // Browsing other profiles must not change which binding we report or wait for a broken default.
  const lookup = name => api("agent_catalog", { profile: name }).catch(error => ({ error: error.message }));
  const selected = lookup(profile);
  const current = profile === effectiveProfile ? selected : lookup(effectiveProfile);
  current.then(({ routes, active, error }) => {
    if (seq !== agentRequest) return;
    if (error) effective.textContent = "配置不可用：" + effectiveProfile + " · " + error;
    else if (binding && !routes.some(route => matchesRoute(route, binding)))
      effective.textContent = "绑定已失效，请重新选择：" + routeLabel(binding);
    else effective.textContent = "当前生效：" + routeLabel(binding || active);
  });

  const { routes, error } = await selected;
  if (seq !== agentRequest) return;
  if (error) {
    if (profile !== effectiveProfile) el("agentStatus").textContent = error;
    // A saved override can still be cleared without a working catalog.
    el("agentSave").disabled = !saved;
    return;
  }
  agentRoutes = routes;
  routes.forEach((route, i) => select.add(new Option(routeLabel(route), String(i))));
  const i = routes.findIndex(route => matchesRoute(route, saved));
  select.value = i < 0 ? "" : String(i);
  el("agentSave").disabled = false;
  el("agentProbe").disabled = !select.value;
}
const agentEvent = fn => async () => {
  el("agentStatus").textContent = "";
  try { await fn(); } catch (e) { el("agentStatus").textContent = e.message; }
};
function selectAgentAction() {
  const { bindings, profile } = agentSettings;
  const binding = bindings[el("agentAction").value] || bindings.default;
  el("agentProfile").value = binding?.profile || profile;
  return loadAgentRoutes();
}
el("agents").onclick = agentEvent(async () => {
  const seq = ++agentRequest;
  el("agentAction").disabled = el("agentProfile").disabled = true;
  el("agentSave").disabled = el("agentProbe").disabled = true;
  el("agentRoute").replaceChildren();
  el("agentEffective").textContent = "正在读取模型配置…";
  el("agentsDialog").showModal();
  const settings = await api("agent_settings");
  if (seq !== agentRequest) return;
  agentSettings = settings;
  const profiles = new Set([...settings.profiles, ...Object.values(settings.bindings).map(route => route.profile)]);
  el("agentProfile").replaceChildren(...Array.from(profiles, p => new Option(p, p)));
  el("agentAction").disabled = el("agentProfile").disabled = false;
  await selectAgentAction();
});
el("agentClose").onclick = () => el("agentsDialog").close();
el("agentProfile").onchange = agentEvent(loadAgentRoutes);
el("agentAction").onchange = agentEvent(selectAgentAction);
el("agentRoute").onchange = () => { el("agentProbe").disabled = !el("agentRoute").value; };
const chosenRoute = () => agentRoutes[el("agentRoute").value] || null;
el("agentSave").onclick = agentEvent(async () => {
  const seq = ++agentRequest;
  el("agentAction").disabled = el("agentProfile").disabled = el("agentSave").disabled = true;
  try {
    const bindings = await api("agent_bind", { action: el("agentAction").value, route: chosenRoute() });
    if (seq !== agentRequest) return;
    agentSettings.bindings = bindings;
  } finally {
    if (seq === agentRequest)
      el("agentAction").disabled = el("agentProfile").disabled = el("agentSave").disabled = false;
  }
  await selectAgentAction();
  if (agentRequest === seq + 1) el("agentStatus").textContent = "已保存";
});
el("agentProbe").onclick = agentEvent(async () => {
  el("agentProbe").disabled = true;
  try { await api("agent_probe", chosenRoute()); el("agentStatus").textContent = "连接成功"; }
  finally { el("agentProbe").disabled = !el("agentRoute").value; }
});
