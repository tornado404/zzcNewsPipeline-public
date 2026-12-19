chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'collect-x', title: '采集当前 X 帖子和评论', contexts: ['page'], documentUrlPatterns: ['https://x.com/*', 'https://twitter.com/*'] });
  chrome.contextMenus.create({ id: 'open-materials', title: '打开文章素材', contexts: ['action'] });
  chrome.contextMenus.create({ id: 'collect', title: '加入当前选题', contexts: ['selection'], documentUrlPatterns: ['http://*/*', 'https://*/*'] });
});
// Chromium derivatives can expose the API without showing a side panel.
// The toolbar context menu always offers the same UI in a regular tab.
async function openMaterials(tab) {
  const url = new URL(chrome.runtime.getURL("sidepanel.html"));
  if (tab?.id && /^https:\/\/(x\.com|twitter\.com)\//i.test(tab.url || ""))
    url.searchParams.set("source", tab.id);
  await chrome.tabs.create({ url: url.href, ...(tab?.windowId != null ? { windowId: tab.windowId } : {}) });
}
chrome.action.onClicked.addListener(tab => {
  if (chrome.sidePanel?.open && tab?.windowId != null) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => openMaterials(tab));
  } else openMaterials(tab);
});
async function appendExcerpt(entry, extra = {}) {
  return navigator.locks.request("zzc-materials", async () => {
    const { excerpts = [] } = await chrome.storage.local.get("excerpts");
    excerpts.push(entry);
    await chrome.storage.local.set({ excerpts, ...extra });
  });
}
async function collectSelection(info, tab) {
  if (info.menuItemId === 'open-materials') return openMaterials(tab);
  if (info.menuItemId === 'collect-x') {
    try {
      await captureX(tab.id);
    } catch (error) {
      await chrome.storage.local.set({ captureError: error.message });
    }
    return;
  }
  if (info.menuItemId !== 'collect' || !info.selectionText?.trim()) return;
  await appendExcerpt({ text: info.selectionText, title: tab.title || '', url: info.pageUrl, capturedAt: new Date().toISOString(), note: '' });

}
chrome.contextMenus.onClicked.addListener(collectSelection);

const activeCaptures = new Set();
const extract = async tabId => {
  const [entry] = await chrome.scripting.executeScript({ target: { tabId }, files: ['x-extract.js'] });
  if (!entry?.result) throw Error('X 页面未返回采集数据，请确认详情页已加载');
  return entry.result;
};
async function readArticle(url, windowId) {
  const parsed = new URL(url);
  if (!['https://x.com','https://twitter.com'].includes(parsed.origin) ||
      !/^\/(?:i\/(?:article|articles)|[A-Za-z0-9_]+\/article)\/\d+\/?$/.test(parsed.pathname)) throw Error('长文章链接无效');
  const tab = await chrome.tabs.create({ url:parsed.href, active:false, windowId });
  try {
    const end = Date.now()+10000;
    while (Date.now()<end) {
      const current=await chrome.tabs.get(tab.id);
      if (current.status==='complete' && current.url?.startsWith(parsed.origin+'/')) return await extract(tab.id);
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    throw Error('长文章页面未加载完成');
  } finally { await chrome.tabs.remove(tab.id).catch(()=>{}); }
}
async function captureX(tabId) {
  if (!Number.isInteger(tabId) || activeCaptures.has(tabId)) throw Error('当前帖子正在采集');
  activeCaptures.add(tabId);
  try {
    const tab=await chrome.tabs.get(tabId);
    if (!/^https:\/\/(x\.com|twitter\.com)\//.test(tab.url || '')) throw Error('请切换到 X 帖子详情页');
    let data=await extract(tabId);
    let warning='';
    if (data.articlePending) {
      try {
        const article = await readArticle(data.articleUrl,tab.windowId);
        data={...data,title:article.title || data.title,author:article.author || data.author,blocks:article.blocks};
      } catch (error) { warning='长文章正文未采全：'+error.message; }
    }
    const { title, url, author, articleUrl, replies, completion, initialReplies, expandClicks, replyClicks }=data;
    const blocks=data.blocks.slice(0,400);
    if (blocks.filter(b=>b.type!=='image').every(b=>!b.text) && !warning) throw Error('没有找到帖子的正文');
    const body=blocks.filter(b=>b.type!=='image').map(b=>b.text).join('\n\n') || '（长文章正文尚未采到）';
    const text=['【原帖作者】\n'+author,'【原帖正文】\n'+body,
      '【已采集评论，共 '+replies.length+' 条】',
      ...replies.map((r,i)=>'评论 '+(i+1)+'｜'+r.author+'\n'+r.text+'\n'+r.url)].join('\n\n');
    if (text.length>200000) throw Error('本帖内容超过工作台的单篇容量，未保存截断正文');
    if (blocks.length<data.blocks.length) warning=[warning,'正文块数达到上限，预览不完整'].filter(Boolean).join('；');
    await appendExcerpt({title,url,text,capturedAt:new Date().toISOString(),note:'',
      x:{author,articleUrl:articleUrl || '',blocks,replies,completion,initialReplies:initialReplies || 0,expandClicks,replyClicks,warning}},
      {captureError:'',captureNotice:replies.length+' 条可见评论'+(warning?'；'+warning:'')});
    return {replies:replies.length,completion,warning};
  } finally { activeCaptures.delete(tabId); }
}
// This is a read-only capability: it never creates tabs or reads cookies.
function readXAccount() {
  if (!["https://x.com", "https://twitter.com"].includes(location.origin))
    return { status: "unknown" };
  if (/^\/(?:i\/flow\/login|login)(?:\/|$)/.test(location.pathname))
    return { status: "signed_out" };
  const href = document.querySelector('[data-testid="AppTabBar_Profile_Link"]')?.getAttribute("href");
  const menu = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
  const account = href?.match(/^\/([A-Za-z0-9_]{1,15})\/?$/)?.[1];
  if (account && menu) return { status: "signed_in", account: "@" + account };
  if (document.querySelector('[data-testid="loginButton"], a[href="/i/flow/login"]'))
    return { status: "signed_out" };
  return { status: "unknown" };
}

async function checkCurrentBrowserX(sender) {
  if (sender.frameId !== 0 || !sender.tab || sender.tab.windowId == null) return { status: "unpaired" };
  const page = new URL(sender.url);
  if (page.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(page.hostname) ||
      !/^\/news\/?$/.test(page.pathname)) return { status: "unpaired" };
  const { origin, token } = await chrome.storage.local.get(["origin", "token"]);
  if (origin !== page.origin || !/^[a-f0-9]{64}$/.test(token || "")) return { status: "unpaired" };
  const response = await fetch(page.origin + "/news/extension", {
    method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(3500),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ action: "ping" }),
  });
  if (response.status === 401) return { status: "unpaired" };
  if (!response.ok || (await response.json()).connected !== true) return { status: "unavailable" };
  // Ego's tab API does not always return X tabs for a URL-pattern query.
  // Filter the URLs locally and prefer the originating window.
  const matches = (await chrome.tabs.query({})).filter(tab =>
    /^https:\/\/(?:x\.com|twitter\.com)(?:\/|$)/.test(tab.url || "") &&
    !!tab.incognito === !!sender.tab.incognito);
  const local = matches.filter(tab => tab.windowId === sender.tab.windowId);
  const tabs = local.length ? local : matches;
  if (!tabs.length) return { status: "no_tab" };
  const ready = tabs.filter(tab => !tab.discarded && tab.status === "complete").slice(0, 12);
  const results = (await Promise.allSettled(ready.map(async tab => {
    const [entry] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readXAccount });
    return entry?.result;
  }))).flatMap(r => r.status === "fulfilled" && r.value ? [r.value] : []);
  const accounts = [...new Set(results.filter(r => r.status === "signed_in").map(r => r.account))];
  if (accounts.length > 1) return { status: "conflict" };
  if (accounts.length) return { status: "signed_in", account: accounts[0] };
  return { status: results.some(r => r.status === "signed_out") ? "signed_out" : "unknown" };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.action === "check-x-account") {
    checkCurrentBrowserX(sender).then(respond, () => respond({ status: "unavailable" }));
    return true;
  }
  if (message?.action !== 'capture-x') return;
  captureX(message.tabId).then(result => respond({ ok: true, ...result }), error => respond({ error: error.message }));
  return true;
});
