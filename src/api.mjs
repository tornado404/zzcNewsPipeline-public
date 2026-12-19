import { submitXhs, visibleXhsFill } from "./xhs-submit.mjs";
import { draftAngle, draftFamily, familyAngle, relatedDraftIds } from "./shared-angle.mjs";
import { createModelSettings, textModelRoute, imageModelRoute } from "./model-settings.mjs";
import { createPlatformEditorial } from "./platform-editorial.mjs";
import { isCoverOnly, replaceCover } from "./cover-revision.mjs";
import { channelDraft, channelDraftPreview, noWorkingDraft } from "./channel-draft.mjs";
import { actions, catalog, defaultProfile, profiles, probe, validateRoute } from "./text-agents.mjs";
import { dataRoot } from "./paths.mjs";
import { xArticleWithdrawalTarget } from "./publication-identity.mjs";
import { createPublishingRegistry } from "./publishing-registry.mjs";
import { checkCount, validatePlan, checkAssets, saveIllustrations, readIllustration, articleMarkdown, layout, digest } from "./illustrations.mjs";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import lockfile from "proper-lockfile";
import { checkXhsContent, xhsNoteLink } from "./xhs-content.mjs";
import { checkXContent } from "./x-content.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { compareVersions } from "./review.mjs";
import { xSnapshot, xImageId, saveXImages } from "./x-source.mjs";

import { VIDEO_WORKFLOW, VIDEO_MAX_BYTES, createVideoTopic, originalPost, validateMP4, youtubeWatch } from "./video-topic.mjs";

const run = promisify(execFile);
const sourceReader = fileURLToPath(new URL("./read_docx.py", import.meta.url));

const defaults = ["科普解读", "技术随笔"];
const maxUpload = 24 * 1024 * 1024;
const idPattern =
  /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const now = () => new Date().toISOString();
const draftStates = ["preview", "needs_login", "needs_attention"];

async function atomicWrite(file, value) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
const readJson = async (file) => JSON.parse(await fs.readFile(file, "utf8"));

async function withLock(dir, fn) {
  let release;
  try {
    release = await lockfile.lock(dir, { stale: 30000, update: 5000 });
  } catch (error) {
    if (error.code === "ELOCKED") throw new Error("任务正在运行，请稍后刷新", { cause: error });
    throw error;
  }
  try {
    return await fn();
  } finally {
    await release();
  }
}

function need(condition, message) {
  if (!condition) throw new Error(message);
}

function requireLatest(article, version) {
  need(
    Number.isInteger(version) && version === article.versions.at(-1)?.version,
    "预览版本已变化，请刷新后确认最新版本",
  );
}

function requireState(article, allowed) {
  need(
    allowed.includes(article.status),
    "当前状态无法进行该操作：" + article.status,
  );
}

function eligibleWithdrawalTarget(article) {
  return article.channel === "x" && article.versions.at(-1)?.version === article.receipt?.version
    ? xArticleWithdrawalTarget(article.receipt) : null;
}

function visible(article) {
  const { revisionRequests, ...publicArticle } = article;
  return {
    ...publicArticle,
    ...(unsupportedVideoCard(article) ? {videoCard:undefined,angles:[],angleIndex:undefined} : {}),
    channel: article.channel || "toutiao",
    ...(article.xhsFill ? { xhsFill:visibleXhsFill(article.xhsFill) } : {}),
    ...(article.versions.length || relatedDraftIds(article).length ? { sharedAngle:draftAngle(article) } : {}),
    ...(article.workingDraft ? { workingDraft:{...article.workingDraft,preview:channelDraftPreview(article.channel,article.workingDraft.title,article.workingDraft.paragraphs)} } : {}),
    // Earlier builds inferred replies from neighboring cards. Do not expose
    // those older guesses as samples even if they remain in a saved snapshot.
    ...(article.workflow === VIDEO_WORKFLOW && article.video?.post ?
      { video:{...article.video,post:{...article.video.post,replyContext:{status:"not_collected",replies:[]}}} } : {}),
    ...(article.channel === "xiaohongshu" && article.versions.length ? { xhsNote: checkXhsContent(article.versions.at(-1)) } : {}),
    withdrawalEligible: !!eligibleWithdrawalTarget(article),
    ...(article.excerpts?.some(e=>e.x) ? { hasXSource:true, excerpts:article.excerpts.map(({x,...excerpt})=>x ? {...excerpt,text:undefined} : excerpt) } : {}),
    versions: article.versions.map(
      ({ assetDir, imageFile, ...version }) => ({
        ...version,
        bodyHtml: renderMarkdown(version.paragraphs),
        ...(version.bodyImages?.length || version.illustrations?.length ? { blockHtml: version.paragraphs.map(p => renderMarkdown([p])) } : {}),
      }),
    ),
  };
}

function unsupportedVideoCard(article) {
  const card = article.videoCard;
  return article.workflow === VIDEO_WORKFLOW && card && (
    card.audioMethod !== "local_asr" || !Number.isFinite(card.duration) || !Array.isArray(card.audio) || !card.audio.length || !card.audio.every(item =>
      Number.isFinite(item?.at) && Number.isFinite(item.end) && item.at >= 0 && item.at < item.end && item.end <= card.duration &&
      typeof item.evidence === "string" && item.evidence.trim()));
}

function retryableVideo(article, error) {
  article.status = "uploaded";
  article.error = error;
  return true;
}

// A failed request may leave a durable checkpoint. Only apply recovery while owning
// the article lock, so an active writer in another process can never be reset.
function recover(article) {
  if (unsupportedVideoCard(article)) {
    delete article.videoCard;
    delete article.angleIndex;
    article.angles = [];
    return retryableVideo(article,"旧来源卡的音频未经核实。请用本地 ASR 重试");
  }
  if (article.workflow === VIDEO_WORKFLOW && article.status === "generating_angles")
    return retryableVideo(article,"上次视频分析中断，可从这里重试");
  let changed = false;
  if (article.channel === "xiaohongshu") {
    if (!article.xhsFill && article.receipt?.prepared) {
      article.xhsFill = { id: randomUUID(), version: article.receipt.version, phase: "prepared" };
      changed = true;
    }
    if (article.status === "preparing" && (article.xhsFill || !article.xhsPreflight)) {
      // Old builds did not checkpoint uploads; an interrupted old fill is ambiguous.
      article.xhsFill = { ...(article.xhsFill || { id: randomUUID(), version: article.versions.at(-1)?.version }),
        phase: "review_required" };
      delete article.xhsPreflight;
      article.status = "needs_attention";
      article.error = "上次小红书填写可能已上传图片。先检查原标签页，再清除填写记录。";
      return true;
    }
    if (article.xhsPreflight && article.status === "preparing") delete article.xhsPreflight;
  }
  const fallback = {
    generating_angles: article.excerpts ? "angles_queued" : "uploaded",
    writing: "choose_angle",
    revising: "preview",
    preparing: "preview",
    submitting: "uncertain",
  }[article.status];
  if (!fallback) return changed;
  article.status = fallback;
  article.error =
    fallback === "uncertain"
      ? (article.channel === "x" ? "提交被中断，请核对 X 文章" : "提交被中断，请核对头条作品列表")
      : "上次操作中断，可从这里重试";
  return true;
}

export function createWorkbench({
  root = dataRoot(),
  creative,
  publisher,
  xPublisher,
  xhsPublisher,
  fetchXImage,
  analyzeVideo = createVideoTopic(),
} = {}) {
  root = path.resolve(root);
  const articlesDir = path.join(root, "articles");
  const videoJobs = new Set();
  const contendedVideoJobs = new Set();
  const getCreative = async () => creative || (await import("./creative.mjs"));
  const publishers = createPublishingRegistry({ toutiao: publisher, x: xPublisher, xiaohongshu: xhsPublisher });
  const bindingsFile = path.join(root, "text-agents.json");
  const editorial=createPlatformEditorial({root,readJson,atomicWrite,withLock});
  async function bindings() {
    try { return await readJson(bindingsFile); }
    catch (e) { if (e.code === "ENOENT") return {}; throw e; }
  }
  const models = createModelSettings({root, readJson, atomicWrite, withLock});
  async function routeFor(action, settings) {
    const custom = textModelRoute((settings ?? await models.read()).text, defaultProfile());
    if (custom) return custom;
    const saved = await bindings();
    const route = saved[action] || saved.default;
    return route ? validateRoute(route) : undefined;
  }
  async function init() {
    await fs.mkdir(articlesDir, { recursive: true, mode: 0o700 });
  }
  function directory(id) {
    need(typeof id === "string" && idPattern.test(id), "稿件编号无效");
    return path.join(articlesDir, id);
  }
  const fileFor = (dir) => path.join(dir, "article.json");
  const related = article => draftFamily(article,async id=>{
    if(!idPattern.test(id))return null;
    return readJson(fileFor(directory(id))).catch(error=>{
      if(error.code==="ENOENT")return null;
      throw error;
    });
  });
  const sourceText = (dir, article) => article.excerpts
    ? JSON.stringify(article.excerpts.map(({x, ...excerpt}, index) => ({ sourceId: index + 1, ...excerpt })))
    : fs.readFile(path.join(dir, "source.txt"), "utf8");
  async function save(dir, article) {
    article.updatedAt = now();
    await atomicWrite(fileFor(dir), article);
  }
  async function read(dir) {
    const article = await readJson(fileFor(dir));
    if (contendedVideoJobs.has(article.id) && !["angles_queued","generating_angles"].includes(article.status))
      contendedVideoJobs.delete(article.id);
    const legacyFill = article.channel === "xiaohongshu" && article.receipt?.prepared && !article.xhsFill;
    if (
      !legacyFill && !unsupportedVideoCard(article) && !contendedVideoJobs.has(article.id) && ![
        "generating_angles",
        "writing",
        "revising",
        "preparing",
        "submitting",
      ].includes(article.status)
    )
      return article;
    if (await lockfile.check(dir, { stale: 30000 })) return article;
    try {
      return await withLock(dir, async () => {
        const latest = await readJson(fileFor(dir));
        const contended = contendedVideoJobs.delete(latest.id);
        if (recover(latest) ||
          (contended && latest.workflow === VIDEO_WORKFLOW && latest.status === "angles_queued" &&
            retryableVideo(latest,"上次未取得视频任务锁，可从这里重试"))) await save(dir, latest);
        return latest;
      });
    } catch (error) {
      if (error.message === "任务正在运行，请稍后刷新")
        return readJson(fileFor(dir));
      throw error;
    }
  }

  async function upload({ filename, base64 }) {
    need(
      typeof filename === "string" && /\.docx$/i.test(filename),
      "请选择 .docx 文件",
    );
    need(
      typeof base64 === "string" &&
        base64.length <= Math.ceil(maxUpload / 3) * 4 &&
        base64.length > 0 &&
        base64.length % 4 === 0 &&
        !/[^A-Za-z0-9+/=]/.test(base64),
      "DOCX 为空、编码错误或超过 24 MiB",
    );
    const bytes = Buffer.from(base64, "base64");
    need(
      bytes.length <= maxUpload && bytes[0] === 0x50 && bytes[1] === 0x4b,
      "请上传有效的 DOCX 文件",
    );
    const id = randomUUID();
    const dir = directory(id);
    await fs.mkdir(dir, { mode: 0o700 });
    try {
      const sourcePath = path.join(dir, "source.docx");
      await fs.writeFile(sourcePath, bytes, { mode: 0o600 });
      let text, sourceImages;
      try {
        const result = await run("python3", [sourceReader, sourcePath, path.join(dir, "source-assets")], {
          maxBuffer: 1024 * 1024,
          timeout: 15000,
        });
        ({ text, images: sourceImages } = JSON.parse(result.stdout));
      } catch (error) {
        throw new Error(
          error.code === "ENOENT"
            ? "读取 DOCX 需要 Python 3"
            : "无法读取 DOCX：" + (error.stderr?.trim() || "文件损坏"),
        );
      }
      await fs.writeFile(path.join(dir, "source.txt"), text, { mode: 0o600 });
      const article = {
        id,
        filename: path.basename(filename),
        sourceImages,
        status: "uploaded",
        createdAt: now(),
        angles: [],
        versions: [],
      };
      await save(dir, article);
      return visible(article);
    } catch (error) {
      await fs.rm(dir, { force: true, recursive: true });
      throw error;
    }
  }

  async function regenerateCover(dir, article, payload) {
    requireState(article,draftStates);
    requireLatest(article,payload.version);
    noWorkingDraft(article);
    need(!article.pendingPublicationAction,"请先核对当前发布操作");
    const requestId=payload.requestId;
    if(requestId!=null) {
      need(typeof requestId==="string"&&idPattern.test(requestId),"改稿请求编号无效");
      if(article.revisionRequests?.includes(requestId))return;
      article.revisionRequests=[...(article.revisionRequests||[]),requestId].slice(-24);
    }
    const baseVersion=article.versions.at(-1).version;
    const run={action:"cover_only",baseVersion,requestId,startedAt:now(),phase:"resolve_image"};
    const fallback=article.status;
    article.revisionRun=run;
    article.status="revising";
    delete article.error;
    await save(dir,article);
    try {
      const app=await getCreative();
      const style=await editorial.forRun(article.channel||"toutiao",{coverOnly:true});
      need(typeof app.regenerateCover==="function","当前 DSH 创作服务不支持单独换封面");
      const imageOverride = imageModelRoute((await models.read()).image);
      await replaceCover({dir,article,generate:args=>app.regenerateCover({...args,editorial:style,imageOverride}),observe:info=>Object.assign(run,info),save:async next=>{
        const saved={...article,versions:[...article.versions,next],status:"preview",
          revisionRun:{...run,phase:"completed",finishedAt:now()}};
        delete saved.receipt;
        await save(dir,saved);
        article.versions=saved.versions;
        article.status=saved.status;
        article.updatedAt=saved.updatedAt;
        article.revisionRun=saved.revisionRun;
        delete article.receipt;
      }});
    } catch(error) {
      article.status=fallback;
      article.error=error.message;
      article.revisionRun={...run,finishedAt:now(),errorCode:error.code||"image_failed"};
      await save(dir,article);
    }
  }

  async function makeVersion(dir, article, action, payload) {
    const revision = action === "revise";
    const previous = article.versions.at(-1);
    const linked = relatedDraftIds(article).length>0;
    let angle = (revision || linked) ? familyAngle(await related(article)) || draftAngle(article) : null;
    const illustrationCount = checkCount(payload.illustrationCount ?? article.illustrationCount ?? "auto");
    const revisionId = revision ? payload.requestId : undefined;
    if (revisionId != null) {
      need(typeof revisionId === "string" && idPattern.test(revisionId), "改稿请求编号无效");
      // Browser transport may replay the same POST after a lost connection.
      // Check before the latest-version guard and never run the model twice.
      if (article.revisionRequests?.includes(revisionId)) return;
    }
    if (revision) {
      requireState(article, draftStates);
      requireLatest(article, payload.version);
      need(
        typeof payload.instruction === "string" &&
          payload.instruction.trim() &&
          payload.instruction.length <= 8000,
        "请填写不超过 8000 字的修改意见",
      );
    } else {
      requireState(article, ["choose_angle"]);
      need(
        Number.isInteger(payload.angleIndex) &&
          article.angles[payload.angleIndex],
        "请选择一个候选角度",
      );
      need(defaults.includes(payload.style), "请选择已有的风格模板");
      const channel = payload.channel ?? article.channel ?? "toutiao";
      need(["toutiao", "x", "xiaohongshu"].includes(channel), "不支持的发布渠道");
      need(!linked || channel === article.channel, "请在对应渠道稿中生成文章");
      const chosen=article.angles[payload.angleIndex].trim();
      need(!angle || angle.text===chosen, "渠道稿必须沿用共享选题角度，不能重新选题");
      angle ||= {id:article.id,text:chosen};
      article.channel = channel;
      article.angleIndex = payload.angleIndex;
      article.style = payload.style;
    }
    need(angle?.text,"没有可用的共享选题角度，请先从原稿选题");
    const channel = article.channel || "toutiao";
    // Keep originals in the source snapshot; only Toutiao places them in drafts.
    const sourceImages = channel === "toutiao" ? (article.sourceImages || []) : [];
    const fallback = article.status;
    const work = await fs.mkdtemp(path.join(dir, ".work-"));
    const revisionRun = revision ? { action:"revise", baseVersion:previous.version,requestId:revisionId,startedAt:now(),phase:"dsh_text" } : undefined;
    if (revisionRun) article.revisionRun=revisionRun;
    try {
      article.status = revision ? "revising" : "writing";
      delete article.error;
      if (revisionId) article.revisionRequests = [...(article.revisionRequests || []), revisionId].slice(-24);
      await save(dir, article);
      const settings = await models.read();
      const route = await routeFor(action, settings);
      const imageOverride = imageModelRoute(settings.image);
      const editorialStyle=await editorial.forRun(channel);
      if (revisionRun) {
        revisionRun.profile = route?.profile || defaultProfile();
        if (route) {revisionRun.provider=route.label || route.provider; revisionRun.model=route.model;}
      }
      const draft = await (
        await getCreative()
      ).createDraft({
        route, imageOverride, editorial:editorialStyle, observe: info => {if(revisionRun) Object.assign(revisionRun,info);},
        text: await sourceText(dir, article),
        angle: angle.text,
        style: article.style,
        illustrationCount,
        sourceImages,
        channel,
        previous: previous && {
          ...previous,
          imagePath: path.join(dir, previous.assetDir, previous.imageFile),
        },
        instruction: revision ? payload.instruction.trim() : undefined,
        dir: work,
      });
      need(
        typeof draft.title === "string" &&
          draft.title.trim() &&
          Array.isArray(draft.paragraphs) &&
          draft.paragraphs.length &&
          draft.paragraphs.every((p) => typeof p === "string" && p.trim()),
        "生成服务返回了空正文",
      );
      need(
        Buffer.isBuffer(draft.image) &&
          draft.image.length &&
          ["image/png", "image/jpeg"].includes(draft.imageType),
        "生成服务未返回可用配图",
      );
      if (channel === "x") checkXContent(draft);
      if (channel === "xiaohongshu") checkXhsContent(draft);
      const pictures = validatePlan(draft.illustrations ?? [], draft.paragraphs, illustrationCount, channel === "x");
      checkAssets(pictures, draft.image, channel === "x");
      const version = article.versions.length + 1;
      const assetDir = "v" + version + "-" + randomUUID().slice(0, 8);
      const imageFile =
        draft.imageType === "image/png"
          ? "illustration.png"
          : "illustration.jpg";
      const output = path.join(work, assetDir);
      await fs.mkdir(output, { mode: 0o700 });
      await fs.writeFile(path.join(output, imageFile), draft.image, {
        mode: 0o600,
      });
      const paragraphs = draft.paragraphs.map((p) => p.trim());
      const title = draft.title.trim();
      const bodyImages = sourceImages.map(({ id }) => {
        const suggested = draft.placements?.find?.((x) => x?.id === id)?.after;
        const saved = previous?.bodyImages?.find((x) => x.id === id)?.after;
        const sameText = previous?.paragraphs?.every((p,i) => p === paragraphs[i]) &&
          previous?.paragraphs?.length === paragraphs.length;
        const after = Number.isInteger(suggested) ? suggested : sameText ? saved : null;
        return { id, after: Number.isInteger(after) && after >= 0 && after <= paragraphs.length ? after : null };
      });
      const next = {
        illustrations: await saveIllustrations(output, pictures),
        coverHash: digest(draft.image),
        version,
        assetDir,
        imageFile,
        imageText: draft.imageText,
        sharedAngle: angle,
        editorialProfile: editorialStyle && {revision:editorialStyle.revision,skillIds:editorialStyle.skillIds},
        bodyImages,
        title,
        paragraphs,
        sources: draft.sources || [],
        instruction: revision ? payload.instruction.trim() : undefined,
        createdAt: now(),
      };
      await fs.writeFile(path.join(output, "article.md"), articleMarkdown(next, sourceImages), {mode:0o600});
      await fs.rename(output, path.join(dir,assetDir));
      article.versions.push(next);
      article.sharedAngle=angle;
      article.illustrationCount = illustrationCount;
      article.status = "preview";
      if(revisionRun) Object.assign(revisionRun,{phase:"completed",finishedAt:now()});
      delete article.receipt;
    } catch (error) {
      if(revisionRun) Object.assign(revisionRun,{finishedAt:now(),errorCode:error.code||"revision_failed"});
      article.status = fallback;
      article.error = error.message;
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
    await save(dir, article);
    if (!revision && article.status === "preview")
      await atomicWrite(path.join(root, "style.json"), article.style);
  }

  async function send(dir, article, payload, checking, prepareOnly = false) {
    need(!article.pendingPublicationAction, "请先核对撤回结果，不能用发布核对覆盖此次操作");
    const version = article.versions.at(-1);
    const isX = article.channel === "x";
    const isXhs = article.channel === "xiaohongshu";
    if (isXhs && !prepareOnly && !checking) {
      const adapter=await publishers.get("xiaohongshu");
      const connection=await adapter.browserConnection?.();
      need(connection?.submitAvailable===true,"小红书需在创作平台人工确认并发布");
      const gate=path.join(root,"publisher");
      await fs.mkdir(gate,{recursive:true,mode:0o700});
      await withLock(gate,()=>submitXhs({article,payload,adapter,save:()=>save(dir,article),now}));
      return;
    }
    if (isXhs) {
      need(prepareOnly && !checking, "小红书需在创作平台人工确认作品状态");
      need(payload.confirm === true, "请明确确认将本版本图片和文案填写到小红书，不提交");
      need(!article.xhsFill && !article.receipt?.prepared,
        "请先检查原小红书标签页，再清除填写记录以避免重复上传。");
    }
    if (!isX && !isXhs && !checking && article.sourceImages?.length && version) {
      need(version.bodyImages?.length === article.sourceImages.length &&
        version.bodyImages.every((x) => Number.isInteger(x.after)), "有来源原图尚未定位，已停止提交。");
      need((await publishers.get()).supportsInlineSourceImages === true,
        "当前发布通道还不能核对多张原图，已停止提交。");
    }
    if (checking)
      requireState(article, ["uncertain", "reviewing", "published"]);
    else {
      requireState(article, draftStates);
      requireLatest(article, payload.version);
      noWorkingDraft(article);
    }
    if (["reviewing", "published"].includes(article.status)) return;
    if (isX) {
      checkXContent(version);
      need(!version.bodyImages?.length, "X 英文稿不能包含来源原图");
      if (!checking && !prepareOnly) {
        need(article.receipt?.prepared && article.receipt.account && article.receipt.draftId &&
          article.receipt.version === version.version &&
          payload.confirm === true && payload.account === article.receipt.account &&
          payload.draftId === article.receipt.draftId, "请先填写 X 草稿并确认当前账号、英文图文及版本");
      }
    }
    const adapter = await publishers.get(article.channel);
    const base = path.join(dir, version.assetDir);
    const images = layout(version, article.sourceImages);
    const coverSource = images.find(x=>x.id===version.coverImageId);
    const imagePath = path.join(base, coverSource?.file || version.imageFile);
    if (!checking) {
      if (version.illustrations?.length)
        need(adapter.supportsIllustrations === true, "发布通道不支持正文配图，已停止提交");
      if (!coverSource && version.coverHash)
        need(digest(await fs.readFile(imagePath)) === version.coverHash,"封面已变化，请重新核对");
      validatePlan(version.illustrations || [], version.paragraphs, "auto", isX);
      for (const item of images) {
        if (item.source) await fs.access(path.join(base,item.file));
        else await readIllustration(base,item);
      }
    }
    const publisherDir = path.join(root, "publisher");
    await fs.mkdir(publisherDir, { recursive: true, mode: 0o700 });
    await withLock(publisherDir, async () => {
      let submitted = checking;
      article.status = checking ? "uncertain" : "preparing";
      if (isXhs) article.xhsPreflight = true;
      delete article.error;
      await save(dir, article);
      try {
        const params = {
          id: article.id,
          version: version.version,
          title: version.title,
          paragraphs: version.paragraphs,
          imagePath,
          inlineImages: images.map(({id,file,after,caption})=>({id,after,caption,imagePath:path.join(base,file)})),
          dir,
          previousReceipt: article.receipt,
          prepareOnly,
          ...(isX ? {
            confirm:payload.confirm,
            onPrepareStarted:async()=>{
              need(prepareOnly,"只能在填写草稿时记录 X 上传");
              need(article.xPreparation?.version!==version.version,"此版本已有 X 填写记录，请先检查浏览器原草稿，避免重复上传");
              article.xPreparation={version:version.version,startedAt:now()};
              try{await save(dir,article);}
              catch(error){delete article.xPreparation;throw error;}
            },
          } : {}),
          ...(isXhs ? {
            confirm: payload.confirm,
            onFirstUpload: async () => {
              need(!article.xhsFill, "当前稿件已有小红书填写记录");
              const attempt = { id: randomUUID(), version: version.version, phase: "upload_started", startedAt: now() };
              article.xhsFill = attempt;
              try { await save(dir, article); }
              catch (error) { delete article.xhsFill; throw error; }
            },
          } : {}),
          onSubmitting: async (evidence = {}) => {
            need(!prepareOnly, "只填写的操作不得提交");
            need(!submitted, "这次送审已启动，请核对作品列表");
            article.status = "submitting";
            article.receipt = {
              ...evidence,
              channel: article.channel || "toutiao",
              version: version.version,
              submittedAt: now(),
            };
            await save(dir, article);
            submitted = true;
          },
        };
        const result = await (checking
          ? adapter.reconcile(params)
          : adapter.publish(params));
        if (isXhs) {
          need(["preview", "needs_login", "needs_attention"].includes(result?.status), "小红书只支持填写，不会提交");
          if (result.prepared || result.status === "preview") {
            need(article.xhsFill && result.prepared === true && result.status === "preview", "小红书未核对填写结果");
            if(result.anchor) article.xhsFill.anchor=result.anchor;
          }
        }
        need(
          result &&
            [
              ...(prepareOnly ? ["preview"] : []),
              "reviewing",
              "published",
              "uncertain",
              "needs_login",
              "needs_attention",
            ].includes(result.status),
          "平台返回未知状态",
        );
        const {anchor:_privateAnchor,...publicResult}=result;
        article.receipt = {
          ...article.receipt,
          ...publicResult,
          channel: article.channel || "toutiao",
          version: version.version,
          checkedAt: now(),
        };
        article.status = result.status;
        if (submitted && !["reviewing", "published"].includes(article.status))
          article.status = "uncertain";
        if (!["reviewing", "published", "preview"].includes(article.status))
          article.error = result.message;
      } catch (error) {
        article.status = submitted ? "uncertain" : "needs_attention";
        article.error = error.message;
      }
      if (isXhs) {
        delete article.xhsPreflight;
        if (article.xhsFill) {
          const prepared = article.status === "preview" && article.receipt?.prepared === true;
          article.xhsFill.phase = prepared ? "prepared" : "review_required";
          if (!prepared) {
            article.status = "needs_attention";
            article.error = "小红书标签页可能已有部分内容。先检查原标签页，再清除填写记录。";
          }
        }
      }
      await save(dir, article);
    });
  }

  function queueAngles(id) {
    void dispatch("angles", { id, queuedOnly: true }).catch((error) => {
      if (error.message !== "任务正在运行，请稍后刷新") console.error(error.message);
    });
  }

  async function capture({ id, excerpts }) {
    const dir = directory(id);
    need(Array.isArray(excerpts) && excerpts.length > 0 && excerpts.length <= 30, "请选择 1 至 30 条摘录");
    const snapshot = excerpts.map(({ text, title, url, capturedAt, note, x } = {}) => {
      need(typeof text === "string" && text.trim() && text.length <= 200000, "每份素材需包含 1 至 20 万字");
      need(typeof url === "string" && url.length <= 2048 && /^https?:\/\//i.test(url), "摘录须来自网页");
      const source = new URL(url);
      need(!source.username && !source.password, "来源链接含有登录凭据");
      need(typeof title === "string" && title.length <= 300, "来源标题过长");
      need(typeof capturedAt === "string" && capturedAt.length <= 32 && Number.isFinite(Date.parse(capturedAt)), "采集时间无效");
      need(typeof note === "string" && note.length <= 2000, "每条备注最多 2000 字");
      return { text, title, url, capturedAt, note, ...(x == null ? {} : { x:xSnapshot(url,x) }) };
    });
    need(JSON.stringify(snapshot.map(({x,...e})=>e)).length <= 300000 && Buffer.byteLength(JSON.stringify(snapshot)) <= 1800000, "请将本次素材缩减到 30 万字以内");
    await init();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const existing = await readJson(fileFor(dir)).catch(error=>{if(error.code!=='ENOENT') throw error;});
    if(existing) {
      if(JSON.stringify(existing.excerpts)!==JSON.stringify(snapshot)) throw Object.assign(new Error("此任务编号已绑定另一批素材"),{statusCode:409});
      return captureStatus(id);
    }
    const assets = await saveXImages(dir,snapshot,fetchXImage);
    // A create-only link publishes the complete snapshot in one filesystem operation.
    const stage = path.join(dir, randomUUID() + ".capture");
    try {
      await atomicWrite(stage, {
        id, excerpts: snapshot, filename: snapshot[0].title || "网页摘录",
        ...assets,
        status: snapshot.some(e=>e.x) ? "uploaded" : "angles_queued", createdAt: now(), updatedAt: now(), angles: [], versions: [],
      });
      try {
        await fs.link(stage, fileFor(dir));
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const existing = await readJson(fileFor(dir));
        if (JSON.stringify(existing.excerpts) !== JSON.stringify(snapshot)) {
          throw Object.assign(new Error("此任务编号已绑定另一批素材"), { statusCode: 409 });
        }
      }
    } finally {
      await fs.rm(stage, { force: true });
    }
    return captureStatus(id);
  }

  async function captureStatus(id) {
    const article = await read(directory(id));
    need(article.excerpts, "网页摘录任务不存在");
    if (article.status === "angles_queued") queueAngles(id);
    return { id, status: article.status, angles: article.angles, error: article.error };
  }

  async function retryCapture(id) {
    const dir = directory(id);
    await withLock(dir, async () => {
      const article = await readJson(fileFor(dir));
      need(article.excerpts, "网页摘录任务不存在");
      requireState(article, ["uploaded", "angles_queued"]);
      article.status = "angles_queued";
      delete article.error;
      await save(dir, article);
    });
    return captureStatus(id);
  }

  async function resumeCaptures() {
    await init();
    for (const id of await fs.readdir(articlesDir)) {
      if (!idPattern.test(id)) continue;
      const article = await read(directory(id)).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (article?.workflow === VIDEO_WORKFLOW && ["angles_queued","generating_angles"].includes(article.status))
        queueVideo(id);
      else if (article?.status === "angles_queued") queueAngles(id);
    }
  }

  let drainingVideo = false;
  function queueVideo(id) {
    contendedVideoJobs.delete(id);
    videoJobs.add(id);
    if (drainingVideo) return;
    drainingVideo = true;
    void (async () => {
      try {
        for (const job of videoJobs) {
          try { await dispatch("angles", {id:job,queuedOnly:true}); }
          catch (e) {
            // A startup lock can outlive its crashed process. Keep this ID
            // until a normal status read can take the lock and expose retry.
            if (e.cause?.code === "ELOCKED") contendedVideoJobs.add(job);
            else console.error(e.message);
          }
          videoJobs.delete(job);
        }
      } finally { drainingVideo = false; }
    })();
  }

  function videoSource({url,base64,filename}) {
    need(!!url !== !!base64, "请选择一种视频来源");
    if (url) return {video:{url:youtubeWatch(url),kind:"youtube"}};
    need(typeof base64 === "string" && base64.length <= Math.ceil(VIDEO_MAX_BYTES / 3) * 4 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(base64) && base64.length % 4 === 0, "本地 MP4 上传格式无效或超过 24 MiB");
    const bytes = Buffer.from(base64,"base64");
    validateMP4(bytes);
    const name = typeof filename === "string" ? path.basename(filename.replaceAll("\\","/")).trim().slice(0,160) : "";
    return {video:{kind:"local"},name:name || "本地 MP4",bytes};
  }

  async function videoCreate(payload = {}, metadataOnly = false) {
    const post = originalPost(payload.post);
    need(!metadataOnly || post && payload.url == null && payload.base64 == null, "扩展只能传送原帖元数据");
    const {video={},name,bytes} = metadataOnly ? {} : videoSource(payload);
    const id = randomUUID();
    const dir = directory(id);
    await fs.mkdir(dir,{mode:0o700});
    try {
      if (bytes) await fs.writeFile(path.join(dir,"input.mp4"),bytes,{mode:0o600});
      const article = {id,workflow:VIDEO_WORKFLOW,filename:name || (post?.author ? "视频选题 · "+post.author : "视频选题"),
        video:{post,...video},status:metadataOnly ? "uploaded" : "angles_queued",createdAt:now(),angles:[],versions:[]};
      await save(dir,article);
      if (!metadataOnly) queueVideo(id);
      return visible(article);
    } catch (e) { await fs.rm(dir,{recursive:true,force:true}); throw e; }
  }

  async function videoDispatch(dir,article,action,payload) {
    switch (action) {
      case "video_provide": {
        requireState(article,["uploaded"]);
        const {video,name,bytes} = videoSource(payload);
        // Only an explicit source replacement invalidates extracted evidence.
        await fs.rm(path.join(dir,"video-evidence"),{recursive:true,force:true});
        await fs.rm(path.join(dir,"input.mp4"),{force:true});
        if (bytes) {
          await fs.writeFile(path.join(dir,"input.mp4"),bytes,{mode:0o600});
          article.filename = name;
        }
        article.video = {post:article.video.post,...video};
        article.status = "angles_queued";
        delete article.error;
        break;
      }
      case "video_retry":
        requireState(article,["uploaded","angles_queued"]);
        need(article.video.kind,"请先提供视频来源");
        article.status = "angles_queued";
        delete article.error;
        break;
      case "video_select":
        requireState(article,["choose_angle"]);
        need(Number.isInteger(payload.angleIndex) && payload.angleIndex >= 0 && payload.angleIndex < article.angles.length,"角度编号无效");
        article.angleIndex = payload.angleIndex;
        break;
      case "angles":
        if (!payload.queuedOnly || article.status !== "angles_queued") return visible(article);
        article.status = "generating_angles";
        delete article.error;
        await save(dir,article);
        try {
          const {card,angles} = await analyzeVideo(dir,article.video);
          article.videoCard = card;
          article.angles = angles;
          article.status = "choose_angle";
        } catch (error) {
          article.status = "uploaded";
          article.error = error.message;
        }
        break;
      default: throw Error("视频选题只支持素材分析与角度确认，不会生成或发布稿件");
    }
    await save(dir,article);
    return visible(article);
  }

  async function dispatch(action, payload = {}) {
    await init();
    if (action === "model_settings") return models.list();
    if (action === "save_model_setting") return models.save(payload);
    if (action === "platform_editorial") return editorial.list();
    if (action === "save_platform_editorial") return editorial.save(payload);
    if (action === "agent_settings") return { bindings: await bindings(), profiles: await profiles(), profile: defaultProfile() };
    if (action === "agent_catalog") return catalog(payload.profile);
    if (action === "agent_probe") return probe(payload);
    if (action === "agent_bind") {
      need(actions.includes(payload.action), "未知创作动作");
      const route = payload.route && await validateRoute(payload.route);
      return withLock(root, async () => {
        const saved = await bindings();
        if (route) saved[payload.action] = route;
        else delete saved[payload.action];
        await atomicWrite(bindingsFile, saved);
        return saved;
      });
    }
    if (action === "list") {
      const dirs = (await fs.readdir(articlesDir)).filter((id) =>
        idPattern.test(id),
      );
      const articles = [];
      for (const id of dirs) {
        try {
          articles.push(visible(await read(directory(id))));
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
      let lastStyle = defaults[0];
      try {
        lastStyle = await readJson(path.join(root, "style.json"));
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      return {
        articles: articles.sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt),
        ),
        styles: defaults,
        lastStyle,
      };
    }
    if (action === "upload") return upload(payload);
    if (action === "video_create") return videoCreate(payload);
    if (action === "browser_connection") return publishers.connection(payload.channel);
    if (action === "login" || action === "account")
      return (await publishers.get(payload.channel))[action]();
    const dir = directory(payload.id);
    if (action === "get") return visible(await read(dir));
    if (action === "video_sheet") {
      const article = await read(dir);
      need(article.workflow === VIDEO_WORKFLOW && article.videoCard, "尚无视频采样图");
      const jpg = await fs.readFile(path.join(dir,"video-evidence","frames.jpg"));
      return {dataUrl:"data:image/jpeg;base64,"+jpg.toString("base64")};
    }
    if (action === "x_source") {
      const a = await readJson(fileFor(dir));
      const available = new Set((a.sourceImages || []).map(img=>img.id));
      return {missingImages:a.missingImages || 0, items:(a.excerpts || []).filter(e=>e.x).map(e=>({
        title:e.title,url:e.url,...e.x,blocks:e.x.blocks.map(b=>b.type==='image'
          ? {type:b.type,text:b.text,id:available.has(xImageId(b.url)) ? xImageId(b.url) : null} : b),
      }))};
    }
    if (action === "source_image") {
      const a = await readJson(fileFor(dir));
      const entry = a.sourceImages?.find((x) => x.id === payload.imageId);
      need(entry && /^(?:word-\d{3}|x-[a-f0-9]{24}-[a-f0-9]{16})\.(png|jpg)$/.test(entry.file), "原图不存在");
      const data = await fs.readFile(path.join(dir, "source-assets", entry.file));
      return {dataUrl: "data:image/" + (entry.file.endsWith(".png") ? "png" : "jpeg") + ";base64," + data.toString("base64")};
    }
    if (action === "compare") {
      const article = await readJson(fileFor(dir));
      const base = article.versions.find((v) => v.version === payload.base);
      const target = article.versions.find((v) => v.version === payload.version);
      need(base && target && base.version < target.version, "请选择两个有效版本");
      const readImage = (v) => fs.readFile(path.join(dir, v.assetDir, v.imageFile));
      const [oldImage, newImage] = await Promise.all([readImage(base), readImage(target)]);
      return { ...compareVersions(base, target), imageChanged: !oldImage.equals(newImage),
        illustrationsChanged: JSON.stringify(base.illustrations || []) !== JSON.stringify(target.illustrations || []),
        sourceImagesChanged: JSON.stringify(base.bodyImages || []) !== JSON.stringify(target.bodyImages || []) };
    }
    if (action === "image") {
      const article = await readJson(fileFor(dir));
      const version = article.versions.find(
        (v) => v.version === payload.version,
      );
      need(version, "预览版本不存在");
      const asset = payload.imageId == null ? null : version.illustrations?.find(x=>x.id===payload.imageId);
      need(payload.imageId == null || asset, "正文配图不存在");
      const image = asset ? await readIllustration(path.join(dir,version.assetDir),asset)
        : await fs.readFile(path.join(dir, version.assetDir, version.imageFile));
      return {
        dataUrl:
          "data:image/" +
          ((asset?.file || version.imageFile).endsWith(".png") ? "png" : "jpeg") +
          ";base64," +
          image.toString("base64"),
      };
    }
    const result = await withLock(dir, async () => {
      const article = await readJson(fileFor(dir));
      if (recover(article)) await save(dir, article);
      if (article.workflow === VIDEO_WORKFLOW) return videoDispatch(dir,article,action,payload);
      if (action !== "generate" && payload.channel != null)
        need(payload.channel === (article.channel || "toutiao"), "发布渠道与稿件不符");
      switch (action) {
        case "record_xhs_note": {
          need(article.channel === "xiaohongshu" && payload.confirm === true,
            "请确认本人已在小红书发布此稿");
          requireState(article, [...draftStates,"reviewing","submitted","uncertain"]);
          requireLatest(article, payload.version);
          need(!article.xhsFill || article.xhsFill.version === payload.version,
            "之前的填写记录属于另一个版本，请先检查原标签页并清除填写记录");
          const url = xhsNoteLink(payload.url);
          article.status = "submitted_manually";
          article.receipt = { channel: article.channel, version: payload.version, url, checkedAt: now(),
            message: "已记录人工发布链接，未独立核实笔记公开状态" };
          if(article.xhsFill)article.xhsFill.phase="submitted";
          delete article.error;
          await save(dir, article);
          break;
        }
        case "reset_xhs_fill": {
          need(article.channel === "xiaohongshu" && payload.confirm === true,
            "请先检查或处理原小红书标签页");
          requireState(article, draftStates);
          requireLatest(article, payload.version);
          need(article.xhsFill?.id && article.xhsFill.id === payload.attemptId,
            "填写记录已变化，请刷新后重新核对");
          delete article.xhsFill;
          delete article.receipt;
          article.status = "preview";
          delete article.error;
          await save(dir, article);
          break;
        }
        case "other_channel": {
          requireLatest(article, payload.version);
          const originChannel=article.channel||"toutiao";
          const channel=payload.targetChannel ?? (originChannel==="x" ? "toutiao" : "x");
          need(["toutiao","x","xiaohongshu"].includes(channel)&&channel!==originChannel,"不支持的目标渠道");
          const sourceFamily=await related(article);
          const angle=familyAngle(sourceFamily);
          need(angle?.text&&idPattern.test(angle.id),"找不到原稿共享的选题角度");
          const topicLock=path.join(root,"topic-locks",angle.id);
          await fs.mkdir(topicLock,{recursive:true,mode:0o700});
          const target=await withLock(topicLock,async()=>{
            const family=await related(article);
            const existing=family.filter(a=>(a.channel||"toutiao")===channel);
            need(existing.length<=1,"同一平台存在多份渠道稿，请先核对");
            if(existing.length)return {existing:existing[0]};
            const id=randomUUID();
            const targetDir=directory(id);
            const {filename,excerpts,sourceImages,missingImages,style}=article;
            await fs.mkdir(targetDir,{mode:0o700});
            let linked=false;
            try {
              if(!excerpts)for(const file of ["source.docx","source.txt"])
                await fs.copyFile(path.join(dir,file),path.join(targetDir,file));
              if(sourceImages?.length)
                await fs.cp(path.join(dir,"source-assets"),path.join(targetDir,"source-assets"),{recursive:true});
              const back=channel==="xiaohongshu"?{xhsOriginId:article.id}:originChannel==="xiaohongshu"?
                {xhsCounterpartId:article.id}:{counterpartId:article.id};
              await save(targetDir,{id,channel,...back,channelSiblings:{[originChannel]:article.id},
                filename,excerpts,sourceImages,missingImages,angles:[angle.text],angleIndex:0,sharedAngle:angle,
                style,illustrationCount:article.illustrationCount,status:"choose_angle",versions:[],createdAt:now()});
              article.channelSiblings={...article.channelSiblings,[channel]:id};
              if(channel==="xiaohongshu") article.xhsCounterpartId=id;
              else if(originChannel!=="xiaohongshu") article.counterpartId=id;
              article.sharedAngle=angle;
              await save(dir,article);
              linked=true;
              return {id,style};
            }finally{
              if(!linked)await fs.rm(targetDir,{recursive:true,force:true});
            }
          });
          if(target.existing)return visible(target.existing);
          return dispatch("generate",{id:target.id, channel,angleIndex:0,style:target.style});
        }
        case "angles":
          if (payload.queuedOnly && article.status !== "angles_queued") break;
          requireState(article, ["uploaded", "angles_queued"]);
          article.status = "generating_angles";
          delete article.error;
          await save(dir, article);
          try {
            const choices = await (
              await getCreative()
            ).createAngles({
              route: await routeFor("angles"),
              text: await sourceText(dir, article),
            });
            need(
              Array.isArray(choices) &&
                choices.length === 3 &&
                choices.every((s) => typeof s === "string" && s.trim()) &&
                new Set(choices.map((s) => s.trim())).size === 3,
              "生成服务必须提供三个不同的角度",
            );
            article.angles = choices.map((s) => s.trim());
            article.status = "choose_angle";
          } catch (error) {
            article.status = "uploaded";
            article.error = error.message;
          }
          await save(dir, article);
          break;
        case "save_channel_draft":
        case "finalize_channel_draft": {
          const result = await channelDraft({action,article,dir,payload,save});
          return result ?? visible(article);
        }
        case "regenerate_cover":
          if (!article.revisionRequests?.includes(payload.requestId)) await regenerateCover(dir,article,payload);
          break;
        case "generate":
        case "revise":
          noWorkingDraft(article);
          if (action==="revise"&&isCoverOnly(payload.instruction)) {
            if (!article.revisionRequests?.includes(payload.requestId)) await regenerateCover(dir,article,payload);
          } else await makeVersion(dir, article, action, payload);
          break;
        case "place_illustrations":
        case "place_source_images": {
          noWorkingDraft(article);
          const generated = action === "place_illustrations";
          if (!generated)
          need((article.channel || "toutiao") === "toutiao", "仅头条稿可插入来源原图");
          requireState(article, draftStates);
          requireLatest(article, payload.version);
          const v = article.versions.at(-1), src = article.sourceImages || [];
          const picks = payload.placements;
          const entries = generated ? v.illustrations : src;
          need(entries?.length && Array.isArray(picks) && picks.length === entries.length &&
            entries.every(x => picks.some(y => y?.id === x.id && Number.isInteger(y.after) &&
              y.after >= (generated ? 1 : 0) && y.after <= v.paragraphs.length)), "请给每张图片选择有效位置");
          const coverImageId = generated ? v.coverImageId : payload.coverImageId || undefined;
          if(coverImageId) need(src.some(x=>x.id===coverImageId),"请选择有效的封面原图");
          const illustrations = generated ? validatePlan(entries.map(x=>({...x,after:picks.find(y=>y.id===x.id).after})),v.paragraphs)
            : v.illustrations || [];
          const bodyImages = generated ? v.bodyImages : picks.map(({id,after})=>({id,after}));
          const version = v.version+1;
          const assetDir = "v" + version + "-" + randomUUID().slice(0,8);
          const output = path.join(dir,assetDir);
          await fs.mkdir(output,{mode:0o700});
          await fs.copyFile(path.join(dir,v.assetDir,v.imageFile),path.join(output,v.imageFile));
          for(const item of illustrations) {
            const bytes=await readIllustration(path.join(dir,v.assetDir),item);
            await fs.writeFile(path.join(output,item.file),bytes,{mode:0o600});
          }
          const next={...v,version,assetDir,bodyImages,coverImageId,illustrations,
            instruction:generated?"调整正文配图位置":"调整来源原图位置",createdAt:now()};
          await fs.writeFile(path.join(output,"article.md"),articleMarkdown(next,src),{mode:0o600});
          article.versions.push(next);
          delete article.receipt;
          article.status="preview";
          delete article.error;
          await save(dir,article);
          break;
        }
        case "withdraw":
        case "reconcile_withdrawal": {
          need(article.channel === "x", "该渠道仅支持在原平台手动撤回，请打开作品管理");
          const checking = action === "reconcile_withdrawal";
          if (checking) {
            requireState(article, ["uncertain", "published"]);
            if (article.status === "uncertain")
              need(article.pendingPublicationAction === "withdraw", "当前待核对状态不是撤回");
          } else {
            requireState(article, ["published"]);
          }
          const target = eligibleWithdrawalTarget(article);
          need(target, "不是可自动撤回的 X Articles 回执，请在原平台手动操作");
          const { platformId, account } = target;
          const version = article.versions.at(-1);
          if (!checking) {
            need(!article.pendingPublicationAction && platformId === payload.platformId &&
              payload.confirm === true && payload.account === account, "请先核对并明确确认这条作品和发布账号");
            requireLatest(article, payload.version);
          }
          const adapter = await publishers.get(article.channel);
          const operation = checking ? "reconcileWithdrawal" : "withdraw";
          need(typeof adapter[operation] === "function", "当前渠道未接通该操作；不会改动真实作品");
          const gate = path.join(root, "publisher");
          await fs.mkdir(gate, { recursive: true, mode: 0o700 });
          await withLock(gate, async () => {
            const originalStatus = article.status;
            const onAction = async (phase) => {
              need(!checking, "核对撤回状态不得提交平台操作");
              need((phase === "edit" && !article.pendingPublicationAction) ||
                (phase === "confirm" && article.withdrawalPhase === "edit"),
                "撤回操作阶段不符，请勿重复提交");
              const checkpoint = { ...article, pendingPublicationAction: "withdraw", withdrawalPhase: phase,
                status: "uncertain", error: "操作结果待核对，请勿重复点击" };
              try { await save(dir, checkpoint); }
              catch { throw new Error("无法写入操作记录，未向平台提交"); }
              Object.assign(article, checkpoint);
            };
            let verified = false;
            try {
              const result = await adapter[operation]({ platformId, account, version, dir, article, onAction });
              if (result?.status === "withdrawn" && result.platformId === platformId && result.account === account) {
                verified = true;
                article.status = "withdrawn";
                article.receipt = { ...article.receipt, ...result, checkedAt: now(), version: version.version };
                delete article.pendingPublicationAction;
                delete article.withdrawalPhase;
                delete article.error;
              } else if (!checking && originalStatus === "published" &&
                  result?.status === "not_dispatched" && result.platformId === platformId && result.account === account &&
                  article.withdrawalPhase === "edit") {
                // The adapter proved an explicit pre-action confirmation was still open
                // and closed it without confirming. Never clear a confirmed/ambiguous action.
                article.status = originalStatus;
                delete article.pendingPublicationAction;
                delete article.withdrawalPhase;
                article.error = result.message || "未提交撤回，需要时可重新确认。";
              } else {
                article.error = result?.message || "尚未核实平台状态，请先到作品管理页核对；没有删除作品。";
              }
            } catch (e) {
              article.error = e.message || "尚未核实平台状态，请勿重复操作";
            }
            try { await save(dir, article); }
            catch (error) {
              if (!verified) throw error;
              throw new Error("平台状态已核实，但未能写入工作台。请刷新后只核对状态，不要重新提交。");
            }
          });
          break;
        }
        case "repost": {
          need((article.channel || "toutiao") === "toutiao", "此操作仅适用于头条");
          const platformId = article.receipt?.platformId;
          need(platformId && platformId === payload.platformId && payload.confirm === true,
            "请先核对并明确确认这条头条作品");
          requireLatest(article, payload.version);
          requireState(article, ["withdrawn"]);
          const adapter = await publishers.get();
          need(typeof adapter.repost === "function", "当前浏览器未接通该操作；不会改动真实作品");
          const version = article.versions.at(-1);
          if (article.sourceImages?.length)
            need(adapter.supportsInlineSourceImages &&
              version.bodyImages?.length === article.sourceImages.length &&
              version.bodyImages.every(i => Number.isInteger(i.after)), "正文原图没通过核对");
          const gate = path.join(root,"publisher");
          await fs.mkdir(gate,{recursive:true,mode:0o700});
          await withLock(gate, async () => {
            article.status = "uncertain";
            article.error = "操作已发起，请核对平台状态，勿重复点击";
            await save(dir,article);
            try {
              const result = await adapter.repost({ platformId, version, dir, article });
              if (["reviewing","published"].includes(result?.status) && result.platformId) {
                article.status = result.status;
                article.receipt = { ...article.receipt, ...result, checkedAt: now(), version: version.version };
                delete article.error;
              }
            } finally { await save(dir,article); }
          });
          break;
        }
        case "prepare_publish":
        case "publish":
        case "reconcile":
          await send(dir, article, payload, action === "reconcile", action === "prepare_publish");
          break;
        default:
          throw new Error("未知操作");
      }
      return visible(article);
    });
    if (result?.status === "angles_queued" && ["video_provide","video_retry"].includes(action)) queueVideo(payload.id);
    return result;
  }
  return { dispatch, capture, captureStatus, retryCapture, resumeCaptures, videoCapture: payload => init().then(() => videoCreate(payload,true)) };
}
