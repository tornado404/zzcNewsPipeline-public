// Executed by ego-browser; stringified by the transport. Does not publish.
export async function prepareEgoXDraft({page,inspect,preview,expected,files,paragraphs,initialAccount}) {
  const wait=async (fn,attempts=24)=>{
    for(let i=0;i<attempts;i++){
      const result=await fn();
      if(result)return result;
      await new Promise(resolve=>setTimeout(resolve,350));
    }
  };
  const count=(selector)=>page.evaluate(s=>document.querySelectorAll(s).length,selector);
  const action=async (labels, role)=>{
    for(const name of labels){
      const found=await page.evaluate(({labels,role})=>{
        const all=[...document.querySelectorAll(role==="button"?"button":'[role="menuitem"]')];
        const pick=all.filter(e=>e.getBoundingClientRect().width>0&&[e.getAttribute("aria-label"),e.innerText?.trim()].some(s=>labels.includes(s))&&
          !e.disabled&&e.getAttribute("aria-disabled")!=="true");
        if(pick.length!==1)return null;
        return [pick[0].getAttribute("aria-label"),pick[0].innerText?.trim()].find(s=>labels.includes(s));
      },{labels,role});
      if(found!==name) continue;
      await page.click("loc=role:"+role+"[name="+JSON.stringify(name)+"]");
      return true;
    }
    return false;
  };
  const norm=s=>String(s||"").normalize("NFC").replace(/[\s\u200b\ufeff]/g,"");
  if(await page.evaluate(inspect,{action:"account"}).then(s=>s.account)!==initialAccount)
    return {state:"blocked",stage:"账号"};
  if(!await action(["create","Write","撰写"],"button"))return {state:"blocked",stage:"空白稿入口"};
  const draft=await wait(async ()=>{
    const s=await page.evaluate(inspect,{});
    return s.state==="ready"&&s.account===initialAccount&&s.draftId&&s;
  });
  if(!draft||draft.title||norm(draft.text)||draft.images.length||draft.coverCount)
    return {state:"blocked",stage:"确认空白草稿"};
  const pin={account:draft.account,draftId:draft.draftId};
  const titleField='main textarea[name="文章标题"],main textarea[name="Article title"],main textarea[maxlength="100"]';
  const editorField='main [data-testid="composer"][contenteditable="true"],main .DraftEditor-editorContainer [contenteditable="true"]';
  await page.fill("css:"+titleField,expected.title);
  await page.focus("css:"+editorField);
  await page.keyboard.paste(paragraphs.join("\n\n")+(expected.images.some(x=>x.offset===expected.text.length)?"\n\n":""));
  const current=()=>page.evaluate(inspect,pin);
  const prose=s=>String(s||"").normalize("NFC").replace(/\s+/g," ").trim();
  const content=s=>s?.state==="ready"&&s.title===expected.title&&prose(s.text)===expected.prose;
  if(!await wait(async()=>content(await current())))return {state:"blocked",stage:"标题和正文"};
  for(let i=expected.images.length-1;i>=0;i--){
    const stage="第 "+(i+1)+" 张正文图";
    const offset=expected.images[i].offset;
    const before=await page.evaluate(inspect,{...pin,action:"anchor",offset});
    if(!content(before)||!before.anchor)return {state:"blocked",stage};
    const selector='[contenteditable="true"] [data-block="true"][data-offset-key="'+before.anchor+'"]';
    const unobstructed=await wait(()=>page.evaluate(s=>{
      const node=document.querySelector(s);
      if(!node)return false;
      node.scrollIntoView({block:"center",inline:"nearest"});
      const r=node.getBoundingClientRect();
      const hit=document.elementFromPoint(r.left+Math.min(r.width/2,16),r.top+r.height/2);
      return !!hit&&node.contains(hit);
    },selector),10);
    if(!unobstructed)return {state:"blocked",stage};
    await page.click("css:"+selector);
    const selected=await page.evaluate(inspect,{...pin,action:"selection"});
    if(!content(selected)||selected.selection!==before.anchor||
       !await action(["添加媒体内容","Add media"],"button")||!await action(["媒体","Media"],"menuitem"))
      return {state:"blocked",stage};
    const dialog='[role="dialog"] input[type="file"][multiple][accept*="image"]';
    if(!await wait(async()=>await count(dialog)===1,10))return {state:"blocked",stage};
    await page.setInputFiles("css:"+dialog,[files[i+1]]);
    const uploaded=await wait(async()=>{
      const s=await current();
      if(!content(s)||s.images.length!==before.images.length+1)return;
      const [latest,...older]=s.images;
      return latest.loaded&&latest.offset===offset&&older.every((x,j)=>x.offset===before.images[j]?.offset);
    },60);
    if(!uploaded)return {state:"blocked",stage};
  }
  const cover='main input[type="file"][data-testid="fileInput"]:not([multiple])[accept*="image"]';
  if(await count(cover)!==1||!content(await current()))return {state:"blocked",stage:"封面上传"};
  await page.setInputFiles("css:"+cover,[files[0]]);
  const applied=await wait(async()=>{
    const s=await current();
    if(content(s)&&s.cover)return s;
    if(await count('[data-testid="applyButton"]')===1)
      await page.click('css:[data-testid="applyButton"]');
  },60);
  if(!applied)return {state:"blocked",stage:"封面上传或裁剪"};
  const pins=applied.images;
  if(pins.length!==expected.images.length||!pins.every((x,i)=>x.offset===expected.images[i].offset))
    return {state:"blocked",stage:"图片位置核对"};
  await page.reload();
  const persisted=await wait(async()=>{
    const s=await current();
    return s?.state==="ready"&&s.title===expected.title&&prose(s.text)===expected.prose&&s.cover===applied.cover&&
      s.images.length===pins.length&&s.images.every((x,i)=>x.offset===pins[i].offset);
  },30);
  if(!persisted)return {state:"blocked",stage:"草稿保存后复查"};
  const draftURL="https://x.com/compose/articles/edit/"+draft.draftId;
  await page.goto(draftURL+"/preview");
  const publishedMedia=await wait(async()=>{
    const s=await page.evaluate(preview,pin);
    if(s.state!=="ready"||s.title!==expected.title||prose(s.text)!==expected.prose||s.cover!==applied.cover||
       s.images.length!==pins.length||!s.images.every((x,i)=>x.key&&x.offset===pins[i].offset)||
       new Set(s.images.map(x=>x.key)).size!==pins.length)return;
    return s;
  },30);
  if(!publishedMedia)return {state:"blocked",stage:"私密预览的配图核对"};
  await page.goto(draftURL);
  return {state:"ready",account:draft.account,draftId:draft.draftId,cover:publishedMedia.cover,inlineKeys:publishedMedia.images.map(x=>x.key)};
}
