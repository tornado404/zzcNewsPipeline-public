import test from "node:test";
import assert from "node:assert/strict";
import {checkXhsContent} from "../src/xhs-content.mjs";

test("XHS upload and copy payload preserves attribution but never carries link addresses", () => {
  const paragraphs = [
    "## 谁来承担风险？",
    "见[**原作者**](https://x.com/u/status/3)和[读者回应][comment]。也可参看 <https://example.com>。",
    "> 创业需要练习。",
    "- 第一条 www.example.com\n- 第二条 [有文字](https://example.com/a_(b))",
    "[comment]: https://other.example.org/source",
  ];
  const original = JSON.stringify(paragraphs);
  const {title,body} = checkXhsContent({title:"**标题**",paragraphs});
  assert.equal(title,"标题");
  assert.match(body,/见原作者和读者回应。也可参看。/);
  assert.match(body,/创业需要练习/);
  assert.match(body,/• 第一条\n• 第二条 有文字/);
  assert.doesNotMatch(body,/https?:|example|\*\*|\]\(|\[comment\]|^>/m);
  assert.equal(JSON.stringify(paragraphs),original);
});
