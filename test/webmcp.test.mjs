import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { fillWithWebMcp } from "../src/toutiao-webmcp.mjs";
import { resolveChromeExecutable } from "../src/toutiao-browser.mjs";

test(
  "a compatible same-origin fill tool receives schema-matched fields, and publish tools stay untouched",
  { skip: !resolveChromeExecutable() && "浏览器测试未启用或缺少专用 Chrome" },
  async (t) => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: resolveChromeExecutable(),
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setContent("<textarea></textarea>");
    await page.evaluate(() => {
      const schema = {
        properties: { title: { type: "string" }, body: { type: "string" } },
        required: ["title", "body"],
      };
      const tools = ["fill_and_publish", "fill_article"].map((name) => ({
        name,
        inputSchema: schema,
      }));
      Object.defineProperty(document, "modelContext", {
        configurable: true,
        value: {
          getTools: async () => tools,
          executeTool: async (tool, input) => {
            document.title = tool.name;
            document.querySelector("textarea").value = JSON.stringify(input);
          },
        },
      });
    });
    assert.equal(
      await fillWithWebMcp(page, "原标题", ["第一段", "第二段"]),
      true,
    );
    assert.equal(await page.title(), "fill_article");
    assert.deepEqual(JSON.parse(await page.locator("textarea").inputValue()), {
      title: "原标题",
      body: "第一段\n\n第二段",
    });
    await page.evaluate(() =>
      Object.defineProperty(document, "modelContext", {
        value: { getTools: async () => [] },
      }),
    );
    assert.equal(await fillWithWebMcp(page, "原标题", ["正文"]), false);
  },
);
