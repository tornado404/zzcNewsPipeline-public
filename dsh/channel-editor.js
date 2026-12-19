const localKey = id => "zzc-channel-edit:" + id;
const edits = new Map();
const getLocal = id => {
  try {return JSON.parse(localStorage.getItem(localKey(id)) || "null");} catch {return null;}
};
const putLocal = (id,value) => {
  try {
    if (value) localStorage.setItem(localKey(id),JSON.stringify(value));
    else localStorage.removeItem(localKey(id));
    return true;
  } catch {return false;}
};
const el = (tag,words) => {
  const e=document.createElement(tag);
  if (words) e.textContent=words;
  return e;
};

export function flushChannelEdit(id) {
  return edits.get(id)?.flush() ?? Promise.resolve();
}

export function channelEditor({article, request, image, run}) {
  const v=article.versions.at(-1), id=article.id;
  const defaults={title:v.title,paragraphs:v.paragraphs,placements:(v.illustrations||[]).map(({id,after})=>({id,after}))};
  let state=edits.get(id);
  if (!state || (!state.queued && !state.pending &&
      (state.version!==v.version || state.revision!==(article.workingDraft?.revision??null)))) {
    const saved=article.workingDraft;
    const local=getLocal(id);
    const revision=saved?.revision ?? null;
    state={
      version:v.version, revision, values:local?.values ?? saved ?? defaults,
      conflict:!!local&&(local.version!==v.version||local.revision!==revision),
      queued:!!local, open:!!local||!!saved,
    };
    edits.set(id,state);
  }
  const section=el("details");
  section.className="channel-editor";
  section.open=state.open;
  section.ontoggle=()=>state.open=section.open;
  section.append(el("summary","编辑本渠道文案与配图"));
  const title=el("input");
  title.setAttribute("aria-label","渠道标题");
  title.maxLength=300;
  title.value=state.values.title;
  const body=el("textarea");
  body.setAttribute("aria-label","渠道正文");
  body.rows=12;
  body.value=state.values.paragraphs.join("\n\n");
  const placements=el("div");
  placements.className="channel-placement";
  const preview=el("div");
  preview.className="channel-live-preview "+(article.channel==="xiaohongshu"?"channel-carousel":"");
  const heading=el("h3"), bodyPreview=el("div"), visual=el("div");
  const msg=el("p",state.revision?"已自动保存，未定稿":"改动会自动保存，不会发布");
  msg.setAttribute("role","status");
  const submit=el("button","定为发布版本");
  submit.type="button";
  const retry=el("button","重试保存");
  retry.type="button";
  retry.hidden=true;
  const imgs=new Map();
  const titleLabel=el("label","渠道标题"),bodyLabel=el("label","渠道正文（空行分段）");
  titleLabel.append(title);bodyLabel.append(body);
  section.append(titleLabel,bodyLabel,placements,msg,retry,submit,preview);
  preview.append(el("small",article.channel==="xiaohongshu"?"小红书 · 轮播预览":"长文 · 段落预览"),heading,visual,bodyPreview);
  for(const asset of [null,...(v.illustrations||[])]){
    const key=asset?.id??"cover";
    const img=el("img");
    img.alt=asset?"配图 "+(imgs.size):"首图";
    imgs.set(key,img);
    void image(v.version,asset?.id).then(url=>{img.src=url;}).catch(()=>{img.alt+="（加载失败）";});
  }
  const refreshDestinations=position=>{
    const max=Math.max(1,state.values.paragraphs.length);
    position.select.replaceChildren(...Array.from({length:max},(_,i)=>
      new Option("第 "+(i+1)+" 段之后",String(i+1),false,position.after===i+1)));
  };
  const slots=state.values.placements.map((pick,i)=>{
    const label=el("label","配图 "+(i+1));
    const select=el("select");
    select.setAttribute("aria-label","配图 "+(i+1)+" 的位置");
    label.append(select);
    placements.append(label);
    const slot={...pick,select};
    refreshDestinations(slot);
    select.onchange=()=>{slot.after=Number(select.value);changed();};
    return slot;
  });
  function renderPreview(clean) {
    const values=clean || state.values;
    heading.textContent=values.title || "未填写标题";
    const pictures=[...state.values.placements].sort((a,b)=>a.after-b.after);
    visual.replaceChildren(imgs.get("cover"));
    bodyPreview.replaceChildren();
    if (article.channel==="xiaohongshu") visual.append(...pictures.map(p=>imgs.get(p.id)));
    values.paragraphs.forEach((p,i)=>{
      bodyPreview.append(el("p",p));
      if(article.channel!=="xiaohongshu")
        for(const slot of pictures.filter(p=>p.after===i+1))bodyPreview.append(imgs.get(slot.id));
    });
  }
  function validateSubmit() {
    submit.disabled=!!state.conflict || (!state.revision&&!state.queued&&!state.pending);
  }
  function status(message, isError=false) {
    msg.textContent=message;
    msg.className=isError?"error":"muted";
    retry.hidden=!isError||state.conflict;
    validateSubmit();
  }
  const snapshot = () => ({version:state.version,revision:state.revision,values:state.values});
  async function flush(){
    clearTimeout(state.timer);
    if(state.conflict)throw Error("其他页面已保存：保留了你的输入，请复制后刷新核对。");
    if(state.pending) {
      await state.pending;
      if(state.queued) return flush();
      return;
    }
    if(!state.queued)return;
    const copy=snapshot();
    status("保存中…");
    state.queued=false;
    state.pending=(async()=>{
      try {
        const saved=await request("save_channel_draft",{id,version:copy.version,revision:copy.revision,...copy.values});
        state.revision=saved.revision;
        if(state.queued) putLocal(id,snapshot());
        else {
          putLocal(id,null);
          status("已自动保存，未定稿");
          renderPreview(saved.preview);
        }
      } catch(error) {
        state.queued=true;
        putLocal(id,snapshot());
        status("保存未完成："+error.message,true);
        throw error;
      } finally {
        state.pending=null;
      }
    })();
    await state.pending;
    if(state.queued)return flush();
  }
  state.flush=flush;
  function changed(){
    const paragraphs=body.value.replace(/\r/g,"").split(/\n{2,}/);
    const limit=Math.max(1,paragraphs.length);
    for(const slot of slots) {slot.after=Math.min(slot.after,limit);refreshDestinations(slot);}
    state.values={title:title.value,paragraphs,placements:slots.map(({id,after})=>({id,after}))};
    state.queued=true;
    const local=putLocal(id,snapshot());
    status(state.conflict ? "保留了本机输入，当前版本已变更。请复制后刷新核对。":
      local?"已保留输入，等待保存…":"等待保存，请不要关闭页面…", !!state.conflict);
    renderPreview();
    onDirty?.();
    if(!state.conflict){
      clearTimeout(state.timer);
      state.timer=setTimeout(()=>flush().catch(()=>{}),450);
    }
  }
  title.oninput=body.oninput=changed;
  retry.onclick=()=>void flush().catch(()=>{});
  submit.onclick=()=>void run(async()=>{
    await flush();
    if(!state.revision)return;
    await request("finalize_channel_draft",{id,version:state.version,revision:state.revision});
    putLocal(id,null);
    edits.delete(id);
  },submit);
  let onDirty;
  section.onChangeDraft=fn=>{onDirty=fn; if(state.revision||state.queued) onDirty();};
  const clean=article.channel==="xiaohongshu"&&article.xhsNote ?
    {title:article.xhsNote.title,paragraphs:article.xhsNote.body.split(/\n{2,}/)} : undefined;
  renderPreview(state.queued ? null : article.workingDraft?.preview || clean);
  if(state.conflict)status("有未保存的输入，与现有版本冲突。请复制后刷新核对。",true);
  else if(state.queued)void flush().catch(()=>{});
  validateSubmit();
  return section;
}
