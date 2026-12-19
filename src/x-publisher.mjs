import {createEgoX} from "./x-ego.mjs";
import { xArticleWithdrawalTarget } from "./publication-identity.mjs";
import { inlineOffsets, insertInline, verifyInline } from "./inline-browser.mjs";
import { existingBrowserEndpoint, isExistingBrowserEndpoint, openAccount } from "./open-browser-session.mjs";
import { chromium } from "playwright-core";

const compose = "https://x.com/compose/articles";
const endpoint = () =>
  process.env.X_CDP_ENDPOINT || process.env.TOUTIAO_CDP_ENDPOINT;
const disconnected = "请通过 X_CDP_ENDPOINT 连接本机已登录的 Chrome";
let connection;

async function connect() {
  const cdp = endpoint();
  if (!cdp) throw Error(disconnected);
  const url = existingBrowserEndpoint(cdp);
  if (!connection?.isConnected())
    connection = await chromium.connectOverCDP(url, { timeout: 10000 });
  const context = connection.contexts()[0];
  if (!context?.pages().length) throw Error("请先打开已授权的 Chrome 窗口");
  return context;
}

const normalize = (value) => value.normalize("NFC").replace(/\s+/g, " ").trim();
const titleField = 'main textarea[maxlength="100"]';
const editorField =
  'main [data-testid="composer"][contenteditable="true"],main .DraftEditor-editorContainer [contenteditable="true"]';
const draftIdOf = (page) =>
  page
    .url()
    .match(
      /^https:\/\/x\.com\/compose\/articles\/edit\/(\d+)\/?(?:\?.*)?$/,
    )?.[1];
const publishLabel = /^(Publish|发布|发布文章|Publish article)$/i;

async function navigate(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  if (new URL(page.url()).origin !== "https://x.com")
    throw Error("请先在 X 登录");
}

async function accountOn(page, timeout = 10000) {
  const link = page.locator('[data-testid="AppTabBar_Profile_Link"]');
  const href = await link
    .getAttribute("href", { timeout })
    .catch(() => "");
  if (!/^\/[a-zA-Z0-9_]{1,15}$/.test(href))
    throw Error("无法确认 X 账号，请先登录 X");
  return "@" + href.slice(1);
}

// A header photo must be in the editor section, outside the Draft.js body and
// the list of other drafts. Keep the media identity stable across size changes.
async function coverOn(page) {
  return page.locator(titleField).evaluate(
    (field) => {
      for (
        let node = field.parentElement;
        node && node.tagName !== "MAIN";
        node = node.parentElement
      ) {
        const covers = [...node.querySelectorAll("img")].filter(
          (img) =>
            !img.closest('a,[contenteditable="true"]') &&
            img.complete &&
            img.naturalWidth &&
            img.getBoundingClientRect().width >= 250 &&
            /^(https:\/\/pbs\.twimg\.com\/media\/|blob:https:\/\/x\.com\/)/.test(
              img.src,
            ),
        );
        if (covers.length === 1) return covers[0].src.split("?")[0];
        if (node.querySelector('[data-testid="composer"]')) break;
      }
      return "";
    },
    undefined,
    { timeout: 4000 },
  );
}

async function uploadCover(page, imagePath) {
  const input = page.locator(
    'main input[type="file"][data-testid="fileInput"][accept*="image"]',
  );
  await input.setInputFiles(imagePath, { timeout: 8000 });
  const apply = page
    .locator('[data-testid="applyButton"]')
    .or(
      page
        .getByRole("dialog")
        .getByRole("button", { name: /^(Apply|应用|完成)$/i }),
    );
  let previous;
  for (let i = 0; i < 60; i++) {
    if (await apply.first().isVisible()) {
      await apply.first().click({ timeout: 4000 });
      await apply.first().waitFor({ state: "hidden", timeout: 12000 });
    }
    const key = await coverOn(page);
    // A blob preview can persist for several seconds before X saves the cover.
    if (
      key.startsWith("https://pbs.twimg.com/media/") &&
      key === previous &&
      !(await page.getByRole("progressbar").first().isVisible())
    )
      return key;
    previous = key;
    await page.waitForTimeout(400);
  }
  throw Error("未能核实 X 封面上传，请检查裁剪和上传状态");
}

async function verify(page, input, receipt) {
  const title = await page.locator(titleField).inputValue({ timeout: 8000 });
  const editor = page.locator(editorField);
  const body = await editor.innerText({ timeout: 8000 });
  if (
    title !== input.title ||
    normalize(body) !== normalize(input.paragraphs.join("\n")) ||
    !receipt.cover ||
    (await coverOn(page)) !== receipt.cover
  )
    throw Error("X 草稿的标题、正文或封面与预览不符，已停止发布");
  const offsets = await inlineOffsets(editor,input.paragraphs,input.inlineImages || []);
  await verifyInline(editor,offsets,receipt.inlineKeys || []);
  if (
    !receipt.draftId ||
    draftIdOf(page) !== receipt.draftId ||
    (await accountOn(page)) !== receipt.account
  )
    throw Error("X 账号或草稿已变化，已停止发布");
}

async function prepare(context, input) {
  const old = input.previousReceipt;
  if (old?.prepared && old.version === input.version) {
    const page = await resume(context, old);
    await verify(page, input, old);
    await page.bringToFront();
    return old;
  }
  const page = await context.newPage();
  await navigate(page, compose);
  const account = await accountOn(page);
  const write = page
    .locator(
      'main [data-testid="empty_state_button_text"],main button[aria-label="create"]',
    )
    .filter({ visible: true })
    .first();
  await write.click({ timeout: 8000 }).catch(() => {
    throw Error("未找到撰写入口，请确认当前账号有 X Articles 发布权限");
  });
  const field = page.locator(titleField);
  await field.waitFor({ timeout: 15000 });
  const editor = page.locator(editorField);
  const draftId = draftIdOf(page);
  if (
    !draftId ||
    (await accountOn(page)) !== account ||
    (await field.inputValue()) ||
    normalize(await editor.innerText()) ||
    (await coverOn(page))
  )
    throw Error("未能确认空白 X 长文编辑器，已停止填写");
  await field.fill(input.title);
  await editor.focus();
  await editor.evaluate((el, body) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", body);
    const unhandled = el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
    if (unhandled) document.execCommand("insertText", false, body);
  }, input.paragraphs.join("\n"));
  const images = input.inlineImages || [];
  const offsets = await inlineOffsets(editor,input.paragraphs,images);
  const inlineKeys = await insertInline(editor,images,offsets);
  const cover = await uploadCover(page, input.imagePath);
  const receipt = {
    status: "preview",
    prepared: true,
    draftId,
    inlineKeys,
    account,
    cover,
    message:
      "已填写 X 长文草稿，请在编辑器核对 " +
      account +
      "、英文封面和正文（插图 " + images.length + " 张）。尚未发布。",
  };
  await verify(page, input, receipt);
  await page.bringToFront();
  return receipt;
}

async function resume(context, receipt) {
  if (!/^\d+$/.test(receipt?.draftId)) throw Error("请先填写 X 长文草稿");
  const open = context.pages().filter((p) => draftIdOf(p) === receipt.draftId);
  if (open.length > 1) throw Error("有多个相同的 X 草稿标签页，请只保留一个");
  if (open.length) return open[0];
  const page = await context.newPage();
  await navigate(page, compose + "/edit/" + receipt.draftId);
  return page;
}

async function currentAccount(context) {
  const reader = await context.newPage();
  try {
    await navigate(reader, compose);
    return await accountOn(reader);
  } finally {
    await reader.close();
  }
}

export async function peekXAccount(context) {
  return openAccount(context, url => url.origin === "https://x.com" &&
    !/^\/(?:login|i\/flow)(?:\/|$)/.test(url.pathname), async page => {
    if (!(await page.locator('[data-testid="AppTabBar_Profile_Link"]').count())) return null;
    return accountOn(page, 800);
  });
}

function withdrawalTarget(input) {
  const target = xArticleWithdrawalTarget(input.article.receipt);
  if (!target || target.account !== input.account || target.platformId !== input.platformId)
    throw Error("X 长文回执链接与作品编号或发布账号不匹配，请到作品管理页手动处理");
  return target;
}

const xArticleView = (page) => page.locator('[data-testid="twitterArticleReadView"]').filter({visible:true});
const samePage = (page, url) => new URL(page.url()).origin + new URL(page.url()).pathname === url;

async function confirmXDraft(context, input, target) {
  const reader = await context.newPage();
  try {
    await navigate(reader, target.url);
    // No card / a missing or redirected page alone is never proof. Verify the
    // same owner's exact draft freshly opens with the publish action available.
    if (!samePage(reader, target.url) || await accountOn(reader) !== input.account ||
        await xArticleView(reader).count() ||
        await reader.getByText(/^(This article is (?:unavailable|not published)|This (?:page|post) doesn.t exist|这篇文章暂不可用|此文章不可用)$/i).filter({visible:true}).count() !== 1)
      return {status:"uncertain",message:"未核实 X 文章已停止公开；请到 Articles 作品管理页核对"};
    await navigate(reader, compose + "/edit/" + target.draftId);
    const field = reader.locator(titleField);
    const publish = reader.getByRole("main").getByRole("button", {name:publishLabel}).filter({visible:true});
    if (draftIdOf(reader) !== target.draftId || await accountOn(reader) !== input.account ||
        await field.count() !== 1 || normalize(await field.inputValue()) !== normalize(input.version.title) ||
        await publish.count() !== 1 || !(await publish.isEnabled()))
      return {status:"uncertain",message:"未核实相同 X 长文已转回草稿；请到 Articles 作品管理页核对"};
    return {status:"withdrawn",platformId:input.platformId,account:input.account,message:"已核实 X 长文停止公开并转回草稿"};
  } finally { await reader.close(); }
}

// An affirmative future-action dialog is evidence that X has staged a
// confirmation, not acted yet. A missing/unknown dialog proves neither.
const stagedUnpublish = /(?:will (?:unpublish|be unpublished)|are you sure you want to unpublish|将(?:会)?(?:取消发布|撤回|停止公开)|确认(?:要)?(?:取消发布|撤回|停止公开))/i;
const forbiddenUnpublish = /delete|删除|cannot unpublish|无法撤回/i;

export async function confirmXWithdrawal(page, verifyAccount, input, target) {
  const dialogs = page.getByRole("dialog").filter({ visible: true });
  await dialogs.first().waitFor({ timeout: 2500 }).catch(() => {});
  const staged = dialogs.filter({ hasText: stagedUnpublish, hasNotText: forbiddenUnpublish });
  const uncertain = { status: "uncertain", message: "X 未显示明确的待确认撤回提示，请手动核对，不会删除文章" };
  const notDispatched = message => ({ status: "not_dispatched",
    account: input.account, platformId: input.platformId, message });
  if (!samePage(page, target.url) || await dialogs.count() !== 1 || await staged.count() !== 1)
    return uncertain;

  const confirm = staged.getByRole("button", { name: /^(Confirm|确认)$/i }).filter({ visible: true });
  const ownAccount = await verifyAccount().catch(() => null);
  // Check again after the fresh account read; a changed/missing dialog is
  // not evidence that nothing was sent.
  if (!samePage(page, target.url) || await dialogs.count() !== 1 || await staged.count() !== 1)
    return uncertain;
  if (ownAccount !== input.account || await confirm.count() !== 1 || !(await confirm.isEnabled()))
    return notDispatched("未提交 X 撤回：账号或确认按钮未通过核对，可修正后重新确认。");

  try {
    await input.onAction("confirm");
  } catch {
    return notDispatched("未提交 X 撤回：无法保存确认记录，请重新确认。");
  }
  // From this point even a timeout may mean X received the click.
  await confirm.click({ timeout: 4000 });
}

export function createXPublisher(getContext = connect) {
  async function reconcile({ previousReceipt, title, paragraphs, inlineImages = [] }) {
    const { account, draftId } = previousReceipt;
    if (!/^\d+$/.test(draftId) || !account)
      throw Error("缺少可核对的 X 文章编号或账号");
    const url = "https://x.com/i/article/" + draftId;
    const page = await (await getContext()).newPage();
    try {
      await navigate(page, url);
      const view = page.locator('[data-testid="twitterArticleReadView"]');
      await view.waitFor({ timeout: 12000 }).catch(() => {});
      const author = view.locator('[data-testid="User-Name"] a').first();
      const heading = view
        .locator(
          '[data-testid="twitter-article-title"],[data-testid="articleTitle"],h1',
        )
        .first();
      const body = view
        .locator(
          '[data-testid="twitterArticleRichTextView"],[data-testid="articleRichText"],[data-testid="longformRichTextComponent"],[data-contents="true"]',
        )
        .first();
      if (
        page.url().split("?")[0] === url &&
        (await author.count()) &&
        (await heading.count()) &&
        (await body.count()) &&
        (await author.getAttribute("href")) === "/" + account.slice(1) &&
        normalize(await heading.innerText()) === normalize(title) &&
        normalize(await body.innerText()) === normalize(paragraphs.join("\n"))
      ) {
        const offsets = await inlineOffsets(body, paragraphs, inlineImages);
        await verifyInline(body, offsets, previousReceipt.inlineKeys || []);
        return {
          status: "published",
          platformId: draftId,
          url,
          account,
          message: "已核实 X 长文 · " + account,
        };
      }
      return {
        status: "uncertain",
        message: "暂未在 X 长文页核实账号和全文，请检查已发布列表，勿重复提交",
      };
    } finally {
      await page.close();
    }
  }
  return {
    supportsIllustrations: true,
    browserConnection: () => ({ configured: isExistingBrowserEndpoint(endpoint()) }),
    login: () => ({ url: compose }),
    async account() {
      const context = await getContext();
      const existing = await peekXAccount(context);
      if (existing.found) return { loggedIn: !!existing.account, account: existing.account,
        message: existing.account ? "已复用当前 X 账号" : "已打开 X 页面，但未确认账号。请登录后再检查。" };
      return { loggedIn: true, account: await currentAccount(context), message: "X 已登录" };
    },
    async publish(input) {
      const context = await getContext();
      if (input.prepareOnly) return prepare(context, input);
      const receipt = input.previousReceipt;
      // An editor left open while the browser switched accounts can have a stale sidebar.
      if ((await currentAccount(context)) !== receipt.account)
        throw Error("X 登录账号已变化，已停止发布");
      const page = await resume(context, receipt);
      await verify(page, input, receipt);
      const publish = page
        .getByRole("main")
        .getByRole("button", { name: publishLabel });
      if ((await publish.count()) !== 1 || !(await publish.isEnabled()))
        throw Error("请先在 X 长文编辑器检查必填项和权限");
      await input.onSubmitting({
        account: receipt.account,
        draftId: receipt.draftId,
        inlineKeys: receipt.inlineKeys,
        cover: receipt.cover,
        title: input.title,
      });
      await publish.click({ timeout: 6000 });
      const dialog = page.getByRole("dialog");
      const confirm = dialog.getByRole("button", { name: publishLabel });
      await confirm.waitFor({ timeout: 5000 }).catch(() => {});
      if (await confirm.isVisible()) {
        await verify(page, input, receipt);
        await confirm.click({ timeout: 6000 });
      }
      // X may assign a different public ID on publication.
      await page.waitForURL(/^https:\/\/x\.com\/[^/]+\/(status|article)\/\d+/, {timeout:3000}).catch(()=>{});
      const match=page.url().match(/^https:\/\/x\.com\/([^/]+)\/(?:status|article)\/(\d+)/);
      if(match && "@"+match[1]===receipt.account){
        const view=page.locator('[data-testid="twitterArticleReadView"]');
        await view.waitFor({timeout:12000}).catch(()=>{});
        const body=view.locator('[data-testid="twitterArticleRichTextView"],[data-testid="articleRichText"],[data-testid="longformRichTextComponent"],[data-contents="true"]').first();
        const author=page.locator('main [data-testid="User-Name"] a').first();
        if ((await view.count()) && (await body.count()) && (await author.count()) &&
            (await author.getAttribute("href"))==="/"+match[1] &&
            normalize(await view.innerText()).includes(normalize(input.title)) &&
            normalize(await body.innerText())===normalize(input.paragraphs.join(" "))) {
          const offsets=await inlineOffsets(body,input.paragraphs,input.inlineImages||[]);
          await verifyInline(body,offsets,receipt.inlineKeys || []);
          return {status:"published",platformId:match[2],url:page.url(),account:receipt.account,message:"已核实 X 长文 · "+receipt.account};
        }
      }
      return reconcile(input);
    },
    async withdraw(input) {
      const target = withdrawalTarget(input);
      const context = await getContext();
      if (await currentAccount(context) !== input.account) throw Error("X 登录账号已变化，未撤回");
      const page = await context.newPage();
      try {
        await navigate(page, target.url);
        const view = xArticleView(page);
        await view.first().waitFor({timeout:5000}).catch(() => {});
        const heading = view.locator('[data-testid="twitter-article-title"],[data-testid="articleTitle"],h1').filter({visible:true});
        const author = view.locator('[data-testid="User-Name"] a');
        const more = view.getByRole("button", {name:/^(More|More options|更多|更多选项)$/i}).filter({visible:true});
        if (!samePage(page, target.url) || await accountOn(page) !== input.account ||
            await view.count() !== 1 || await heading.count() !== 1 ||
            normalize(await heading.innerText()) !== normalize(input.version.title) ||
            await author.count() !== 1 || await author.getAttribute("href") !== "/" + input.account.slice(1) ||
            await more.count() !== 1)
          throw Error("未找到编号、账号及标题吻合的 X 长文或操作菜单；请手动处理");
        await more.click({timeout:4000});
        const edit = page.getByRole("menu").getByRole("menuitem", {name:/^(Edit Article|编辑文章)$/i}).filter({visible:true});
        await edit.first().waitFor({timeout:1800}).catch(() => {});
        if (await edit.count() !== 1) throw Error("未显示「Edit Article」，不会用删除代替");
        if (!samePage(page, target.url) || await accountOn(page) !== input.account)
          throw Error("X 标签页中的作品或账号已变化，未撤回");
        // The documented edit action opens a confirmation. Checkpoint even
        // before this click in case a changed platform dispatches immediately.
        await input.onAction("edit");
        await edit.click({timeout:4000});
        const result = await confirmXWithdrawal(page, () => currentAccount(context), input, target);
        if (result) return result;
        for (let attempt = 0; attempt < 3; attempt++) {
          const result = await confirmXDraft(context,input,target);
          if (result.status === "withdrawn" || attempt === 2) return result;
          await new Promise(resolve => setTimeout(resolve,500));
        }
      } finally { await page.close(); }
    },
    async reconcileWithdrawal(input) {
      return confirmXDraft(await getContext(), input, withdrawalTarget(input));
    },
    reconcile,
  };
}

export function createConnectedXPublisher({cdp=createXPublisher(),ego=createEgoX()}={}) {
  const useCDP=()=>cdp.browserConnection().configured===true;
  return {
    ...cdp,
    browserConnection(){
      if(useCDP()) return cdp.browserConnection();
      const configured=ego.available();
      return {configured,transport:configured?"ego":undefined,
        automatic:{prepare:configured,publish:configured&&ego.submitAvailable(),reconcile:false,withdraw:false,reconcileWithdrawal:false}};
    },
    account(){return useCDP()?cdp.account():ego.account();},
    async publish(input){
      if(input.prepareOnly&&input.previousReceipt?.transport==="ego") return ego.checkDraft(input);
      if(useCDP()&&input.previousReceipt?.transport!=="ego")return cdp.publish(input);
      if(input.prepareOnly){
        if(input.previousReceipt?.prepared)throw Error("请用原浏览器连接核对这份旧 X 草稿");
        return ego.prepare(input);
      }
      return ego.submit(input);
    },
  };
}
export const xPublisher = createConnectedXPublisher();
