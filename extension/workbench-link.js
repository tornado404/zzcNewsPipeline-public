chrome.runtime.onMessage.addListener(message => {
  if (!/^\/news\/?$/.test(location.pathname) || !/^[a-f\d-]{36}$/i.test(message.article || '')) return;
  const url = new URL(location.href);
  url.searchParams.set('article', message.article);
  history.pushState(null, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
});

// Nothing is sent to the background outside the workbench's own top frame.
window.addEventListener("message", async event => {
  const { data } = event;
  if (window !== window.top || event.source !== window || event.origin !== location.origin ||
      !/^\/news\/?$/.test(location.pathname) || data?.type !== "zzc-x-account-request" ||
      !/^[a-f0-9-]{36}$/.test(data.id || "")) return;
  const result = await chrome.runtime.sendMessage({ action: "check-x-account" }).catch(() => ({ status: "unavailable" }));
  window.postMessage({ type: "zzc-x-account-response", id: data.id, result }, location.origin);
});
