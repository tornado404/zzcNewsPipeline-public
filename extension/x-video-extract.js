(() => {
  const route = location.pathname.match(/^\/(?:[A-Za-z0-9_]{1,15}\/status|i\/web\/status)\/(\d+)(?:\/video\/\d+)?\/?$/);
  if (!route) throw Error("请打开 X 原帖详情页后再采集");
  const tweet = 'article[data-testid="tweet"]';
  const excluded = '[data-testid="quoteTweet"],[data-testid="quotedTweet"],[data-testid="placementTracking"],[data-testid="promotedIndicator"],[data-testid="socialContext"],[role="link"],aside';
  const scoped = (card, node) => node.closest(tweet) === card && !node.closest(excluded);
  const primary = document.querySelector('[data-testid="primaryColumn"]');
  if (!primary) throw Error("原帖尚未加载");
  let main, permalink;
  for (const card of primary.querySelectorAll(tweet)) {
    if (card.parentElement?.closest(tweet) || card.closest(excluded) ||
        card.querySelector('[data-testid="promotedIndicator"],[data-testid="promotedBadge"],[data-testid="adBadge"]')) continue;
    for (const link of card.querySelectorAll('a[href*="/status/"]')) {
      if (!scoped(card,link) || !link.querySelector("time") || link.closest('[data-testid="card.wrapper"],[data-testid="tweetPhoto"],[role="link"]')) continue;
      const u = new URL(link.href,location.origin);
      const id = u.pathname.match(/^\/[A-Za-z0-9_]{1,15}\/status\/(\d+)\/?$/)?.[1];
      if (u.origin === location.origin && id === route[1]) { main=card; permalink=u.origin+u.pathname; break; }
    }
    if (main) break;
  }
  if (!main) throw Error("未确认原帖，请刷新详情页再试；也可以直接在 DSH 导入视频");
  const own = selector => Array.from(main.querySelectorAll(selector)).filter(node=>scoped(main,node));
  const [owner,...otherOwners] = own('[data-testid="User-Name"]');
  const [body,...otherBodies] = own('[data-testid="tweetText"]');
  const author = otherOwners.length ? "" : owner?.innerText?.trim().slice(0,300) || "";
  const text = otherBodies.length ? "" : body?.innerText?.trim().slice(0,10000) || "";
  const isCard = node=>node.closest('[data-testid="card.wrapper"],[data-testid="card.layoutLarge.media"],[data-testid="card.layoutSmall.media"]');
  const attached = own('[data-testid="videoPlayer"],video').some(node=>!isCard(node) &&
    !node.closest('[data-testid="tweetText"],[role="link"]') &&
    Boolean(node.closest('[data-testid="videoComponent"],[data-testid="videoPlayer"]')));
  const verified = new Set();
  let externalCard = false;
  for (const a of own("a[href]")) {
    const card = isCard(a), inOwnBody = !otherBodies.length && body && a.closest('[data-testid="tweetText"]') === body;
    if (!card && !inOwnBody) continue;
    if (card) externalCard = true;
    for (const value of [a.getAttribute("href"),a.getAttribute("title"),a.getAttribute("data-expanded-url")]) {
      if (!value?.startsWith("https://")) continue;
      let u;
      try { u = new URL(value); } catch { continue; }
      if (u.username || u.password || u.port) continue;
      const id = ["youtube.com","www.youtube.com","m.youtube.com"].includes(u.hostname) && u.pathname === "/watch" &&
        u.searchParams.getAll("v").length === 1 ? u.searchParams.get("v") :
        u.hostname === "youtu.be" && /^\/[\w-]{11}\/?$/.test(u.pathname) ? u.pathname.split("/")[1] : "";
      if (/^[\w-]{11}$/.test(id || "")) verified.add("https://www.youtube.com/watch?v="+id);
    }
  }
  if (attached) return {url:permalink,kind:"attached",author,text};
  if (verified.size === 1) return {url:permalink,kind:"youtube",youtubeUrl:[...verified][0],author,text};
  return {url:permalink,kind:externalCard || verified.size ? "unverified" : "none",author,text};
})();
