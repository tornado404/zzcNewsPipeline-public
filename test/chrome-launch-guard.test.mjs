import test from "node:test";
import assert from "node:assert/strict";
import { resolveChromeExecutable } from "../src/toutiao-browser.mjs";

test("macOS browser tests do not start desktop Chrome without explicit opt-in", () => {
  const desktop = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const dedicated = "/test/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
  const resolve = (env, realpath = path => path) => resolveChromeExecutable(env, "darwin", realpath);
  assert.equal(resolve({ TOUTIAO_CHROME_PATH: desktop }), undefined);
  assert.equal(resolve({ ZZC_RUN_BROWSER_TESTS: "1", TOUTIAO_CHROME_PATH: desktop }), undefined);
  assert.equal(resolve({ ZZC_TEST_CHROME: dedicated }), undefined);
  assert.equal(resolve({ ZZC_RUN_BROWSER_TESTS: "1", ZZC_TEST_CHROME: desktop }), undefined);
  assert.equal(resolve({ ZZC_RUN_BROWSER_TESTS: "1", ZZC_TEST_CHROME: dedicated }, () => desktop), undefined);
  assert.equal(resolve({ ZZC_RUN_BROWSER_TESTS: "1", ZZC_TEST_CHROME: dedicated }), dedicated);
});
