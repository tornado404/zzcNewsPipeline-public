import MarkdownIt from "markdown-it";

// Drafts are untrusted text. Raw HTML and remote images are not loaded.
const md = new MarkdownIt({ html: false, linkify: false });

// Chinese prose commonly puts the next word directly after a bold phrase
// ending in full-width punctuation: **示例。**接着写。 CommonMark treats
// that close as an opener; adjust only double-star delimiter flanking here.
// Delimiter scanning leaves fenced/inline code and escaped markers alone.
md.inline.State = class extends md.inline.State {
  scanDelims(start, canSplitWord) {
    const result = super.scanDelims(start, canSplitWord);
    if (
      result.length === 2 &&
      this.src[start] === "*" &&
      start + 2 < this.posMax &&
      /[。！？；：，、）》】」』]/u.test(this.src[start - 1] ?? "") &&
      /[\p{Script=Han}\p{N}A-Za-z]/u.test(String.fromCodePoint(this.src.codePointAt(start + 2)))
    ) {
      result.can_close = true;
    }
    return result;
  }
};
const safeLink = md.validateLink.bind(md);
md.validateLink = (href) => /^https?:\/\//i.test(href) && safeLink(href);
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i].content);
const linkOpen = md.renderer.rules.link_open;
md.renderer.rules.link_open = (tokens, i, opts, env, self) => {
  tokens[i].attrSet("target", "_blank");
  tokens[i].attrSet("rel", "noopener noreferrer");
  return (linkOpen ?? self.renderToken.bind(self))(tokens, i, opts, env, self);
};

export function renderMarkdown(paragraphs) {
  return md.render(paragraphs.join("\n\n"));
}
