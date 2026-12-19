(async () => {
  const post = /^\/(?:[^/]+\/status|i\/web\/status)\/(\d+)(?:\/.*)?$/;
  const articlePath = /^\/(?:i\/(?:article|articles)|[A-Za-z0-9_]+\/article)\/(\d+)\/?$/;
  const route = location.pathname;
  const id = route.match(post)?.[1];
  const isArticle = articlePath.test(route);
  if (!id && !isArticle) throw Error('请打开 X 帖子或长文章详情页');
  const $ = (root, sel) => root?.querySelector(sel);
  const all = (root, sel) => Array.from(root?.querySelectorAll(sel) || []);
  const txt = node => (node?.innerText || node?.textContent || '').trim();
  const norm = str => str.replace(/\s+/g, ' ').trim();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const start = Date.now();
  const until = async (find, ms) => {
    const end = Math.min(Date.now() + ms, start + 42000);
    do {
      if (location.pathname !== route) throw Error('采集时页面已切换，请重新采集');
      const found = find();
      if (found) return found;
      await sleep(125);
    } while (Date.now() < end);
  };
  const tweetSelector = 'article[data-testid="tweet"]';
  const promoted = '[data-testid="promotedIndicator"],[data-testid="promotedBadge"],[data-testid="adBadge"]';
  const cards = () => all($(document,'[data-testid="primaryColumn"]') || document, tweetSelector).filter(c =>
    !c.parentElement?.closest?.(tweetSelector) &&
    !c.closest?.('[data-testid="quoteTweet"],[data-testid="quotedTweet"],[data-testid="placementTracking"],aside') &&
    !$(c,promoted));
  const cardLink = card => {
    const links = all(card, 'a[href*="/status/"]').filter(a=>!a.closest || (a.closest('article[data-testid="tweet"]')===card && !a.closest('[data-testid="quoteTweet"],[data-testid="card.wrapper"]')));
    const paths = links.map(a => ({ a, href: a.getAttribute('href') })).filter(x => /^\/[^/]+\/status\/\d+\/?$/.test(x.href));
    return (paths.find(x => $(x.a,'time') && !x.a.closest?.('[data-testid="quoteTweet"],[data-testid="card.wrapper"],[role="link"]')) ||
      paths.find(x => $(x.a,'time')) || paths[0])?.href;
  };
  const longRoot = () => $(document, '[data-testid="twitterArticleReadView"], [data-testid="articleRichText"]');
  const xUrl = href => {
    try { const u = new URL(href, location.origin); return u.origin === location.origin ? u : null; } catch { return null; }
  };
  const media = img => {
    try {
      const u = new URL(img.currentSrc || img.getAttribute('src'), location.origin);
      if (u.protocol !== 'https:' || u.host !== 'pbs.twimg.com' || !/^\/(?:media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//.test(u.pathname)) return null;
      u.hash = ''; u.searchParams.set('name','large');
      return u.href;
    } catch { return null; }
  };
  const imageBlocks = root => {
    const seen = new Set();
    return all(root, 'img').flatMap(img => {
      const url = media(img);
      if (!url || seen.has(url)) return [];
      seen.add(url);
      return [{ type:'image', url, text:(img.getAttribute('alt') || '').slice(0,500) }];
    });
  };
  const bodyBlocks = root => {
    if (!root) return [];
    const out = [];
    const seen = new Set();
    const addImages = node => {
      for (const b of imageBlocks(node)) if (!seen.has(b.url)) { seen.add(b.url); out.push(b); }
    };
    const visit = node => {
      const tag = node.tagName || '';
      if (tag === 'IMG') {
        const url = media(node);
        if (url && !seen.has(url)) { seen.add(url); out.push({type:'image',url,text:(node.getAttribute('alt') || '').slice(0,500)}); }
      } else if (tag === 'FIGURE') {
        addImages(node);
        const caption = txt($(node,'figcaption'));
        if (caption) out.push({type:'paragraph',text:caption});
      } else if (/^(?:H[1-6]|P|LI|PRE|BLOCKQUOTE)$/.test(tag) || node.hasAttribute?.('data-block')) {
        const content = txt(node);
        if (content) out.push({ type:/^H/.test(tag) ? 'heading' : tag === 'PRE' ? 'code' : tag === 'LI' ? 'list' : tag === 'BLOCKQUOTE' ? 'quote' : 'paragraph', text:content });
        addImages(node);
      } else {
        const kids = Array.from(node.children || []);
        if (!kids.length && txt(node)) out.push({type:'paragraph',text:txt(node)});
        else for (const child of kids) visit(child);
      }
    };
    const rich = $(root, '[data-testid="twitterArticleRichTextView"],[data-testid="articleRichText"],[data-testid="longformRichTextComponent"],.DraftEditor-root,[data-contents="true"]') || root;
    if (rich !== root) {
      const urls = new Set(imageBlocks(rich).map(b=>b.url));
      for (const b of imageBlocks(root)) if (!urls.has(b.url) && !seen.has(b.url)) { seen.add(b.url); out.push(b); }
    }
    visit(rich);
    return out;
  };
  const compose = (title, author, blocks) => ({ title:title.slice(0,300), author:author.slice(0,300), blocks });
  const articleSnapshot = root => {
    const title = txt($(root,'[data-testid="twitter-article-title"],[data-testid="articleTitle"],h1')) || document.title.replace(/\s*\/\s*X\s*$/,'');
    const author = txt($(root,'[data-testid="User-Name"]'));
    return compose(title, author, bodyBlocks(root));
  };
  if (isArticle) {
    const root = await until(longRoot, 11000);
    if (!root) throw Error('未读取到 X 长文章；请确认可在当前账号查看');
    const result = await until(() => {
      const item = articleSnapshot(longRoot());
      return item.blocks.some(b => b.type !== 'image' && b.text) && item;
    }, 6000);
    if (!result) throw Error('X 长文章正文尚未加载');
    return { ...result, url:location.origin + route, articleUrl:location.origin + route, replies:[], completion:'article-only', expandClicks:0, replyClicks:0 };
  }
  const findMain = () => cards().find(c => cardLink(c)?.match(post)?.[1] === id);
  let main = await until(findMain, 12000);
  if (!main) throw Error('未找到原帖；请确认账号能打开 X 帖子详情');
  const controls = root => all(root,'[data-testid="tweet-text-show-more-link"], button, [role="button"], a');
  const label = e => norm(e.getAttribute?.('aria-label') || txt(e));
  const showText = e => e.getAttribute?.('data-testid') === 'tweet-text-show-more-link' || /^(?:show more|read more|see more|显示更多|查看更多|展开全文|顯示更多|繼續閱讀)$/i.test(label(e));
  const expanders = card => controls(card).filter(e => showText(e) &&
    !e.closest?.('[data-testid="card.wrapper"],[data-testid="quoteTweet"],[data-testid="tweetPhoto"]') &&
    (!e.closest || e.closest('article[data-testid="tweet"]')===card));
  let expandClicks = 0, replyClicks = 0;
  const textOf = card => txt($(card,'[data-testid="tweetText"]'));
  const expand = async (card, primary) => {
    const control = expanders(card).find(e => {
      const href = e.getAttribute?.('href');
      if (!href || href.startsWith('#')) return true;
      const dest = xUrl(href);
      return !!dest && dest.pathname.replace(/\/$/,'') === route.replace(/\/$/,'');
    });
    if (!control) return;
    const before = textOf(card);
    control.click(); expandClicks++;
    await until(() => !control.isConnected || textOf(primary ? findMain() : card) !== before || !expanders(card).includes(control), primary ? 3600 : 1000);
  };
  await expand(main, true);
  main = findMain() || main;
  const rendered = longRoot();
  const articleLink = all(main, 'a[href]').map(a => xUrl(a.getAttribute('href'))).find(u => articlePath.test(u?.pathname || ''));
  const body = textOf(main);
  const snapshot = rendered ? articleSnapshot(rendered) : compose(document.title.replace(/\s*\/\s*X\s*$/,''), txt($(main,'[data-testid="User-Name"]')), [
    ...body.split(/\n\s*\n/).filter(Boolean).map(text => ({type:'paragraph',text})), ...imageBlocks(main),
  ]);
  const replies = new Map();
  let passedMain = false;
  let lastNode;
  const remember = () => {
    const list = cards();
    const idx = list.findIndex(c => cardLink(c)?.match(post)?.[1] === id);
    if (idx >= 0) passedMain = true;
    if (!passedMain) return [];
    if (idx < 0 && list.length && !list.some(c => replies.has(cardLink(c))) && !lastNode) return [];
    const scoped = idx >= 0 ? list.slice(idx+1) : list;
    for (const c of scoped) {
      const href = cardLink(c);
      const replyText = textOf(c);
      if (!href || href.match(post)?.[1] === id || !replyText) continue;
      const old = replies.get(href);
      if (!old || replyText.length > old.text.length) {
        if (replies.size >= 80 && !old) continue;
        replies.set(href,{ author:txt($(c,'[data-testid="User-Name"]')).slice(0,300), text:replyText.slice(0,3500), url:new URL(href,location.origin).href });
      }
    }
    if (scoped.length) lastNode = scoped.at(-1);
    return scoped;
  };
  const timeline = main.closest?.('[data-testid="primaryColumn"]') || $(document,'[data-testid="primaryColumn"]') || main.parentElement;
  const moreReplies = e => /^(?:(?:show|view|load|see)\s+(?:(?:more|additional|other|\d+)\s+)?(?:replies|comments)(?:\s*\(\d+\))?|(?:显示|顯示|查看|加载|載入|展开|展開)\s*(?:(?:更多|其他|其它|另外|\d+\s*(?:条|條)?|所有)\s*)?(?:回复|回覆|评论|評論))$/i.test(label(e));
  const seenControls = new WeakSet();
  let settled = 0, completion = 'settled', exhausted = true;
  const explicitReplyControls = () => controls(timeline).filter(e => moreReplies(e) && !seenControls.has(e) &&
    (!e.getAttribute('href') || e.getAttribute('href').startsWith('#')) && !(e.disabled || e.getAttribute('aria-disabled') === 'true'));
  const initialReplies = remember().filter(c=>textOf(c)).length;
  if(rendered) rendered.scrollIntoView?.({block:'end'});
  for (let pass = 0; pass < 18; pass++) {
    if (Date.now()-start > 38500 || replies.size >= 80) { completion = 'limit'; exhausted = false; break; }
    const before = replies.size;
    const scoped = remember();
    for (const c of scoped.filter(c => expanders(c).length).slice(0,4)) await expand(c, false);
    remember();
    const more = explicitReplyControls()[0];
    if (more && replyClicks < 12) { seenControls.add(more); more.click(); replyClicks++; }
    const beforeY=window.scrollY;
    const beforeHeight = document.scrollingElement?.scrollHeight;
    window.scrollBy?.(0, Math.max(350, Math.floor(window.innerHeight * .8)));
    await until(() => { remember(); return replies.size > before || document.scrollingElement?.scrollHeight !== beforeHeight; }, 1150);
    if (replies.size === before && !more && window.scrollY === beforeY && document.scrollingElement?.scrollHeight === beforeHeight) settled++; else settled=0;
    if (settled >= 3) break;
    if (pass === 17 || (more && replyClicks >= 12)) { exhausted=false; completion='limit'; }
  }
  if (!exhausted) completion='limit';
  const comments = [];
  let characters = 0;
  for (const reply of replies.values()) {
    if (characters + reply.text.length > 45000) { completion='limit'; break; }
    characters += reply.text.length;
    comments.push(reply);
  }
  const link = articleLink?.origin + articleLink?.pathname;
  if (!snapshot.blocks.length && !articleLink) throw Error('未找到帖子正文或长文入口');
  return { ...snapshot, url:location.origin+route, ...(articleLink ? {articleUrl:link, articlePending:!rendered} : {}), replies:comments, completion, initialReplies, expandClicks, replyClicks };
})();
