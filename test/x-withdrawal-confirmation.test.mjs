import test from "node:test";
import assert from "node:assert/strict";
import { confirmXWithdrawal } from "../src/x-publisher.mjs";

const url = "https://x.com/i/article/123";
const makePage = ({text = "This will unpublish your article.", enabled = true, clickError} = {}) => {
  const events = [];
  const button = {
    filter: () => button,
    count: async () => 1,
    isEnabled: async () => enabled,
    click: async () => {
      events.push("Click Confirm");
      if (clickError) throw clickError;
    },
  };
  const locator = allowed => ({
    filter: ({ hasText, hasNotText }) => locator(allowed &&
      (!hasText || hasText.test(text)) && (!hasNotText || !hasNotText.test(text))),
    count: async () => Number(allowed),
    first: () => ({ waitFor: async () => {} }),
    getByRole: role => {
      assert.equal(role, "button");
      return button;
    },
  });
  return { events, page: { url: () => url, getByRole: () => locator(Boolean(text)) } };
};

test("X shows an exact pre-confirm action but does not dispatch after a failed account/permission check", async () => {
  const { events, page } = makePage();
  const input = { account: "@owner", onAction: async () => assert.fail("must not checkpoint or click Confirm") };
  const result = await confirmXWithdrawal(page, async () => "@other", input, { url });
  assert.equal(result.status, "not_dispatched");
  assert.deepEqual(events, []);
});

test("an absent or unrelated X dialog doesn't prove cancellation and never clicks", async () => {
  const input = { account: "@owner", onAction: async () => assert.fail("must not checkpoint or click Confirm") };
  for (const text of ["", "Confirm changes", "This will delete and unpublish your article."]) {
    const { events, page } = makePage({ text });
    assert.equal((await confirmXWithdrawal(page, async () => "@owner", input, { url })).status, "uncertain");
    assert.deepEqual(events, []);
  }
});

test("X records the confirmed phase before clicking; a click timeout does not claim no dispatch", async () => {
  const { events, page } = makePage({ clickError: Error("response lost") });
  const input = { account: "@owner", onAction: async phase => { events.push(phase); } };
  await assert.rejects(confirmXWithdrawal(page, async () => "@owner", input, { url }), /response lost/);
  assert.deepEqual(events, ["confirm", "Click Confirm"]);
});

test("X does not click if the confirmation checkpoint fails to write", async () => {
  const { events, page } = makePage();
  const input = { account: "@owner", onAction: async () => { throw Error("write failed"); } };
  assert.equal((await confirmXWithdrawal(page, async () => "@owner", input, { url })).status, "not_dispatched");
  assert.deepEqual(events, []);
});
