// Only exact X Articles routes are supported for a mutation. A verified /status/
// publication is still a generic Post URL, never a withdrawal target here.
export function xArticleWithdrawalTarget(receipt) {
  const { account, draftId, platformId, url } = receipt || {};
  if (typeof draftId !== "string" || !/^\d+$/.test(draftId) ||
      typeof platformId !== "string" || !/^\d+$/.test(platformId) ||
      typeof account !== "string" || !/^@[a-z0-9_]{1,15}$/i.test(account))
    return null;
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname.replace(/\/$/, "");
    if (parsed.origin !== "https://x.com" || parsed.username || parsed.password ||
        ![`/${account.slice(1)}/article/${platformId}`, `/i/article/${platformId}`].includes(pathname))
      return null;
    return { url: parsed.origin + pathname, draftId, platformId, account };
  } catch {
    return null;
  }
}
