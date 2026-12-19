// Read-only inspection of already-open tabs. Tie every probe to a precise
// origin before and after reading; never navigate, open, or close a page.
export function pageURL(page) {
  try { return page.isClosed() ? null : new URL(page.url()); }
  catch { return null; }
}

export async function openAccount(context, accepts, readAccount) {
  const candidates = context.pages().filter(page => {
    const url = pageURL(page);
    return url && accepts(url);
  }).slice(0, 12);
  const accounts = new Set();
  for (const page of candidates) {
    const before = pageURL(page);
    if (!before || !accepts(before)) continue;
    const account = await readAccount(page).catch(() => null);
    if (account && pageURL(page)?.href === before.href) accounts.add(account);
  }
  return { found: candidates.length > 0, account: accounts.size === 1 ? [...accounts][0] : null };
}

export function existingBrowserEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw Error("未配置已打开浏览器的本机调试地址"); }
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username || url.password) throw Error("只接受已授权的本机浏览器调试地址");
  return url.href;
}

export function isExistingBrowserEndpoint(value) {
  try {
    existingBrowserEndpoint(value);
    return true;
  } catch {
    return false;
  }
}

export async function openedWorkbench(context, origin) {
  const opened = context.pages().filter(page => {
    const url = pageURL(page);
    return url?.origin === origin && ["/news", "/news/"].includes(url.pathname);
  });
  for (const page of opened) {
    const before = pageURL(page);
    if (before?.origin !== origin || !["/news", "/news/"].includes(before.pathname)) continue;
    const preview = await page.locator(".review-paper").first().isVisible().catch(() => false);
    if (preview && pageURL(page)?.href === before.href) return "preview";
  }
  return opened.length ? "opened" : "not_open";
}
