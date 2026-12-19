// The test seam lets offline fixtures assert that no click precedes verification.
export async function clickConfirmedXPublish(page,inspect,expected) {
  const normal=s=>String(s||"").normalize("NFC").replace(/\s+/g," ").trim();
  const ready=async ()=>{
    const draft=await page.evaluate(inspect,{...expected,includeTransient:true});
    return draft.state==="ready"&&draft.account===expected.account&&draft.draftId===expected.draftId&&
      draft.title===expected.title&&normal(draft.text)===expected.text&&draft.cover===expected.cover&&
      draft.images.length===expected.images.length&&
      draft.images.every((x,i)=>x.loaded&&x.token&&x.offset===expected.images[i].offset)?draft:null;
  };
  const first=await ready();
  if(!first)return {state:"blocked"};
  const buttons=await page.evaluate(()=>{
    const names=["发布","发布文章","Publish","Publish article"];
    const visible=e=>e.getBoundingClientRect().width>0&&!e.disabled&&e.getAttribute("aria-disabled")!=="true";
    const current=[...document.querySelectorAll('main button')].filter(e=>visible(e)&&names.includes(e.innerText.trim()));
    return current.length===1&&!document.querySelector('[role="dialog"]')?current[0].innerText.trim():"";
  });
  if(!buttons)return {state:"blocked"};
  await page.click("loc=role:button[name="+JSON.stringify(buttons)+"]");
  // The first click could already submit. Confirm only an explicit publish
  // dialog; never retry or click a generic confirmation if the UI changed.
  for(let i=0;i<8;i++){
    const confirm=await page.evaluate(({title,account})=>{
      const dialogs=[...document.querySelectorAll('[role="dialog"]')].filter(d=>d.getBoundingClientRect().width>0);
      if(!dialogs.length)return null;
      if(dialogs.length!==1)return false;
      const d=dialogs[0];
      const exactAccount=d.querySelectorAll('a[href="/'+account.slice(1)+'"]');
      if(exactAccount.length!==1&&!d.innerText.split("\n").some(s=>s.trim()===account))return false;
      const words=d.innerText.split("\n").map(s=>s.trim()).filter(Boolean);
      if(!words.includes(title))return false;
      // Confirm only standard public publishing with no extra post copy.
      const audience=words.findIndex(s=>/^(选择你的受众|Choose your audience)$/i.test(s));
      if(audience<0||!/^(每个人|Everyone)$/i.test(words[audience+1]||""))return false;
      const optional=[...d.querySelectorAll('textarea,[contenteditable="true"]')];
      if(optional.some(e=>(e.value||e.innerText||"").trim()))return false;
      const heading=[...d.querySelectorAll('h1,h2,h3,[role="heading"]')].map(e=>e.innerText.trim());
      if(!heading.some(s=>/^(发布文章[?？]?|Publish( this| your)? article[?]?)$/i.test(s)))return false;
      const b=[...d.querySelectorAll('button')].filter(e=>e.getBoundingClientRect().width>0&&!e.disabled&&
        e.getAttribute("aria-disabled")!=="true"&&/^(发布|发布文章|Publish|Publish article)$/i.test((e.getAttribute("aria-label")||e.innerText).trim()));
      if(b.length!==1)return false;
      b[0].setAttribute("data-zzc-x-publish-confirm","true");
      return true;
    },{title:expected.title,account:expected.account});
    if(confirm===false)break;
    if(confirm){
      const second=await ready();
      if(second&&second.images.every((x,i)=>x.token===first.images[i].token))await page.click('css:[role="dialog"] button[data-zzc-x-publish-confirm="true"]');
      break;
    }
    await new Promise(r=>setTimeout(r,300));
  }
  return {state:"uncertain"};
}
