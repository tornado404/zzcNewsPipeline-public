import { checkInlineEdits, dropImageAtConfirmation } from "./inline-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { resolveChromeExecutable } from "../src/toutiao-browser.mjs";
import { createWorkbench } from "../src/api.mjs";
import { createXPublisher } from "../src/x-publisher.mjs";

import { compose, editor, mockXMedia } from "./x-fixture.mjs";

test(
  "Chrome workbench verifies X publishing and requires confirmation and reconciliation to withdraw",
  {
    skip: !resolveChromeExecutable() && "浏览器测试未启用或缺少专用 Chrome",
    timeout: 45000,
  },
  async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-x-browser-"));
    const browser = await chromium.launch({
      headless: true,
      executablePath: resolveChromeExecutable(),
    });
    t.after(async () => {
      await browser.close();
      await fs.rm(root, { recursive: true, force: true });
    });
    const context = await browser.newContext({ serviceWorkers: "block" });
    const id = randomUUID();
    const image = PNG.sync.write(new PNG({ width: 500, height: 200 }));
    const article = {
      title: "More than books",
      paragraphs: [
        "You can borrow a drill.",
        "A library can also lend a measuring tape.",
      ],
      image,
      imageType: "image/png",
      imageText: "",
      illustrations:[1,2].map(after=>({after,brief:"Borrowed tools "+after,imageText:"",
        imageType:"image/png",image:PNG.sync.write(new PNG({width:50+after,height:20}))})),
    };
    const publisher = createXPublisher(async () => context);
    let withdrawalCalls = 0;
    const app = createWorkbench({
      root,
      creative: {
        createAngles: () => ["传统借阅", "借工具", "志愿者服务"],
        createDraft: ({ channel }) => {
          assert.equal(channel, "x");
          return article;
        },
      },
      xPublisher: {
        ...publisher,
        browserConnection: () => ({ configured: true }),
        async withdraw({ onAction }) {
          await onAction("edit");
          await onAction("confirm");
          withdrawalCalls++;
          return { status: "uncertain", message: "测试：平台结果待核对" };
        },
        async reconcileWithdrawal({ platformId, account }) {
          return { status: "withdrawn", platformId, account };
        },
      },
    });
    await app.capture({
      id,
      excerpts: [
        {
          title: "本地图书馆",
          text: "借工具",
          url: "https://x.com/test/status/123",
          note: "",
          capturedAt: new Date().toISOString(),
          x: {
            blocks: [{ type: "paragraph", text: "社区" }],
            completion: "settled",
            replies: [],
          },
        },
      ],
    });
    await app.dispatch("angles", { id });
    const posts = [];
    let publicAuthor = "other";
    await context.exposeFunction("posted", (data) => posts.push(data));
    // Intercept every request. The browser test has no network passthrough.
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const html = (body) =>
        route.fulfill({ contentType: "text/html; charset=utf-8", body });
      if (
        url.origin === "http://localhost" &&
        url.pathname.startsWith("/news/")
      ) {
        if (url.pathname === "/news/api") {
          const { action, payload } = req.postDataJSON();
          try {
            return await route.fulfill({
              json: await app.dispatch(action, payload),
            });
          } catch (e) {
            return route.fulfill({ status: 400, json: { error: e.message } });
          }
        }
        const name = url.pathname.slice(6) || "index.html";
        if (["index.html", "app.js", "channel-editor.js", "revision-batch.js", "platform-editorial.js", "publish-picker.js", "review.js", "style.css"].includes(name))
          return route.fulfill({ path: path.resolve("dsh", name) });
      }
      if (req.url() === compose) return html(editor);
      if (req.url() === "https://x.com/i/article/123" && posts.length) {
        const { title, html:content } = posts[0];
        return html(`<article data-testid="twitterArticleReadView">
        <div data-testid="User-Name"><a href="/${publicAuthor}">@${publicAuthor}</a></div>
        <h1>${title}</h1><div data-testid="articleRichText">${content}</div></article>`);
      }
      return route.abort();
    });
    const files = await mockXMedia(context, image);
    files.set("another-upload.png", PNG.sync.write(new PNG({ width: 60, height: 20 })));
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto("http://localhost/news/");
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).click();
    await page.getByLabel("发布渠道").waitFor();
    await click("X 账号");
    await page.getByText("X 已登录 · @tester").waitFor();
    await click("关闭");
    await page.getByLabel("发布渠道").selectOption("x");
    await click("借工具");
    await page.getByText(article.title, { exact: true }).last().waitFor();
    assert.equal(await page.getByText("发布到头条").count(), 0);
    assert.equal(await page.locator(".review-paper img").count(),3);
    assert.deepEqual(await page.locator(".x-body > *").evaluateAll(els=>els.map(el=>el.tagName)),["P","FIGURE","P","FIGURE"]);
    await click("填写 X 草稿，不发布");
    const publishX = async () => {
      await page.getByRole("checkbox", {name:/^X 长文/}).check();
      await click("一键发布");
    };
    await page.getByRole("checkbox", {name:/^X 长文/}).waitFor();
    assert.equal(
      (await app.dispatch("get", { id })).receipt.cover,
      "https://pbs.twimg.com/media/saved.png",
    );
    assert.equal(posts.length, 0);
    const draft = context
      .pages()
      .find((p) => p.url() === compose + "/edit/123");
    assert.ok(draft);
    const field = draft.locator("textarea");
    await field.fill("A different title");
    page.on("dialog", (dialog) => dialog.accept());
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith("/news/api") && r.request().postDataJSON().action==="publish",{timeout:18000}),
      publishX(),
    ]);
    await page.locator(".error").filter({ hasText: "预览不符" }).waitFor();
    assert.equal(posts.length, 0);
    await field.fill(article.title);
    await draft.locator("a").evaluate((el) => (el.href = "/other"));
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith("/news/api") && r.request().postDataJSON().action==="publish",{timeout:18000}),
      publishX(),
    ]);
    await page.locator(".error").filter({ hasText: "账号或草稿" }).waitFor();
    assert.equal(posts.length, 0);
    await draft.locator("a").evaluate((el) => (el.href = "/tester"));
    const pictures = draft.locator("[data-testid=composer] img");
    assert.equal(await pictures.count(), 2);
    for (const { after, image } of article.illustrations)
      assert.deepEqual(files.get("inline-" + after + ".png"), image);
    const assertImagesNotSent = async () => {
      await Promise.all([
        page.waitForResponse(r => r.url().endsWith("/news/api") && r.request().postDataJSON().action === "publish", { timeout: 18000 }),
        publishX(),
      ]);
      await page.locator(".error").filter({ hasText: "正文图片" }).waitFor();
      assert.equal(posts.length, 0);
    };
    await checkInlineEdits(pictures, assertImagesNotSent);
    await pictures.first().evaluate(async img => {
      img.dataset.originalSrc = img.src;
      img.src = "https://pbs.twimg.com/media/another-upload.png";
      await img.decode();
    });
    await assertImagesNotSent();
    await pictures.first().evaluate(img => { img.src = img.dataset.originalSrc; return img.decode(); });
    const cover = draft.locator("section > img");
    const original = await cover.getAttribute("src");
    await cover.evaluate((img) => img.removeAttribute("src"));
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith("/news/api") && r.request().postDataJSON().action==="publish",{timeout:18000}),
      publishX(),
    ]);
    await page.locator(".error").filter({ hasText: "预览不符" }).waitFor();
    assert.equal(posts.length, 0);
    await cover.evaluate((img, src) => {
      img.src = src;
      return img.decode();
    }, original);
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith("/news/api") && r.request().postDataJSON().action==="publish",{timeout:18000}),
      publishX(),
    ]);
    await page.getByText("核对 X 文章").waitFor();
    assert.equal(await page.getByRole("button",{name:"一键发布",exact:true}).count(), 0);
    publicAuthor = "tester";
    await click("核对 X 文章");
    await page.getByText("查看已发布的 X 长文").waitFor();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].title, article.title);
    assert.equal(
      posts[0].body.replace(/\s+/g, " "),
      article.paragraphs.join(" "),
    );
    assert.equal(posts[0].bytes, image.length);
    assert.equal(await page.getByRole("button",{name:"一键发布",exact:true}).count(), 0);
    const withdrawal = page.getByRole("button", {name:"一键撤回",exact:true});
    assert.equal(await withdrawal.isEnabled(),true);
    page.removeAllListeners("dialog");
    let confirmation;
    page.on("dialog", dialog => { confirmation = dialog.message(); return dialog.dismiss(); });
    await withdrawal.click();
    assert.ok(confirmation?.includes(article.title));
    assert.ok(confirmation?.includes("@tester"));
    assert.ok(confirmation?.includes("123"));
    assert.equal((await app.dispatch("get",{id})).status,"published");
    assert.equal(withdrawalCalls, 0);

    page.removeAllListeners("dialog");
    page.on("dialog", dialog => dialog.accept());
    await withdrawal.click();
    await page.locator(".error").filter({ hasText: "测试：平台结果待核对" }).waitFor();
    assert.equal(await withdrawal.count(), 0);
    assert.equal(await page.getByRole("button", {name:"核对 X 文章",exact:true}).count(), 0);
    await click("核对是否已撤回");
    await page.getByRole("navigation").getByText("已撤回", { exact: false }).waitFor();
    assert.equal((await app.dispatch("get",{id})).status,"withdrawn");
    assert.equal(withdrawalCalls, 1);

    // Use a fresh simulated editor so the in-flight failure never retries
    // the successfully submitted fixture.
    await draft.close();
    const imagePath = path.join(root, "cover.png");
    await fs.writeFile(imagePath, image);
    const inlineImages = await Promise.all(article.illustrations.map(async item => {
      const file = path.join(root, "late-" + item.after + ".png");
      await fs.writeFile(file, item.image);
      return { after: item.after, imagePath: file };
    }));
    const late = { ...article, imagePath, inlineImages, onSubmitting: async () => {} };
    const previousReceipt = await publisher.publish({ ...late, prepareOnly: true });
    const next = context.pages().find(p => p.url() === compose + "/edit/123");
    await dropImageAtConfirmation(next.locator("main section button", { hasText: "Publish" }));
    await assert.rejects(publisher.publish({ ...late, previousReceipt }), /正文图片/);
    assert.equal(posts.length, 1);
  },
);
