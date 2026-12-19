import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { createWorkbench } from "../src/api.mjs";
import { createPublishingRegistry } from "../src/publishing-registry.mjs";

const inactive = {
  prepare: false, publish: false, reconcile: false,
  withdraw: false, reconcileWithdrawal: false, repost: false,
};

const unexpected = () => assert.fail("capability reads must not operate on the browser");
const fullAdapter = {
  publish: unexpected,
  reconcile: unexpected,
  withdraw: unexpected,
  reconcileWithdrawal: unexpected,
  repost: unexpected,
  account: unexpected,
  login: unexpected,
};

test("registry selects the exact channel adapter and refuses unknown channels", async () => {
  const toutiao = {};
  const x = {};
  const xiaohongshu = {};
  const registry = createPublishingRegistry({ toutiao, x, xiaohongshu });

  assert.equal(await registry.get(), toutiao);
  assert.equal(await registry.get("toutiao"), toutiao);
  assert.equal(await registry.get("x"), x);
  assert.equal(await registry.get("xiaohongshu"), xiaohongshu);
  for (const channel of ["unsupported", "__proto__", "constructor", "", null]) {
    await assert.rejects(registry.get(channel), /不支持的发布渠道/);
    await assert.rejects(registry.connection(channel), /不支持的发布渠道/);
  }
});

test("connection metadata gates by policy, not just the adapter's method names", async () => {
  const adapter = {
    ...fullAdapter,
    browserConnection: () => ({ configured: true, autofillAvailable: true, internal: "not a public field" }),
  };
  const registry = createPublishingRegistry({ toutiao: adapter, x: adapter, xiaohongshu: adapter });
  const allThree = { ...inactive, prepare: true, publish: true, reconcile: true };

  const toutiao = await registry.connection();
  assert.deepEqual(toutiao.capabilities.automatic, { ...allThree, repost: true });
  assert.equal(toutiao.capabilities.manual.withdraw, true);
  assert.equal(toutiao.withdraw, false);
  assert.equal(toutiao.repost, true);
  assert.equal(Object.hasOwn(toutiao, "internal"), false);

  const x = await registry.connection("x");
  assert.deepEqual(x.capabilities.automatic, { ...allThree, withdraw: true, reconcileWithdrawal: true });
  assert.equal(x.withdraw, true);
  assert.equal(x.reconcileWithdrawal, true);
  assert.equal(x.repost, false);

  const xhs = await registry.connection("xiaohongshu");
  assert.deepEqual(xhs.capabilities.manual, { publish: true, withdraw: false, recordPublication: true });
  assert.deepEqual(xhs.capabilities.automatic, { ...inactive, prepare: true });
  assert.equal(xhs.autofillAvailable, true);
  assert.equal(xhs.repost, false);
});

test("missing methods, absent configuration and adapter errors fail closed", async () => {
  const x = { browserConnection: () => ({ configured: true }) };
  const registry = createPublishingRegistry({ x, toutiao: fullAdapter });
  assert.deepEqual((await registry.connection("x")).capabilities.automatic, inactive);
  assert.deepEqual((await registry.connection()).capabilities.automatic, inactive);

  const missingXhsMethod = {
    browserConnection: () => ({ configured: true, autofillAvailable: true }),
  };
  const xhs = await createPublishingRegistry({ xiaohongshu: missingXhsMethod }).connection("xiaohongshu");
  assert.equal(xhs.autofillAvailable, false);
  assert.deepEqual(xhs.capabilities.automatic, inactive);
  assert.equal(xhs.capabilities.manual.publish, true);

  const broken = createPublishingRegistry({
    toutiao: false,
    x: { browserConnection() { throw Error("adapter dependency unavailable"); } },
  });
  await assert.rejects(broken.get(), /发布适配器不可用/);
  await assert.rejects(broken.connection("x"), /adapter dependency unavailable/);
});

test("workbench capabilities accept only the same local endpoints as the browser connectors", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-capabilities-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = createWorkbench({ root });
  const methods = ["connectOverCDP", "launch", "launchPersistentContext"];
  for (const method of methods) t.mock.method(chromium, method, unexpected);

  const endpoints = [
    ["toutiao", "TOUTIAO_CDP_ENDPOINT", "http://127.0.0.1:1"],
    ["x", "X_CDP_ENDPOINT", "ws://[::1]:1/devtools/browser/test"],
    ["xiaohongshu", "XHS_CDP_ENDPOINT", "https://localhost:1"],
  ];
  const envKeys = [...endpoints.map(([, key]) => key), "TOUTIAO_TEST_BROWSER", "ZZC_XHS_EGO_BIN", "ZZC_X_EGO_BIN"];
  const before = envKeys.map(key => [key, process.env[key]]);
  t.after(() => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const key of envKeys) delete process.env[key];
  process.env.ZZC_XHS_EGO_BIN = "off";
  process.env.ZZC_X_EGO_BIN = "off";
  const connection = (channel) => app.dispatch("browser_connection", { channel });

  for (const [channel, key, valid] of endpoints) {
    const absent = await connection(channel);
    assert.equal(absent.configured, false, channel);
    assert.deepEqual(absent.capabilities.automatic, inactive, channel);
    for (const invalid of [
      "not-a-url",
      "https://example.invalid",
      "ftp://127.0.0.1:1",
      "http://user:secret@127.0.0.1:1",
    ]) {
      process.env[key] = invalid;
      const state = await connection(channel);
      assert.equal(state.configured, false, channel);
      assert.deepEqual(state.capabilities.automatic, inactive, channel);
      assert.deepEqual(state.capabilities.manual, absent.capabilities.manual, channel);
    }

    process.env[key] = valid;
    const state = await connection(channel);
    assert.equal(state.configured, true, channel);
    if (channel === "xiaohongshu") {
      assert.equal(state.autofillAvailable, false);
      assert.deepEqual(state.capabilities.automatic, inactive);
    } else {
      assert.equal(state.capabilities.automatic.prepare, true, channel);
      assert.equal(state.capabilities.automatic.publish, true, channel);
    }
    delete process.env[key];
  }

  process.env.TOUTIAO_CDP_ENDPOINT = "http://localhost:1";
  assert.equal((await connection("x")).capabilities.automatic.prepare, true);
  process.env.X_CDP_ENDPOINT = "https://example.invalid";
  assert.deepEqual((await connection("x")).capabilities.automatic, inactive);
  assert.equal((await connection("toutiao")).capabilities.automatic.prepare, true);
  const localEgo = path.join(root, "ego-test");
  await fs.writeFile(localEgo, "#!/bin/sh\nexit 99\n", { mode: 0o700 });
  process.env.ZZC_XHS_EGO_BIN = localEgo;
  const ego = await connection("xiaohongshu");
  assert.equal(ego.configured, true);
  assert.equal(ego.autofillAvailable, true);
  assert.deepEqual(ego.capabilities.automatic, { ...inactive, prepare: true, publish:true });
  delete process.env.X_CDP_ENDPOINT;
  delete process.env.TOUTIAO_CDP_ENDPOINT;
  process.env.ZZC_X_EGO_BIN=localEgo;
  const xEgo=await connection("x");
  assert.equal(xEgo.configured,true);
  assert.equal(xEgo.transport,"ego");
  assert.deepEqual(xEgo.capabilities.automatic,{...inactive,prepare:true});
  assert.equal(xEgo.capabilities.manual.publish,true);
  for (const method of methods) assert.equal(chromium[method].mock.callCount(), 0);
});
