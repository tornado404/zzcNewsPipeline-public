import { test } from "node:test";
import assert from "node:assert/strict";
import { illustration } from "../src/creative.mjs";

test("article-specific editorial illustration renders a 1200×628 PNG", () => {
  const diagram = {
    heading: "三种检索方案",
    steps: [
      { label: "精确查找", detail: "按符号定位已有实现" },
      { label: "语义搜索", detail: "寻找相关资料" },
      { label: "整合上下文", detail: "分析多个来源" },
    ],
  };
  const image = illustration(diagram);
  assert.equal(image.toString("ascii", 1, 4), "PNG");
  assert.equal(image.readUInt32BE(16), 1200);
  assert.equal(image.readUInt32BE(20), 628);
  assert.ok(image.length > 5000);
});
