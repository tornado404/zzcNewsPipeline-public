import MarkdownIt from "markdown-it";

// Keep the source article intact. Only the Xiaohongshu payload is converted.
const md = new MarkdownIt({ html: false, linkify: true });
const dropAddresses = (text) => {
  const matches = md.linkify.match(text) || [];
  for (const { index, lastIndex } of matches.reverse())
    text = text.slice(0, index) + text.slice(lastIndex);
  return text;
};
const inlineText = (tokens) => tokens.map(token => {
  if (token.type === "image") return inlineText(token.children || []);
  if (token.type === "softbreak" || token.type === "hardbreak") return "\n";
  if (token.type === "text" || token.type === "code_inline")
    return token.info === "auto" ? "" : token.content;
  return "";
}).join("");

export function xhsPlainText(text) {
  const tokens = md.parse(text, {});
  let output = "", list = [];
  for (const token of tokens) {
    if (token.type === "bullet_list_open") list.push({ ordered: false });
    else if (token.type === "ordered_list_open")
      list.push({ ordered: true, number: Number(token.attrGet("start") || 1) });
    else if (token.type === "bullet_list_close" || token.type === "ordered_list_close") list.pop();
    else if (token.type === "list_item_open") {
      const l = list.at(-1);
      output += "\n" + (l?.ordered ? (l.number++) + "、" : "• ");
    } else if (token.type === "inline") output += inlineText(token.children || []);
    else if (token.type === "fence" || token.type === "code_block") output += token.content;
    else if (token.type === "paragraph_close" || token.type === "heading_close")
      output += token.hidden ? "" : "\n\n";
  }
  return output.split("\n").map(line => dropAddresses(line)
    .replace(/[ \t]+([，。！？；：、])/g, "$1").trim())
    .filter(line => !/^(?:•|\d+、)?\s*[（(【\[]?\s*[)）\]】]?\s*[:：]?\s*$/.test(line) || line === "")
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
