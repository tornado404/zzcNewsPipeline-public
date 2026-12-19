import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWorkbench } from "../src/api.mjs";

async function harness(t, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-flow-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, "source.docx");
  execFileSync("python3", [
    "-c",
    [
      "import sys,zipfile",
      'with zipfile.ZipFile(sys.argv[1],"w") as z:',
      ' z.writestr("word/document.xml",\'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>测试材料</w:t></w:r></w:p></w:body></w:document>\')',
    ].join("\n"),
    source,
  ]);
  const creative = {
    async createAngles({ text }) {
      assert.equal(text, "测试材料");
      return ["角度甲", "角度乙", "角度丙"];
    },
    async createDraft({ previous, instruction, angle }) {
      assert.equal(angle, "角度乙");
      return {
        title: previous ? "修改后的标题" : "初版标题",
        paragraphs: [instruction || "完整正文"],
        image: Buffer.from("fake-image"),
        imageType: "image/png",
      };
    },
  };
  const app = createWorkbench({ root, creative, ...overrides });
  const upload = await app.dispatch("upload", {
    filename: "来源.docx",
    base64: (await fs.readFile(source)).toString("base64"),
  });
  const id = upload.id;
  async function act(name, data = {}) {
    return app.dispatch(name, { id, ...data });
  }
  async function preview() {
    const choices = await act("angles");
    assert.equal(choices.angles.length, 3);
    return act("generate", { angleIndex: 1, style: "技术随笔" });
  }
  return { root, id, act, preview };
}

test("DOCX import, choose, revise, approve exact version and persist review receipt", async (t) => {
  let posts = 0;
  const publisher = {
    async publish({ version, title, onSubmitting }) {
      posts++;
      assert.equal(version, 2);
      assert.equal(title, "修改后的标题");
      await onSubmitting();
      return {
        status: "reviewing",
        message: "测试平台回执",
        platformId: "test-item",
      };
    },
  };
  const { root, id, act, preview } = await harness(t, { publisher });
  await assert.rejects(
    act("upload", { filename: "oops.docx", base64: "UEsAAA==" }),
    /DOCX/,
  );
  const v1 = await preview();
  assert.equal(v1.versions[0].title, "初版标题");
  assert.equal((await act("list")).lastStyle, "技术随笔");
  const v2 = await act("revise", { version: 1, instruction: "换一个标题" });
  assert.equal(v2.versions[1].title, "修改后的标题");
  assert.equal((await act("get")).versions[0].title, "初版标题");
  assert.match(
    (await act("image", { version: 2 })).dataUrl,
    /^data:image\/png;base64,/,
  );
  await assert.rejects(act("publish", { version: 1 }), /版本已变化/);
  const review = await act("publish", { version: 2 });
  assert.equal(review.status, "reviewing");
  assert.equal(review.receipt.version, 2);
  assert.equal(
    (await createWorkbench({ root }).dispatch("get", { id })).receipt
      .platformId,
    "test-item",
  );
  await assert.rejects(act("publish", { version: 2 }), /当前状态/);
  assert.equal(posts, 1);
});

test("a lost response after submit stays uncertain until explicitly reconciled", async (t) => {
  const publisher = {
    async publish({ onSubmitting }) {
      await onSubmitting();
      throw Error("超时");
    },
    async reconcile() {
      return { status: "reviewing", account: "验收账号", message: "已核实" };
    },
  };
  const { act, preview } = await harness(t, { publisher });
  await preview();
  assert.equal((await act("publish", { version: 1 })).status, "uncertain");
  await assert.rejects(act("publish", { version: 1 }), /当前状态/);
  assert.equal((await act("reconcile")).status, "reviewing");
});

test("parallel publish cannot submit twice and refresh sees the in-flight state", async (t) => {
  let enter, release;
  const entered = new Promise((r) => {
    enter = r;
  });
  const barrier = new Promise((r) => {
    release = r;
  });
  const publisher = {
    async publish({ onSubmitting }) {
      await onSubmitting();
      enter();
      await barrier;
      return { status: "needs_attention", message: "核对中" };
    },
  };
  const { act, preview } = await harness(t, { publisher });
  await preview();
  const first = act("publish", { version: 1 });
  try {
    await entered;
    assert.equal((await act("get")).status, "submitting");
    await assert.rejects(act("publish", { version: 1 }), /正在运行/);
  } finally {
    release();
  }
  assert.equal((await first).status, "uncertain");
});

test("restart after irreversible checkpoint opens reconciliation only", async (t) => {
  const { root, id, act, preview } = await harness(t);
  await preview();
  const file = path.join(root, "articles", id, "article.json");
  const article = JSON.parse(await fs.readFile(file));
  article.status = "submitting";
  await fs.writeFile(file, JSON.stringify(article));
  assert.equal((await act("get")).status, "uncertain");
  await assert.rejects(act("publish", { version: 1 }), /当前状态/);
});

test("can compare v3 to v1 and retrieve every saved Markdown preview", async (t) => {
  const { act, preview } = await harness(t);
  await preview();
  await act("revise", { version: 1, instruction: "## 第二版" });
  await act("revise", { version: 2, instruction: "**第三版**" });
  const saved = await act("get");
  assert.deepEqual(saved.versions.map((v) => v.version), [1, 2, 3]);
  assert.match(saved.versions[1].bodyHtml, /<h2>第二版<\/h2>/);
  assert.match(saved.versions[2].bodyHtml, /<strong>第三版<\/strong>/);
  const result = await act("compare", { base: 1, version: 3 });
  assert.equal(result.titleChanged, true);
  assert.equal(result.imageChanged, false);
  assert.deepEqual(result.changes.map((c) => c.kind), ["removed", "added"]);
  await assert.rejects(act("compare", { base: 3, version: 1 }), /有效版本/);
});

const xReceipt = { account: "@owner", platformId: "1234", draftId: "4321",
  url: "https://x.com/i/article/1234", version: 1 };
const confirmedWithdrawal = { version: 1, platformId: "1234", account: "@owner", confirm: true };

async function publishedFixture(flow, channel, receipt, fields = {}) {
  const file = path.join(flow.root, "articles", flow.id, "article.json");
  const article = JSON.parse(await fs.readFile(file));
  await fs.writeFile(file, JSON.stringify({ ...article, channel, status: "published", receipt, ...fields }));
}

test("all Toutiao receipts are manual-only, including a legacy/tampered identity and injected browser methods", async (t) => {
  let calls = 0;
  const adapter = { withdraw() { calls++; }, reconcileWithdrawal() { calls++; } };
  const flow = await harness(t, { publisher: adapter });
  await flow.preview();
  const { act } = flow;
  for (const platformId of [undefined, "1234"]) {
    await publishedFixture(flow, "toutiao", { ...xReceipt, platformId, account: "same display name",
      url: "https://www.toutiao.com/article/1234/" });
    assert.equal((await act("get")).withdrawalEligible, false);
    await assert.rejects(act("withdraw", { ...confirmedWithdrawal, account: "same display name" }), /手动撤回/);
    await assert.rejects(act("reconcile_withdrawal"), /手动撤回/);
  }
  const capabilities = await act("browser_connection");
  assert.equal(capabilities.withdraw, false);
  assert.equal(capabilities.reconcileWithdrawal, false);
  assert.equal(calls, 0);
});

test("existing repost stays restricted to already withdrawn Toutiao", async (t) => {
  let calls = 0;
  const publisher = { async repost() { calls++; return { status: "reviewing", platformId: "new" }; } };
  const flow = await harness(t, { publisher });
  await flow.preview();
  const payload = { version: 1, platformId: "1234", confirm: true };
  await publishedFixture(flow, "x", xReceipt, { status: "withdrawn" });
  await assert.rejects(flow.act("repost", payload), /仅适用于头条/);
  await publishedFixture(flow, "toutiao", xReceipt);
  await assert.rejects(flow.act("repost", payload), /当前状态/);
  assert.equal(calls, 0);
  await publishedFixture(flow, "toutiao", xReceipt, { status: "withdrawn" });
  assert.equal((await flow.act("repost", payload)).receipt.platformId, "new");
  assert.equal(calls, 1);
});

test("X /status/ receipts stay manual, even when the work has an embedded article", async (t) => {
  let calls = 0;
  const xPublisher = { withdraw() { calls++; }, reconcileWithdrawal() { calls++; } };
  const flow = await harness(t, { xPublisher });
  await flow.preview();
  const { act } = flow;
  for (const url of ["https://x.com/owner/status/1234", "https://x.com/other/article/1234",
    "https://x.com/owner/article/9999", "https://other.example/i/article/1234"]) {
    await publishedFixture(flow, "x", { ...xReceipt, url });
    assert.equal((await act("get")).withdrawalEligible, false);
    await assert.rejects(act("withdraw", confirmedWithdrawal), /手动操作/);
    await assert.rejects(act("reconcile_withdrawal"), /手动操作/);
  }
  assert.equal(calls, 0);
});

test("a proved X cancellation before Confirm preserves the published state and requires fresh confirmation", async (t) => {
  let attempts = 0;
  const result = "not_dispatched";
  let confirmAttempted = false;
  const xPublisher = {
    async withdraw({ platformId, account, onAction }) {
      attempts++;
      await onAction("edit");
      if (confirmAttempted) await onAction("confirm");
      return { status: result, platformId, account };
    },
    async reconcileWithdrawal() { return { status: "uncertain" }; },
  };
  const flow = await harness(t, { xPublisher });
  await flow.preview();
  const { act } = flow;
  await publishedFixture(flow, "x", xReceipt);
  assert.equal((await act("get")).withdrawalEligible, true);
  await assert.rejects(act("withdraw", { ...confirmedWithdrawal, account: "@wrong" }), /明确确认/);
  await assert.rejects(act("withdraw", { ...confirmedWithdrawal, confirm: false }), /明确确认/);
  const canceled = await act("withdraw", confirmedWithdrawal);
  assert.equal(canceled.status, "published");
  assert.equal(canceled.pendingPublicationAction, undefined);
  assert.equal(canceled.withdrawalPhase, undefined);
  assert.equal(attempts, 1);
  await assert.rejects(act("withdraw", { ...confirmedWithdrawal, confirm: false }), /明确确认/);
  confirmAttempted = true;
  const uncertain = await act("withdraw", confirmedWithdrawal);
  assert.equal(uncertain.status, "uncertain");
  assert.equal(uncertain.withdrawalPhase, "confirm");
  assert.equal((await act("reconcile_withdrawal")).status, "uncertain");
  await assert.rejects(act("withdraw", confirmedWithdrawal), /当前状态/);
  assert.equal(attempts, 2);
});

test("ambiguous X withdrawal and a failed final write can only be reconciled, without another mutation", async (t) => {
  let mutationCount = 0;
  let finalWriteFails = false;
  let outcome = "unknown";
  const xPublisher = {
    async withdraw({account,platformId,onAction}) {
      await onAction("edit");
      await onAction("confirm");
      const stored = await act("get");
      assert.equal(stored.status, "uncertain");
      assert.equal(stored.pendingPublicationAction, "withdraw");
      assert.equal(stored.withdrawalPhase, "confirm");
      mutationCount++;
      outcome = "withdrawn";
      finalWriteFails = true;
      return {status:outcome,account,platformId};
    },
    async reconcileWithdrawal({account,platformId}) {
      return {status:outcome,account,platformId};
    },
  };
  const flow = await harness(t, { xPublisher });
  await flow.preview();
  const {act,root,id} = flow;
  await publishedFixture(flow, "x", xReceipt);
  const rename = fs.rename;
  t.mock.method(fs,"rename",async (src,dst) => {
    if (finalWriteFails && dst === path.join(root,"articles",id,"article.json")) throw Error("simulated end-of-write failure");
    return rename(src,dst);
  });
  await assert.rejects(act("withdraw",confirmedWithdrawal), /平台状态已核实.*未能写入工作台/);
  finalWriteFails = false;
  await assert.rejects(act("withdraw",confirmedWithdrawal), /当前状态/);
  await assert.rejects(act("reconcile"), /不能用发布核对/);
  outcome = "unknown";
  assert.equal((await act("reconcile_withdrawal")).status,"uncertain");
  outcome = "withdrawn";
  const done = await act("reconcile_withdrawal");
  assert.equal(done.status,"withdrawn");
  assert.equal(done.pendingPublicationAction,undefined);
  assert.equal(done.withdrawalPhase,undefined);
  assert.equal(mutationCount,1);
});

test("a transport replay of a failed revision cannot restart the model", async (t) => {
  let calls = 0;
  const creative = {
    async createAngles() { return ["角度甲", "角度乙", "角度丙"]; },
    async createDraft({ previous }) {
      if (previous) {
        calls++;
        if (calls === 1) throw Error("临时模型故障");
      }
      return { title: "标题", paragraphs: ["正文"], image: Buffer.from("fake"), imageType: "image/png" };
    },
  };
  const { root, id, act, preview } = await harness(t, { creative });
  await preview();
  const request = { version: 1, instruction: "修改正文", requestId: "7c660148-718c-4e5b-9a40-c77e9ba6e07b" };
  const first = await act("revise", request);
  assert.match(first.error, /临时模型故障/);
  assert.equal(first.versions.length, 1);
  assert.equal(first.revisionRequests, undefined);
  const restarted = createWorkbench({ root, creative });
  const same = await restarted.dispatch("revise", { id, ...request });
  assert.match(same.error, /临时模型故障/);
  assert.equal(calls, 1);
  const next = { ...request, requestId: "7c660148-718c-4e5b-9a40-c77e9ba6e07c" };
  assert.equal((await act("revise", next)).versions.length, 2);
  assert.equal((await act("revise", next)).versions.length, 2);
  assert.equal(calls, 2);
});
