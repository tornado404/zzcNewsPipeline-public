// Runs only in the creator page. Fail closed if this UI changes.
export function egoCreatorStep({ action, key, count, title = "", body = "" }) {
  const creator = "https://creator.xiaohongshu.com";
  if (location.origin === creator && /^\/(?:login|signin)(?:\/|$)/.test(location.pathname)) return "signed_out";
  if (location.origin !== creator || location.pathname !== "/publish/publish") return "unknown";
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
  const named = text => [...document.querySelectorAll("div, span, button, p")]
    .some(el => !el.children.length && visible(el) && el.textContent.trim() === text);
  if ([...document.querySelectorAll('input[type="tel"],input[type="password"]')].some(visible)) return "signed_out";
  const signedIn = named("发布笔记") && named("笔记管理") &&
    [...document.querySelectorAll(".header-tabs .creator-tab")].some(el => visible(el) && el.textContent.trim() === "上传图文");
  if (action === "account") return signedIn ? "signed_in" : "unknown";

  const attr = "data-zzc-xhs-upload";
  const imageInputs = () => [...document.querySelectorAll('input[type="file"].upload-input')]
    .filter(el => /\.png|image\//i.test(el.accept) && /\.jpe?g|image\//i.test(el.accept));
  const headings = () => [...document.querySelectorAll('input[placeholder*="标题"]')].filter(visible);
  const bodies = () => [...document.querySelectorAll('[contenteditable="true"].tiptap,.tiptap [contenteditable="true"]')].filter(visible);
  const media = () => [...document.querySelectorAll(".img-preview-area")].filter(visible);
  if (!/^[a-f0-9]{32}$/.test(key) ||
      new URLSearchParams(location.search).get("target") !== "image" ||
      [...new URLSearchParams(location.search).keys()].some(k => !["source", "target", "from"].includes(k))) return "blocked";
  const empty = () => {
    if (!signedIn) return;
    const inputs = imageInputs();
    if (!named("上传图片，或写文字生成图片") || inputs.length !== 1 ||
        inputs[0].files.length || headings().length || bodies().length || media().length) return;
    return inputs[0];
  };
  if (action === "preflight") {
    const upload = empty();
    if (!upload) return "blocked";
    window.__zzcXhsDraft = { key, document, url: location.href, upload };
    return "ready";
  }
  if (action === "arm") {
    const upload = empty();
    const lease = window.__zzcXhsDraft;
    if (!upload || lease?.key !== key || lease.document !== document ||
        lease.url !== location.href || lease.upload !== upload) return "blocked";
    upload.setAttribute(attr, key);
    return "ready";
  }
  const lease = window.__zzcXhsDraft;
  if (lease?.key !== key || lease.document !== document || lease.url !== location.href) return "blocked";
  const heading = headings(), content = bodies(), previews = media();
  // The creator hides the upload tabs when the composer replaces the entry
  // screen. Continue only on the document pinned before the first upload.
  if (heading.length !== 1 || content.length !== 1 || previews.length !== 1)
    return action === "fill" && !heading.length && !content.length && !previews.length ? "waiting" : "blocked";
  const thumbnails = [...previews[0].querySelectorAll(".pr")];
  if (thumbnails.length < count) return "waiting";
  if (thumbnails.length !== count) return "blocked";
  const normal = value => value.replace(/\r/g, "").replace(/\n+/g, "\n").trim();
  const matches = () => heading[0].value === title && normal(content[0].innerText) === normal(body);
  if (action === "verify") return matches() && lease.heading === heading[0] &&
    lease.content === content[0] && thumbnails.every((item, i) => item === lease.thumbnails[i])
    ? "filled" : "blocked";
  if (action !== "fill" || heading[0].value.trim() || normal(content[0].innerText)) return "blocked";

  Object.assign(lease, { heading: heading[0], content: content[0], thumbnails });
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(heading[0], title);
  heading[0].dispatchEvent(new Event("input", { bubbles: true }));
  if (headings()[0] !== heading[0] || bodies()[0] !== content[0] || heading[0].value !== title ||
      normal(content[0].innerText) || location.href !== lease.url) return "blocked";
  content[0].focus({ preventScroll: true });
  if (document.activeElement !== content[0] || bodies()[0] !== content[0] ||
      normal(content[0].innerText) || location.href !== lease.url) return "blocked";
  const clipboard = new DataTransfer();
  clipboard.setData("text/plain", body);
  if (content[0].dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }))) {
    if (document.activeElement !== content[0] || document !== lease.document ||
        normal(content[0].innerText) || location.href !== lease.url) return "blocked";
    document.execCommand("insertText", false, body);
  }
  return "entered";
}
