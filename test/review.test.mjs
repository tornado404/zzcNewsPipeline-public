import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown } from "../src/markdown.mjs";
import { compareVersions } from "../src/review.mjs";

test("preview renders Markdown but does not execute raw HTML, unsafe links, or remote images", () => {
  const html = renderMarkdown([
    "## 小标题", "带**粗体**和`代码`", "- 第一条\n- 第二条",
    "> 引用", "[参考](https://example.com/)",
    "<script>run()</script>",
    "![配图](https://example.com/a.png)",
    "[不可执行](javascript:run())",
  ]);
  assert.match(html, /<h2>小标题<\/h2>/);
  assert.match(html, /<strong>粗体<\/strong>/);
  assert.match(html, /<li>第二条<\/li>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<a href="https:\/\/example.com\/"[^>]*>/);
  assert.doesNotMatch(html, /<script|<img|href="javascript:/);
});

test("comparison aligns unchanged paragraphs after insertions and reports actual changes", () => {
  const base = { title: "初稿", paragraphs: ["开头", "旧的文字", "保留", "结尾"] };
  const v3 = { title: "改版", paragraphs: ["开头", "**新的**文字", "保留", "插入", "结尾"] };
  const delta = compareVersions(base, v3);
  assert.equal(delta.titleChanged, true);
  assert.deepEqual(delta.changes.map(({ kind, start, count }) => [kind, start, count]), [
    ["removed", 2, 1], ["added", 2, 1], ["added", 4, 1],
  ]);
  assert.match(delta.changes[1].html, /<strong>新的<\/strong>/);
});

test("Chinese bold can end at full-width punctuation without a following space", () => {
  const html = renderMarkdown(["**场景：单次精读。**接着举例。", "`**示例。**中文`", "前言。**用实际查询验证。**2024年已有实例。", "开头。**最后一句。**"]);
  assert.match(html, /<strong>场景：单次精读。<\/strong>接着举例/);
  assert.match(html, /<strong>用实际查询验证。<\/strong>2024年/);
  assert.match(html, /<strong>最后一句。<\/strong>/);
  assert.match(html, /<code>\*\*示例。\*\*中文<\/code>/);
});
