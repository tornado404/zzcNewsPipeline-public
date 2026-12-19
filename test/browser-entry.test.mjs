import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../extension/background.js", import.meta.url), "utf8");
function setup(sidePanel) {
  const calls = [], listeners = {};
  const event = key => ({ addListener: fn => { listeners[key] = fn; } });
  const chrome = {
    sidePanel, tabs: { create: async data => calls.push(data) },
    runtime: { onInstalled: event("install"), onMessage: event("message"),
      getURL: name => "chrome-extension://test/" + name },
    contextMenus: { onClicked: event("menu") },
    action: { onClicked: event("action") },
  };
  vm.runInNewContext(source, { URL, chrome });
  return { calls, listeners };
}
const tab = { windowId: 10, id: 37, url: "https://x.com/test/status/123" };

test("Ego Lite tab entry keeps the source X tab when side panels are unavailable", async () => {
  for (const api of [undefined, { open: async () => { throw Error("not supported"); } }]) {
    const { calls, listeners } = setup(api);
    listeners.action(tab);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls[0].windowId, 10);
    assert.equal(calls[0].url, "chrome-extension://test/sidepanel.html?source=37");
  }
});

test("panel opens in the current window and toolbar menu can still open a full tab", async () => {
  let target;
  const { calls, listeners } = setup({ open: async opts => { target = opts.windowId; } });
  listeners.action(tab);
  assert.equal(target, 10);
  assert.equal(calls.length, 0);
  await listeners.menu({ menuItemId: "open-materials" }, { ...tab, url: "https://example.org" });
  assert.equal(calls[0].url, "chrome-extension://test/sidepanel.html");
});
