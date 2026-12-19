import assert from "node:assert/strict";
import test from "node:test";
import { existingBrowserEndpoint, openAccount, openedWorkbench } from "../src/open-browser-session.mjs";
import { createXPublisher } from "../src/x-publisher.mjs";

function tab(href, { account, preview, changed } = {}) {
  let current = href;
  return {
    url: () => current,
    isClosed: () => false,
    locator(selector) {
      if (selector === ".review-paper") return { first: () => ({ isVisible: async () => preview }) };
      assert.equal(selector, '[data-testid="AppTabBar_Profile_Link"]');
      return { count: async () => account ? 1 : 0, getAttribute: async () => {
        if (changed) current = changed;
        return account && "/" + account;
      } };
    },
    goto() { assert.fail("must not navigate an existing page"); },
    close() { assert.fail("must not close an existing page"); },
  };
}
function context(...pages) {
  return { pages: () => pages, newPage() { assert.fail("must not open a page when checking an existing login"); } };
}

test("X workbench account checks reuse the existing tab and ignore similarly named foreign sites", async () => {
  const c = context(tab("https://x.com.example.invalid/compose/articles", {account:"wrong"}),
    tab("https://x.com/compose/articles", {account:"existing"}));
  const account = await createXPublisher(async () => c).account();
  assert.equal(account.loggedIn, true);
  assert.equal(account.account, "@existing");
});

test("an existing tab without a verified account or with conflicting accounts does not create a new page", async () => {
  const a = tab("https://x.com/home", {account:"first"});
  const b = tab("https://x.com/compose/articles", {account:"second"});
  assert.equal((await createXPublisher(async () => context(a, b)).account()).loggedIn, false);
  const moved = tab("https://x.com/home", {account:"first",changed:"https://example.invalid"});
  assert.equal((await createXPublisher(async () => context(moved)).account()).loggedIn, false);
});

test("read-only probes do not operate on absent or unrelated tabs", async () => {
  const match = url => url.origin === "https://x.com";
  assert.deepEqual(await openAccount(context(tab("https://example.invalid")), match,
    async () => assert.fail("foreign tab was read")), {found:false,account:null});
  assert.equal(await openedWorkbench(context(tab("http://127.0.0.1:3089/news/", {preview:true})), "http://127.0.0.1:3088"), "not_open");
  assert.equal(await openedWorkbench(context(tab("http://127.0.0.1:3088/news/?article=demo", {preview:true})), "http://127.0.0.1:3088"), "preview");
});

test("CDP endpoint must point to an authorized loopback browser", () => {
  assert.equal(existingBrowserEndpoint("http://localhost:9222"), "http://localhost:9222/");
  for (const url of ["https://example.invalid", "file:///tmp/browser-profile-example", "http://localhost@example.invalid", "http://user:secret@127.0.0.1:9222"]) {
    assert.throws(() => existingBrowserEndpoint(url));
  }
});
