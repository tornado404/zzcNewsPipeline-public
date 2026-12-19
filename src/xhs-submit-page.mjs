// This function executes only in the creator renderer. The host never
// adopts or clicks in an unpinned document or opens a replacement editor.
export function xhsSubmitPage({action,key,count,title,body,account,attemptAt}) {
  const origin="https://creator.xiaohongshu.com", route="/publish/publish";
  if(location.origin!==origin)return "blocked";
  const visible=e=>!!e?.getClientRects().length&&getComputedStyle(e).visibility==="visible";
  const norm=s=>s.replace(/\s+/g,"");
  const notice=(text)=>[...document.querySelectorAll('[role="alert"],[role="status"],h1,h2,h3,.toast-message,.d-toast-message')]
    .some(e=>visible(e)&&norm(e.textContent)===text);
  if(action==="manager_receipt"){
    if(location.pathname!=="/new/note-manager"||!account||
        document.querySelector(".user-info .name-box")?.textContent?.trim()!==account||
        !document.querySelector('input[placeholder="搜索已发布的笔记"]'))return "unknown";
    const records=[...document.querySelectorAll(".note-card__title")]
      .filter(x=>visible(x)&&x.textContent.trim()===title);
    if(records.length!==1)return "unknown";
    const card=records[0].closest(".note-card");
    if(!card)return "unknown";
    const formatter=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",
      day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
    const minutes=[-1,0,1,2].map(offset=>formatter.format(new Date(attemptAt+offset*60000)).replace(",",""));
    const lines=card.innerText.split("\n").map(x=>x.trim());
    if(!lines.some(x=>minutes.includes(x)))return "unknown";
    if(lines.some(x=>x==="审核中"||x==="审核中 ·"))return "reviewing";
    return "submitted";
  }
  if(action==="receipt"){
    // Do not interpret a disabled button or arbitrary navigation as success.
    if(notice("笔记已提交审核")||notice("笔记发布后将进入审核"))return "reviewing";
    if(notice("笔记已提交")||notice("发布成功")||notice("笔记发布成功"))return "submitted";
    return "unknown";
  }
  if(location.pathname!==route||!/^[a-f0-9]{32}$/.test(key))return "blocked";
  const lease=window.__zzcXhsDraft;
  if(lease?.key!==key||lease.document!==document||lease.url!==location.href||
    !lease.heading?.isConnected||!lease.content?.isConnected||!Array.isArray(lease.thumbnails)||
    lease.heading.value!==title||norm(lease.content.innerText)!==norm(body))return "blocked";
  const page=document.querySelectorAll(".publish-page");
  const owners=document.querySelectorAll(".user-info");
  const previews=document.querySelectorAll(".img-preview-area");
  if(page.length!==1||owners.length!==1||previews.length!==1||
    !page[0].contains(lease.heading)||!page[0].contains(lease.content))return "blocked";
  const owner=owners[0];
  const name=owner.querySelector(".name-box")?.textContent?.trim();
  const avatar=owner.querySelector("img.user_avatar")?.currentSrc;
  const images=[...previews[0].querySelectorAll(".pr")];
  if(!name||!avatar||images.length!==count||lease.thumbnails.length!==count||
     !images.every((e,i)=>e===lease.thumbnails[i]))return "blocked";
  const assetUrls=images.map(e=>{
    const img=e.querySelector("img");
    return img?.complete&&img.naturalWidth>0?img.currentSrc:"";
  });
  if(assetUrls.some(s=>!s)||new Set(assetUrls).size!==count)return "blocked";
  const buttons=page[0].querySelectorAll("xhs-publish-btn");
  const button=buttons[0];
  const ready=buttons.length===1&&visible(button)&&button.getAttribute("is-publish")==="true"&&
    button.getAttribute("submit-text")==="发布"&&button.getAttribute("submit-disabled")==="false"&&
    button.getAttribute("submit-loading")==="false"&&
    ![...document.querySelectorAll('[role="dialog"][aria-modal="true"],dialog[open]')].some(visible)&&
    !notice("笔记已提交审核")&&!notice("笔记已提交")&&!notice("发布成功")&&!notice("笔记发布成功");
  if(action==="pin"){
    // Disabled during upload may become enabled once the platform finishes.
    if(!ready)return "waiting";
    lease.publishPin={button,owner,name,avatar,assetUrls};
    return "ready";
  }
  const anchor=lease.publishPin;
  return ready&&anchor?.button===button&&anchor.owner===owner&&anchor.name===name&&anchor.avatar===avatar&&
    assetUrls.every((url,i)=>url===anchor.assetUrls[i]) ? "ready" : "blocked";
}
