const platforms = [
  ["toutiao", "头条", "https://mp.toutiao.com/profile_v4/graphic/publish"],
  ["x", "X 长文", "https://x.com/compose/articles"],
  ["xiaohongshu", "小红书", "https://creator.xiaohongshu.com/publish/publish"],
];
const finalStates = {submitted:"平台已接收，公开状态未核实",published: "已发布", reviewing: "已提交，平台审核中", submitted_manually: "已记录人工发布"};
const draftStates = ["preview", "needs_login", "needs_attention"];
const states = new Map();
const latest = article => article?.versions?.at(-1);

export function publicationPlan(current, articles, capabilities) {
  const byId = new Map(articles.map(article => [article.id, article]));
  const linked = new Map(), pending = [current], seen = new Set();
  while (pending.length) {
    const item = pending.shift();
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    const channel = item.channel || "toutiao";
    if (!linked.has(channel)) linked.set(channel, []);
    linked.get(channel).push(item);
    pending.push(...[item.counterpartId, item.xhsCounterpartId, item.xhsOriginId,...Object.values(item.channelSiblings||{})].map(id => byId.get(id)));
  }
  return platforms.map(([channel, name, url]) => {
    const candidates = linked.get(channel) || [];
    const article = candidates.find(a => a.id === current.id) || (candidates.length === 1 ? candidates[0] : undefined);
    const v = latest(article);
    const entry = {channel, name, url, article, v};
    if (!article && candidates.length > 1)
      return {...entry, mode: "blocked", note: "找到多份渠道稿；请打开要发布的那份稿件再操作。"};
    if (!v) return {...entry, mode: "blocked", note: "尚无可审阅的渠道稿；先生成并审稿。"};
    if (finalStates[article.status]) return {...entry, mode: "blocked", note: finalStates[article.status]};
    if (article.workingDraft) return {...entry, mode:"blocked", note:"还有编辑未定稿，请先确认该渠道的发布版本。"};
    if (!draftStates.includes(article.status) || article.pendingPublicationAction)
      return {...entry, mode:"blocked", note:"有进行中或待核对的操作；请先核对该渠道。"};
    const prepared=article.receipt;
    const xReady=prepared?.prepared===true&&prepared.version===v.version&&prepared.account&&prepared.draftId;
    const automatic=capabilities[channel]?.capabilities?.automatic;
    if (channel==="xiaohongshu"&&article.xhsFill) {
      if(automatic?.publish===true&&article.xhsFill.canSubmit===true&&article.xhsFill.version===v.version&&
          prepared?.prepared===true&&prepared.version===v.version)
        return {...entry,mode:"automatic",note:"核对小红书编辑页后，可提交该版本。",payload:{
          id:article.id,version:v.version,attemptId:article.xhsFill.id,confirm:true,xhsConfirmed:true,
        }};
      return {...entry,mode:"blocked",note:"已有填写记录；请先核对原标签页，避免重复上传。"};
    }
    const canPublish = channel !== "xiaohongshu" && capabilities[channel]?.capabilities?.automatic?.publish === true;
    if (channel === "x" && canPublish && !xReady)
      return {...entry, mode: "manual", note: "未核对 X 草稿和账号，可手动发布，或打开渠道稿填写并核对。"};
    if (channel === "xiaohongshu" && capabilities[channel]?.capabilities?.automatic?.prepare === true)
      return {...entry, mode:"prepare", note:"先上传并填写，不发布；核对后可再次确认提交。", payload:{
        id:article.id, version:v.version, confirm:true,
      }};
    if (!canPublish) return {...entry, mode: "manual", note: "需在平台人工发布；工作台不会代提交。"};
    return {...entry, mode: "automatic", note: "可提交当前已审阅版本。", payload: {
      id: article.id, version: v.version,
      ...(channel === "x" ? {account: prepared.account, draftId: prepared.draftId, confirm: true} : {}),
    }};
  });
}

export async function publishPlatforms(plan, request, report) {
  for (const item of plan) {
    if (item.mode !== "automatic" && item.mode !== "prepare") {
      report(item, "manual", "待人工发布，未提交");
      continue;
    }
    const preparing = item.mode === "prepare";
    report(item, "running", preparing ? "上传图片并填写文案中…" : "核对版本并提交中…");
    try {
      const article = await request("get", {id:item.payload.id});
      if ((article.channel || "toutiao") !== item.channel ||
          latest(article)?.version !== item.payload.version ||
          !draftStates.includes(article.status) || article.pendingPublicationAction || article.workingDraft ||
          (item.channel==="xiaohongshu" && (preparing ? !!article.xhsFill :
            article.xhsFill?.id!==item.payload.attemptId || !article.xhsFill?.canSubmit ||
            article.receipt?.prepared!==true || article.receipt?.version!==item.payload.version)) ||
          (item.channel === "x" && (!article.receipt?.prepared || article.receipt.version !== item.payload.version ||
            article.receipt.account !== item.payload.account || article.receipt.draftId !== item.payload.draftId))) {
        report(item, "blocked", "版本、账号或发布状态已变化，未提交");
        continue;
      }
      let result;
      try { result = await request(preparing ? "prepare_publish" : "publish", item.payload); }
      catch {
        report(item, "unknown", preparing ? "未收到填写结果，先核对小红书编辑页，不要重复上传" : "未收到提交结果，先去作品列表核对，不要重试");
        continue;
      }
      if (preparing) {
        if (result?.status === "preview" && result.receipt?.prepared === true &&
            result.receipt.channel === item.channel && result.receipt.version === item.payload.version && result.xhsFill)
          report(item, result.xhsFill.canSubmit ? "prepared" : "done", result.xhsFill.canSubmit ? "已填写；核对原编辑页后可从工作台发布" : "已填写，待人工发布");
        else if (result?.xhsFill)
          report(item, "unknown", result.error || "请先核对小红书编辑页，未发布");
        else report(item, "blocked", result?.error || result?.receipt?.message || "未能确认填写，未发布");
        continue;
      }
      if (result?.status === "uncertain" || result?.status === "submitting")
        report(item, "unknown", result.error || "平台尚未确认，请核对作品列表");
      else if (["published","reviewing","submitted"].includes(result?.status) &&
               result.receipt?.channel === item.channel && result.receipt.version === item.payload.version)
        report(item, "done", finalStates[result.status]);
      else if (["published","reviewing","submitted"].includes(result?.status))
        report(item, "unknown", "未核对到本版本的回执，请在平台确认");
      else report(item, "blocked", result?.error || result?.receipt?.message || "尚未确认提交");
    } catch {
      report(item, "blocked", "未能核对当前稿件，未提交");
    }
  }
}

export function createPublishPicker({article, articles, capabilities, request, run, navigate, notice}) {
  const plan = publicationPlan(article, articles, capabilities);
  const state = states.get(article.id) || {picks:new Set(), results:new Map(), total:0, done:0};
  states.set(article.id, state);
  const make = (tag, words) => {
    const e = document.createElement(tag);
    if (words) e.textContent = words;
    return e;
  };
  const panel = make("fieldset");
  panel.className = "platform-publish";
  const legend = make("legend", "选择发布平台");
  const hint = make("p", "各平台使用各自的稿件版本。小红书先填写，再确认发布；未连接的平台需手动操作。");
  const list = make("div");
  const summary = make("p");
  summary.setAttribute("role","status");
  summary.setAttribute("aria-live","polite");
  const bar = make("progress");
  bar.setAttribute("aria-label","已处理平台进度，不等于已发布");
  const start = make("button","一键发布");
  start.type = "button";
  start.className = "primary";
  panel.append(legend,hint,list,start,bar,summary);
  const rows = new Map();
  function sync() {
    start.disabled = state.running || !plan.some(i => eligible(i) && state.picks.has(i.channel));
    const selected=plan.filter(i=>eligible(i)&&state.picks.has(i.channel));
    const onlyPrepare=selected.length>0&&selected.every(i=>i.mode==="prepare");
    start.textContent = state.running ? "发布处理中…" : onlyPrepare ? "上传并填写草稿" : "一键发布";
    for (const [channel,{input, label, view, progress}] of rows) {
      const result = state.results.get(channel);
      const item = plan.find(p=>p.channel===channel);
      input.disabled = !!state.running || !eligible(item);
      input.checked = state.picks.has(channel);
      label.textContent = result?.note || item.note;
      label.className = ["blocked","unknown"].includes(result?.kind) ? "error" : "";
      progress.hidden = !result;
      if (result?.kind === "running") progress.removeAttribute("value");
      else progress.value = result && result.kind !== "queued" ? 1 : 0;
      if (view) view.disabled = !!state.running;
    }
    bar.hidden = !state.total;
    bar.max = state.total || 1;
    bar.value = state.done;
    summary.textContent = state.total ? "已处理 " + state.done + " / " + state.total + " 个平台" + (state.running ? "，请勿重复点击。" : "。逐项结果见上方。") : "";
  }
  function eligible(item) {
    return item.mode !== "blocked" && !["unknown","done"].includes(state.results.get(item.channel)?.kind);
  }
  for (const item of plan) {
    const row = make("div");
    row.className = "platform-publish-row";
    const caption = make("label");
    const input = make("input");
    input.type = "checkbox";
    caption.append(input, document.createTextNode(item.name+(item.v ? " · v"+item.v.version : "")));
    input.onchange = () => {
      if (input.checked) state.picks.add(item.channel);
      else state.picks.delete(item.channel);
      sync();
    };
    const label = make("span");
    const progress = make("progress");
    progress.max = 1;
    progress.setAttribute("aria-label",item.name + " 处理进度");
    row.append(caption,label,progress);
    let view;
    if (item.article && item.article.id !== article.id) {
      view = make("button","查看渠道稿");
      view.type = "button";
      view.onclick = () => navigate(item.article.id);
      row.append(view);
    }
    if (item.mode === "manual") {
      const link = make("a","打开平台");
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      row.append(link);
    }
    list.append(row);
    rows.set(item.channel,{input,label,view,progress});
  }
  start.onclick = () => {
    const selected = plan.filter(i => eligible(i) && state.picks.has(i.channel));
    if (!selected.length || state.running) return;
    const writing = selected.filter(i=>["automatic","prepare"].includes(i.mode));
    if (writing.length && !window.confirm("确认处理以下已审阅的渠道稿？\n\n"+
        writing.map(i=>i.name+(i.mode==="prepare" ? " · 仅上传和填写，不发布" : " · 提交发布")+" · v"+i.v.version+"《"+i.v.title+"》"+
          (i.payload.account ? " · "+i.payload.account : "")).join("\n")+
        (writing.some(i=>i.channel==="xiaohongshu"&&i.mode==="automatic")?
          "\n\n点确定即确认：已在小红书编辑页核对账号、图文、可见范围和内容声明，同意按当前设置提交发布。" : "")+
        "\n\n人工渠道不会提交。")) return;
    void run(async () => {
      state.running=true;
      state.total=selected.length;
      state.done=0;
      for (const i of selected) state.results.set(i.channel,{kind:"queued",note:"等待处理"});
      notice("正在处理发布队列，请勿重复点击。","pending");
      sync();
      try {
        await publishPlatforms(selected,request,(item,kind,note)=>{
          if (kind !== "running") state.done++;
          state.results.set(item.channel,{kind,note});
          if (kind !== "running") state.picks.delete(item.channel);
          sync();
        });
        notice("发布队列已处理。请查看各平台结果；人工渠道尚未提交。","info");
      } finally {
        state.running=false;
        sync();
      }
    },start);
  };
  sync();
  return panel;
}
