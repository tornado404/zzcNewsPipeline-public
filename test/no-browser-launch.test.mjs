import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
delete process.env.TOUTIAO_CDP_ENDPOINT;
delete process.env.TOUTIAO_BASE_URL;
delete process.env.TOUTIAO_TEST_BROWSER;
const { getToutiaoContext, browserConnection } = await import("../src/toutiao-browser.mjs");
const { account, login } = await import("../src/toutiao.mjs");

test("production login and account checks never launch a browser", async () => {
  assert.equal(browserConnection().configured, false);
  assert.match((await login()).url, /^https:\/\/mp\.toutiao\.com\//);
  assert.equal((await account()).loggedIn, false);
  await assert.rejects(getToutiaoContext(), /不会启动/);
});
test("login link uses the current tab rather than a window-opening script", async () => {
  const html = await readFile(new URL("../dsh/index.html", import.meta.url), "utf8");
  const link = html.match(/<a id="login"[^>]*>/)?.[0];
  assert.match(link ?? "", /href="https:\/\/mp\.toutiao\.com\//);
  assert.doesNotMatch(link, /target|onclick/);
});
