import { xhsPlainText } from "./xhs-plain.mjs";

export const xhsCreatorOrigin = "https://creator.xiaohongshu.com";
export const xhsEditorUrl = xhsCreatorOrigin + "/publish/publish?source=official&target=image";
export const xhsLimits = Object.freeze({ title: 20, body: 1000, images: 18 });
const clean = (text) => text.replace(/\r\n?/g, "\n").trim();

export function checkXhsContent({ title, paragraphs }) {
  const heading = xhsPlainText(clean(title));
  const body = xhsPlainText(paragraphs.map(clean).join("\n\n"));
  // Use UTF-16 units conservatively (browser fields may count emoji as two).
  if (!heading || heading.includes("\n") || heading.length > xhsLimits.title)
    throw Error("小红书标题须为单行，且不超过 20 字（表情可能占两格）");
  if (!body || body.length > xhsLimits.body)
    throw Error("小红书正文须为 1–1000 字（含换行和话题，表情可能占两格）");
  return { title: heading, body };
}

export function xhsNoteLink(value) {
  let url;
  try {
    url = new URL(typeof value === "string" ? value.trim() : "");
  } catch {}
  const match = url?.pathname.match(/^\/(?:explore|discovery\/item)\/([a-f\d]{24})\/?$/i);
  if (!match || url.origin !== "https://www.xiaohongshu.com" || url.username || url.password)
    throw Error("请粘贴小红书网页笔记链接（www.xiaohongshu.com），不支持短链");
  // Preserve the visible note ID, never the tracking or account tokens in a share URL.
  return "https://www.xiaohongshu.com/explore/" + match[1].toLowerCase();
}
