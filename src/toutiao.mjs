import { inlineLayout, insertInline, verifyInline } from "./inline-browser.mjs";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  getToutiaoContext,
  getToutiaoPage,
  closeToutiaoBrowser,
  browserConnection,
  browserNotConnected,
} from "./toutiao-browser.mjs";
import { URLS, SELECTORS } from "./toutiao-selectors.mjs";
import { openAccount } from "./open-browser-session.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { fillWithWebMcp } from "./toutiao-webmcp.mjs";

export { closeToutiaoBrowser, browserConnection };
export const supportsIllustrations = true;
export const supportsInlineSourceImages = true;
const singleLine = (s) =>
  String(s || "")
    .replace(/\s+/g, " ")
    .trim();
const tidy = (s) =>
  String(s || "")
    .normalize("NFC")
    .replace(/\s+/g, "");
const origin = new URL(URLS.home).origin;
const fail = (message, status = "needs_attention") =>
  Object.assign(new Error(message), { status });
const selector = (list) => list.filter((s) => !s.startsWith("text=")).join(",");
const editing = new WeakMap();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function visible(page, list, timeout = 4000) {
  for (const sel of list) {
    const l = page.locator(sel).filter({ visible: true }).first();
    if (await l.count()) return l;
  }
  if (timeout && list.length) {
    await page
      .locator(selector(list))
      .filter({ visible: true })
      .first()
      .waitFor({ timeout })
      .catch(() => {});
    return visible(page, list, 0);
  }
}
async function navigate(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 35000 });
  if (new URL(page.url()).origin !== origin)
    throw fail("请在头条创作中心完成账号登录", "needs_login");
}
async function accountOn(page, timeout = 3000) {
  if (
    new URL(page.url()).origin !== origin ||
    /\/auth\/|\/login/.test(page.url())
  )
    return null;
  const name = await visible(page, SELECTORS.accountName, timeout);
  const text = singleLine(await name?.innerText());
  return text && text.length <= 40 && !/登录|注册/.test(text) ? text : null;
}
function onEditor(page) {
  const actual = new URL(page.url());
  return actual.origin === origin && actual.pathname === new URL(URLS.publish).pathname;
}

async function verifyEditorAccount(page, context, expected) {
  if (!expected || page.context() !== context || !onEditor(page))
    throw fail("发布编辑器不在已核实的头条会话内。", "needs_login");
  // The standalone Toutiao article editor often renders no account label.
  // Only allow that on the exact editor route in the same verified context.
  const label = await visible(page, SELECTORS.accountName, 0);
  const text = singleLine(await label?.innerText());
  if (text && text !== expected)
    throw fail("发布编辑器显示的头条账号与已核实账号不同。", "needs_login");
  let reader;
  try {
    reader = await context.newPage();
    await openList(reader);
    if (await accountOn(reader) !== expected)
      throw fail("头条账号变化，已停止操作。", "needs_login");
  } finally {
    await reader?.close();
  }
}

export async function peekToutiaoAccount(context, workOrigin = origin) {
  return openAccount(context, url => url.origin === workOrigin && url.pathname.startsWith("/profile_v4/"), page => accountOn(page, 0));
}

export async function account() {
  if (!browserConnection().configured) return { loggedIn: false, message: browserNotConnected };
  const ctx = await getToutiaoContext();
  const existing = await peekToutiaoAccount(ctx);
  if (existing.found) return { loggedIn: !!existing.account, account: existing.account,
    message: existing.account ? "已复用当前头条账号" : "已打开头条页面，但未确认账号。请在创作中心首页登录后再检查。" };
  const page = await ctx.newPage();
  try {
    await navigate(page, URLS.home);
    const account = await accountOn(page);
    return {
      loggedIn: !!account,
      account,
      message: account ? "头条账号已就绪" : "请打开登录浏览器，完成头条授权。",
    };
  } finally {
    await page.close();
  }
}
export async function login() {
  // Legacy API callers get a link, never a server-launched login window.
  return { url: URLS.home, message: "请在当前 Chrome 标签页打开头条创作中心。" };
}

async function capture(page, dir, name) {
  const file = path.join(dir, name + ".png");
  try {
    await page.screenshot({ path: file, timeout: 5000 });
    return file;
  } catch {
    return null;
  }
}
async function listed(page, title) {
  // Only accept a status and an exact title from the same work card.
  return page.evaluate((title) => {
    const clean = (s) =>
      String(s || "")
        .replace(/\s+/g, " ")
        .trim();
    const cards = document.querySelectorAll(
      'li,tr,.article-item,[class*="article-card"],[class*="content-item"],[class*="work-item"],[class*="article-item"]',
    );
    const rows = [];
    for (const card of cards) {
      if (
        !card.getClientRects().length ||
        [...card.children].some((e) => e.querySelector("li,tr,.article-item"))
      )
        continue;
      const hit = [
        ...card.querySelectorAll('a,[title],h2,h3,[class*="title"]'),
      ].find((e) => clean(e.title) === title || clean(e.innerText) === title);
      if (!hit) continue;
      const states = [...card.querySelectorAll("span,em,label,div,p")]
        .filter((e) => e.childElementCount === 0)
        .map((e) => clean(e.innerText));
      const state = states.find((s) =>
        [
          "审核中",
          "待审核",
          "正在审核",
          "已发布",
          "已公开",
          "草稿",
          "审核未通过",
        ].includes(s),
      );
      const link = hit.closest("a[href]") || card.querySelector("a[href]");
      rows.push({
        title: clean(hit.title) || clean(hit.innerText),
        state,
        href: link?.href || null,
      });
    }
    return rows;
  }, singleLine(title));
}
async function openList(page) {
  await navigate(page, URLS.articles);
  if (!(await accountOn(page)))
    throw fail("作品列表需要登录，或无法核实账号", "needs_login");
  // Wait for list hydration (an empty list is also a valid baseline).
  await page
    .locator(
      'li:not(.user-menu li),tr,.article-item,[class*="article-item"],[class*="content-item"],[class*="empty"],[class*="article-list"]',
    )
    .first()
    .waitFor({ state: "attached", timeout: 4000 })
    .catch(() => {});
}
async function checkReview(page, input, expected) {
  await openList(page);
  const account = await accountOn(page);
  if (!expected || account !== expected)
    return {
      status: "uncertain",
      message: "核对账号与提交时记录不一致",
      account: expected,
    };
  for (let i = 0; i < 4; i++) {
    const hits = await listed(page, input.title);
    if (hits.length === 1) {
      const hit = hits[0];
      const state = {
        审核中: "reviewing",
        正在审核: "reviewing",
        待审核: "reviewing",
        已公开: "published",
        已发布: "published",
      }[hit.state];
      if (state)
        return {
          status: state,
          message: "头条作品列表显示「" + hit.state + "」",
          account,
          title: hit.title,
          url: hit.href,
          platformState: hit.state,
          screenshot: await capture(
            page,
            input.dir,
            "toutiao-v" + input.version + "-result",
          ),
        };
    }
    if (i < 3) await delay(650);
  }
  return {
    status: "uncertain",
    account: expected,
    message: "尚未找到唯一且状态明确的同名作品，请稍后核对。",
  };
}
export async function reconcile(input) {
  const page = await (await getToutiaoContext()).newPage();
  try {
    return await checkReview(page, input, input.previousReceipt?.account);
  } catch (e) {
    return {
      status: "uncertain",
      account: input.previousReceipt?.account,
      message: e.message,
    };
  } finally {
    await page.close();
  }
}

async function dismissGuide(page) {
  // Only dismiss the creator assistant's known onboarding hint.
  const guide = await visible(page, [".mp-func-guide-dismiss"], 0);
  if (guide) await guide.click({ timeout: 1800 }).catch(() => {});
}

async function uploadCover(page, imagePath) {
  const applied = selector(SELECTORS.coverApplied);
  let input = page.locator(selector(SELECTORS.fileInput)).first();
  const findAdd = () => visible(page, SELECTORS.coverSelectBtn, 0);
  if (!(await input.count())) {
    let trigger = await findAdd();
    if (!trigger) {
      const settings = page.getByText("发文设置", { exact: true }).filter({ visible: true }).first();
      if (await settings.isVisible()) await settings.click({ timeout: 4500 });
      trigger = await findAdd();
    }
    const mode = page.getByText("单图", { exact: true }).filter({ visible: true }).first();
    if (await mode.isVisible()) {
      await mode.click({ timeout: 4500 });
      trigger = await findAdd();
    }
    if (!trigger) throw fail("头条封面上传入口不可用");
    await trigger.click({ timeout: 6000 });
    const tab = page.getByText("上传图片", { exact: true }).filter({ visible: true }).first();
    if (await tab.isVisible()) await tab.click({ timeout: 3500 }).catch(() => {});
    input = page.locator(selector(SELECTORS.fileInput)).first();
  }
  const before = await page.locator(applied).evaluateAll((els) => els.map((i) => i.currentSrc || i.src));
  await input.setInputFiles(imagePath, { timeout: 8000 });
  const ok = page.getByRole("button", { name: /^(确定|确认|确认裁剪|完成)$/ }).filter({ visible: true }).last();
  const changed = () => page.locator(applied).evaluateAll(
    (els, before) => els.some((img) => img.complete && img.naturalWidth > 0 &&
      !before.includes(img.currentSrc || img.src)),
    before,
  );
  for (let i = 0; i < 32; i++) {
    if (await changed()) return;
    if (await ok.isVisible() && await ok.isEnabled()) {
      const dialog = ok.locator("xpath=ancestor::*[@role='dialog' or contains(@class, 'byte-modal') or contains(@class, 'byte-drawer')][1]");
      if (await dialog.count()) await ok.click({ timeout: 2500 }).catch(() => {});
    }
    await delay(450);
  }
  throw fail("头条封面未确认上传完成，已停止送审。");
}

const richTags = "h1,h2,h3,h4,h5,h6,strong,em,s,ul,ol,li,blockquote,pre,code,table,th,td,a,br,hr";

async function formatComparison(editor, html) {
  return editor.evaluate((el, { html, richTags }) => {
    const template = document.createElement("template");
    template.innerHTML = html;
    const clean = (s) => (s ?? "").normalize("NFC").replace(/[\s\u200b\ufeff]+/g, "");
    const realText = clean(el.textContent);
    const expectedText = clean(template.content.textContent);
    const semantic = (n) => {
      const kind = ({ b: "strong", i: "em", del: "s", strike: "s" })[n.localName] ?? n.localName;
      const marks = [];
      if (kind === "strong" || /^(bold|bolder|[6-9]00)$/.test(n.style?.fontWeight)) marks.push("strong");
      if (kind === "em" || /^(italic|oblique)$/.test(n.style?.fontStyle)) marks.push("em");
      if (kind === "s" || n.style?.textDecorationLine?.includes("line-through")) marks.push("s");
      return { kind, marks };
    };
    const signature = (root) => {
      const structural = [];
      const formatted = { strong: [], em: [], s: [] };
      let offset = 0;
      function walk(node, inherited = []) {
        if (node.nodeType === 3) {
          const length = clean(node.nodeValue).length;
          for (const mark of new Set(inherited)) {
            if (!length) continue;
            const list = formatted[mark], last = list.at(-1);
            if (last?.[1] === offset) last[1] += length;
            else list.push([offset, offset + length]);
          }
          offset += length;
          return;
        }
        if (node.nodeType === 11) {
          for (const child of node.childNodes) walk(child, inherited);
          return;
        }
        if (node.nodeType !== 1 || node.classList.contains("ProseMirror-trailingBreak")) return;
        const { kind, marks } = semantic(node);
        if (node.matches(richTags) && !["strong", "em", "s"].includes(kind))
          structural.push([kind, offset, clean(node.textContent).length, kind === "a" ? node.getAttribute("href") : null]);
        for (const child of node.childNodes) walk(child, inherited.concat(marks));
      }
      // For the live editable node, only the content is part of the article.
      for (const child of root.childNodes) walk(child);
      return { structural, formatted };
    };
    const got = signature(el), want = signature(template.content);
    return {
      text: realText === expectedText,
      format: JSON.stringify(got) === JSON.stringify(want),
      counts: [realText.length, expectedText.length, got.structural.length, want.structural.length,
        ...Object.keys(want.formatted).flatMap((k) => [got.formatted[k].length, want.formatted[k].length])],
    };
  }, { html, richTags });
}

async function matchesRendered(editor, html) {
  const result = await formatComparison(editor, html);
  return result.text && result.format;
}

async function pasteRendered(editor, html) {
  await editor.fill("");
  await editor.focus();
  await editor.evaluate((el, html) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", html);
    const template = document.createElement("template");
    template.innerHTML = html;
    clipboardData.setData("text/plain", template.content.textContent);
    const unhandled = el.dispatchEvent(new ClipboardEvent("paste", {
      clipboardData, bubbles: true, cancelable: true,
    }));
    if (unhandled) document.execCommand("insertHTML", false, html);
  }, html);
}

export async function publish(input) {
  const { id, version, title, paragraphs, imagePath, dir, onSubmitting, prepareOnly } =
    input;
  let crossed = false,
    account,
    page;
  try {
    await fs.access(imagePath);
    const ctx = await getToutiaoContext();
    const key = id + ":" + version;
    ({ page } = await getToutiaoPage({ bringToFront: true }));
    const resume = editing.get(page)?.key === key && onEditor(page);
    const list = await ctx.newPage();
    try {
      await openList(list);
      account = await accountOn(list);
      if ((await listed(list, title)).some((row) => row.state !== "草稿" || !resume))
        throw fail("该账号已有同名作品，请先检查或调整标题，避免重复发布。");
    } finally {
      await list.close();
    }
    if (!resume) {
      await navigate(page, URLS.publish);
      editing.set(page, { key });
    }
    const field = await visible(page, SELECTORS.titleInput, 12000);
    const editor = await visible(page, [".ProseMirror", '.byte-editor [contenteditable="true"]', 'div[placeholder*="正文"][contenteditable="true"]'], 12000);
    if (!field || !editor) {
      if (!onEditor(page) || await visible(page, SELECTORS.loginWall, 0))
        throw fail("头条需要重新登录后才能发布。", "needs_login");
      throw fail("无法定位头条标题或正文编辑器。");
    }
    await verifyEditorAccount(page, ctx, account);
    await dismissGuide(page);
    const existing = singleLine(await field.inputValue());
    if (existing && existing !== singleLine(title))
      throw fail("编辑器中已有另一篇草稿，请先保存并退出该草稿。");
    const body = paragraphs.join("\n\n");
    const images = input.inlineImages ?? [];
    const { offsets, blocks } = await inlineLayout(editor, paragraphs, images, renderMarkdown);
    const html = images.length ? blocks.join("") : renderMarkdown(paragraphs);
    const rich = images.length > 0 || await editor.evaluate((_el, { html, body, richTags }) => {
      const template = document.createElement("template");
      template.innerHTML = html;
      const clean = (s) => (s ?? "").replace(/\s+/g, "");
      return !!template.content.querySelector(richTags) ||
        clean(template.content.textContent) !== clean(body);
    }, { html, body, richTags });
    // The existing WebMCP schema only promises plain text. Never use it to
    // paste Markdown source when the reviewed version contains formatting.
    const usedTool = rich ? false : await fillWithWebMcp(page, title, paragraphs);
    if ((await field.inputValue()) !== title) await field.fill(title);
    const matches = () => rich
      ? matchesRendered(editor, html)
      : editor.innerText().then((value) => tidy(value) === tidy(body));
    if (resume && editing.get(page)?.inlineKeys && !(await matches()))
      throw fail("头条草稿与审阅版本不一致，已停止提交");
    if (!(await matches())) {
      if (rich) {
        await pasteRendered(editor, html);
        let verified = await formatComparison(editor, html);
        for (let i = 0; i < 8 && !(verified.text && verified.format); i++) {
          await delay(250);
          verified = await formatComparison(editor, html);
        }
        if (!(verified.text && verified.format)) {
          console.warn("[toutiao] editor verification", JSON.stringify(verified));
          throw fail(verified.text
            ? "头条编辑器改动了审稿排版，已停止送审。"
            : "头条编辑器中的正文与审稿稿件不一致，已停止送审。");
        }

      } else {
        await editor.fill("");
        await editor.focus();
        for (const [i, p] of paragraphs.entries()) {
          if (i) await page.keyboard.press("Enter");
          await page.keyboard.insertText(p);
        }
      }
    }
    const step = editing.get(page);
    if (!step.inlineKeys) step.inlineKeys = await insertInline(editor,images,offsets);
    const cover = () => page.locator(selector(SELECTORS.coverApplied)).evaluateAll(nodes => {
      const [img] = nodes;
      if (nodes.length !== 1 || !img.complete || !img.naturalWidth) return "";
      return (img.currentSrc || img.src).split("?")[0];
    });
    if (!step.cover) {
      await uploadCover(page, imagePath);
      step.cover = await cover();
    }
    const verifyImages = async () => {
      await verifyInline(editor,offsets,step.inlineKeys);
      if (!step.cover || await cover() !== step.cover) throw fail("头条封面与草稿不一致");
    };
    await verifyImages();
    if (
      (await field.inputValue()) !== title ||
      !(await matches())
    )
      throw fail("页面图文与本次预览版本不一致，需检查编辑器。");
    if (prepareOnly) {
      await capture(page, dir, "toutiao-v" + version + "-prepared");
      return { status: "preview", prepared: true, account,
        message: "头条标题、正文、配图及封面已填写并核对，尚未提交。" };
    }
    const send = await visible(page, SELECTORS.publishBtn);
    if (!send || !(await send.isEnabled()))
      throw fail("请在头条编辑器中检查必填字段或验证提示。");
    await capture(page, dir, "toutiao-v" + version + "-preview");
    await verifyEditorAccount(page, ctx, account);
    await verifyImages();
    await onSubmitting({ account, title, id, version, inlineKeys:step.inlineKeys });
    crossed = true;
    await send.click({ timeout: 8000 });
    const confirm = page
      .getByRole("button", { name: /^确认(并)?发布$/ })
      .first();
    try {
      await confirm.waitFor({ timeout: 6500 });
    } catch {
      /* Some editors submit immediately. */
    }
    if (await confirm.isVisible()) {
      await verifyImages();
      await confirm.click();
    }
    // Retain the original editor for account verification or a manual platform prompt.
    const reader = await ctx.newPage();
    try {
      return {
        ...(await checkReview(reader, input, account)),
        webmcp: usedTool,
      };
    } finally {
      await reader.close();
    }
  } catch (e) {
    return {
      status: crossed ? "uncertain" : e.status || "needs_attention",
      account,
      message: e.message,
      screenshot:
        page && (await capture(page, dir, "toutiao-v" + version + "-check")),
    };
  }
}
