// Runs with browser DOM only. Never select media outside the article editor.
export async function inspectXEditor(args = {}) {
  const norm = s=>String(s||"").normalize("NFC").replace(/[\s\u200b\ufeff]/g,"");
  const unique = (selector, root=document) => {
    const all = root.querySelectorAll(selector);
    return all.length === 1 ? all[0] : null;
  };
  if (location.origin !== "https://x.com") return {state:"blocked"};
  const profile = unique('a[data-testid="AppTabBar_Profile_Link"]');
  const href = profile?.getAttribute("href");
  const account = /^\/[a-zA-Z0-9_]{1,15}$/.test(href||"") ? "@"+href.slice(1) : "";
  if (!account) return {state:document.querySelector('a[href*="/login"],input[autocomplete="username"]')?"signed_out":"waiting"};
  if (args.action === "account") return {state:"ready",account};
  const draftId = location.pathname.match(/^\/compose\/articles\/edit\/(\d{1,30})\/?$/)?.[1];
  const title = unique('main textarea[name="文章标题"],main textarea[name="Article title"],main textarea[maxlength="100"]');
  const body = unique('main [data-testid="composer"][contenteditable="true"],main .DraftEditor-editorContainer [contenteditable="true"]');
  if (!draftId || !title || !body) return {state:"waiting",account};
  const match = args.draftId===draftId && args.account===account;
  if (args.draftId && !match) return {state:"blocked"};
  let covers = [];
  const remote = img => {
    const src = img.currentSrc||img.src;
    return img.complete && img.naturalWidth &&
      /^https:\/\/pbs\.twimg\.com\/media\/[A-Za-z0-9_-]+(?:\.(?:png|jpe?g|webp))?(?:\?[^#]*)?$/i.test(src)
      ? src.split("?")[0].replace(/\.(?:png|jpe?g|webp)$/i,"") : "";
  };
  for(let node=title.parentElement;node&&node.tagName!=="MAIN";node=node.parentElement){
    covers=[...node.querySelectorAll("img")].filter(img=>!img.closest('a,[contenteditable="true"]')&&
      img.getBoundingClientRect().width>=250&&/^(https:\/\/pbs\.twimg\.com\/media\/|blob:https:\/\/x\.com\/)/.test(img.currentSrc||img.src));
    if(covers.length||node.contains(body))break;
  }
  const state={state:"ready",account,draftId,title:title.value,cover:covers.length===1?remote(covers[0]):"",coverCount:covers.length};
  const blocks=[...body.querySelectorAll('[data-block="true"]')];
  if(body.querySelector("video,iframe,figure:not(:has(img))"))return {state:"blocked"};
  const text=[];
  const media=[];
  let offset=0;
  for(const node of blocks){
    const images=[...node.querySelectorAll("img")];
    if(images.length){
      for(const img of images)media.push({img,offset});
      continue;
    }
    const block=node.innerText||"";
    text.push(block);
    offset+=norm(block).length;
  }
  if(media.length!==body.querySelectorAll("img").length)return {state:"blocked"};
  state.text=text.join("\n");
  state.images=media.map(({img,offset})=>({key:remote(img),offset,loaded:!!(img.complete&&img.naturalWidth),
    ...(args.includeTransient?{token:img.currentSrc||img.src}:{}),
  }));
  if (args.action === "anchor") {
    let seen=0;
    for(let n=0;n<blocks.length-1;n++){
      const b=blocks[n], candidate=blocks[n+1];
      if(b.querySelector("img,video"))continue;
      seen+=norm(b.innerText).length;
      if(!norm(b.innerText)||seen!==args.offset)continue;
      const key=candidate.getAttribute("data-offset-key");
      // Only set a native editor selection into the expected empty block.
      if(norm(candidate.innerText)||candidate.querySelector("img,video")||
        !/^[a-zA-Z0-9_-]+$/.test(key||""))return {state:"blocked"};
      return {...state,anchor:key};
    }
    return {state:"blocked"};
  }
  if (args.action === "selection") {
    const node=getSelection()?.anchorNode;
    return {...state,selection:(node?.nodeType===1?node:node?.parentElement)?.closest('[data-block="true"]')?.getAttribute("data-offset-key")||""};
  }
  return state;
}

// Verify persisted, platform-hosted images in the private X preview rather
// than using unstable editor blob URLs as the canonical identity.
export function inspectXPreview(args) {
  const norm=s=>String(s||"").normalize("NFC").replace(/[\s\u200b\ufeff]/g,"");
  if(location.origin!=="https://x.com")return {state:"blocked"};
  const isPublic=typeof args.platformId==="string";
  const id=isPublic?args.draftId:location.pathname.match(/^\/compose\/articles\/edit\/(\d{1,30})\/preview\/?$/)?.[1];
  if(!id||id!==args.draftId||
     (isPublic&&location.pathname!=="/"+args.account.slice(1)+"/article/"+args.platformId))return {state:"blocked"};
  const profile=document.querySelectorAll('a[data-testid="AppTabBar_Profile_Link"]');
  if(!isPublic&&profile.length!==1)return {state:"waiting"};
  if(profile.length>1||(profile.length===1&&profile[0].getAttribute("href")!=="/"+args.account.slice(1)))return {state:"blocked"};
  const articles=document.querySelectorAll('article[data-testid="twitterArticleReadView"]');
  if(articles.length!==1)return {state:"waiting"};
  const draftNotice=/^(只有你能查看这篇未发布的文章。|Only you can (?:see|view) this unpublished article\.?)$/i;
  const notice=[...document.querySelectorAll('main span,main div[dir], [role="status"]')].some(el=>
    el.getBoundingClientRect().width>0&&draftNotice.test(el.innerText?.trim()||""));
  if(isPublic ? notice : !notice)return {state:"waiting"};
  const a=articles[0];
  const title=a.querySelectorAll('[data-testid="twitter-article-title"]');
  const body=a.querySelectorAll('[data-testid="longformRichTextComponent"]');
  if(title.length!==1||body.length!==1)return {state:"waiting"};
  let cover;
  if(isPublic){
    const owner="/"+args.account.slice(1);
    const before=node=>Boolean(node.compareDocumentPosition(body[0])&Node.DOCUMENT_POSITION_FOLLOWING);
    // Public reader uses an attributed byline and a media detail link instead of
    // the private preview's named cover container.
    const authors=[...a.querySelectorAll('a')].filter(el=>el.getAttribute("href")===owner&&
      el.innerText.trim()===args.account&&before(el));
    if(authors.length!==1)return {state:"waiting"};
    cover=[...a.querySelectorAll('[data-testid="tweetPhoto"] img')].filter(img=>{
      const href=img.closest("a")?.getAttribute("href")||"";
      const prefix=owner+"/article/"+args.platformId+"/media/";
      return !body[0].contains(img)&&before(img)&&href.startsWith(prefix)&&/^\d+$/.test(href.slice(prefix.length));
    });
  }else cover=a.querySelectorAll('[aria-label="文章封面图片"] img,[aria-label="Article cover image"] img');
  if(cover.length!==1||body[0].contains(cover[0]))return {state:"waiting"};
  if(body[0].querySelector("iframe,video"))return {state:"blocked"};
  const remote=img=>{
    const src=img.currentSrc||img.src;
    return /^https:\/\/pbs\.twimg\.com\/media\/[A-Za-z0-9_-]+(?:\.(?:png|jpe?g|webp))?(?:\?[^#]*)?$/i.test(src)
      ? src.split("?")[0].replace(/\.(?:png|jpe?g|webp)$/i,"") : "";
  };
  const text=[],images=[];
  let offset=0;
  for(const node of body[0].querySelectorAll('[data-block="true"]')){
    const items=node.querySelectorAll('[data-testid="tweetPhoto"] img');
    if(items.length){
      for(const img of items)images.push({key:remote(img),offset});
      continue;
    }
    const block=node.innerText||"";
    text.push(block);
    offset+=norm(block).length;
  }
  if(images.length!==body[0].querySelectorAll("img").length)return {state:"blocked"};

  return {state:"ready",account:args.account,draftId:id,title:title[0].innerText.trim(),
    text:text.join("\n"),cover:remote(cover[0]),images};
}
