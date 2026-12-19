const names={toutiao:"头条",x:"X 英文长文",xiaohongshu:"小红书"};
const mk=(tag,label)=>{
  const element=document.createElement(tag);
  if(label)element.textContent=label;
  return element;
};
const copy=v=>({writing:v.writing,visuals:v.visuals,skillIds:[...v.skillIds],revision:v.revision});
export function platformEditorialDialog(dialog, request){
  const host = dialog.querySelector(".platform-editorial-content");
  const close = dialog.querySelector("[data-close-editorial]");
  const status = dialog.querySelector("[data-editorial-status]");
  const local = new Map(), dirty = new Set();
  let state, selected = "toutiao", saving=false, loading=false;
  const show=(text,error=false)=>{status.textContent=text;status.className=error?"error":"muted";};
  function button(label,fn){
    const b=mk("button",label);
    b.type="button";b.onclick=fn;return b;
  }
  function render(){
    const draft=local.get(selected), channel=selected;
    host.replaceChildren();
    const nav=mk("nav");nav.className="platform-editorial-tabs";nav.setAttribute("aria-label","平台风格切换");
    for(const [id,name] of Object.entries(names)){
      const tab=button(name+(dirty.has(id)?" · 未保存":""),()=>{selected=id;show("");render();});
      if(id===channel)tab.setAttribute("aria-current","page");
      tab.disabled=saving||id===channel;
      nav.append(tab);
    }
    const fields=mk("div");fields.className="platform-editorial-fields";
    function promptField(caption,key,rows,maxLength){
      const label=mk("label",caption);
      const input=mk("textarea");input.rows=rows;input.maxLength=maxLength;input.value=draft[key];input.disabled=saving;
      label.append(input);fields.append(label);
      input.oninput=()=>{draft[key]=input.value;edited();};
    }
    const choices=mk("fieldset");
    choices.className="platform-editorial-skills";
    choices.append(mk("legend","查找 Skill"));
    const search=mk("input");
    search.type="search";search.placeholder="搜名称或用途，例如：写作、英文";
    search.setAttribute("aria-label","搜索 Skill");search.disabled=saving;
    const list=mk("div");list.className="platform-editorial-skill-list";
    const count=mk("p");count.setAttribute("aria-live","polite");
    choices.append(search,count,list);
    const bottom=mk("div");bottom.className="buttons";
    const save=button("保存"+names[channel]+"设置",async()=>{
      if(!dirty.has(channel)||saving)return;
      saving=true;close.disabled=true;show("正在保存…");render();
      try{
        const result=await request("save_platform_editorial",{channel,...draft});
        local.set(channel,copy(result));dirty.delete(channel);
        show(names[channel]+"设置已保存，下次操作生效。");
      }catch(error){show(error.message,true);}
      finally{saving=false;close.disabled=false;render();}
    });
    save.className="primary";
    const restore=button("恢复本平台推荐",()=>{
      Object.assign(draft,copy({...state.defaults[channel],revision:draft.revision}));
      edited();render();
    });
    restore.disabled=saving;
    bottom.append(save,restore);
    function edited(){
      if(!dirty.has(channel)) {
        dirty.add(channel);
        nav.querySelector('[aria-current="page"]').textContent=names[channel]+" · 未保存";
      }
      save.disabled=saving;
      show("修改只保存在本窗口。确认后点保存。");
    }
    function rows(){
      const terms=search.value.toLowerCase().trim().split(/\s+/);
      list.replaceChildren();
      count.textContent="已选 "+draft.skillIds.length+" / 3。";
      const catalog=[...state.skills];
      for(const id of draft.skillIds)if(!catalog.some(s=>s.id===id))
        catalog.push({id,name:id,title:id,source:"不可用",description:"该 Skill 已不存在，取消选择后可保存。"});
      catalog.sort((a,b)=>Number(b.platform===channel)-Number(a.platform===channel)||
        Number(draft.skillIds.includes(b.id))-Number(draft.skillIds.includes(a.id)));
      for(const item of catalog){
        const value=[item.title,item.name,item.description,item.source,names[item.platform]].join(" ").toLowerCase();
        if(!terms.every(term=>value.includes(term)))continue;
        const label=mk("label");
        const cb=mk("input");cb.type="checkbox";
        cb.checked=draft.skillIds.includes(item.id);cb.disabled=saving||(!cb.checked&&draft.skillIds.length>=3);
        cb.onchange=()=>{
          if(cb.checked)draft.skillIds=[...draft.skillIds,item.id];
          else draft.skillIds=draft.skillIds.filter(x=>x!==item.id);
          edited();rows();
        };
        const meta=mk("span",item.title);
        meta.append(mk("small",item.source+(item.platform===channel?" · 推荐":"")),mk("small",item.description));
        label.append(cb,meta);list.append(label);
      }
      if(!list.children.length)list.append(mk("p","没有匹配的写作 Skill。"));
    }
    search.oninput=rows;
    promptField("文案提示词","writing",6,4000);
    promptField("配图提示词","visuals",4,1800);
    save.disabled=saving||!dirty.has(channel);
    host.append(nav,fields,choices,bottom);
    rows();
  }

  async function open(channel){
    if(loading||saving)return;
    selected=Object.hasOwn(names,channel)?channel:selected;
    if(!dialog.open)dialog.showModal();
    loading=true;
    close.disabled=false;
    host.replaceChildren();
    show("正在读取平台设置…");
    try{
      const result=await request("platform_editorial");
      state=result;
      for(const [key,value] of Object.entries(result.channels))
        if(!dirty.has(key))local.set(key,copy(value));
      render(); show(dirty.has(selected)?"这个平台还有未保存的修改。":"");
    }catch(error){show(error.message,true);}
    finally{loading=false;}
  }
  close.onclick=()=>{if(!saving)dialog.close();};
  dialog.addEventListener("cancel",e=>{if(saving)e.preventDefault();});
  return {open};
}
