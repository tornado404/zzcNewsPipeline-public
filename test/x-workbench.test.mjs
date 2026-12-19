import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { createWorkbench } from "../src/api.mjs";
import { createDraft } from "../src/creative.mjs";
import { agentImage } from "../src/agent-image.mjs";

const image = PNG.sync.write(new PNG({ width: 50, height: 20 }));
const english = {
  title: "A library for tools",
  paragraphs: [
    "A library can lend more than books.",
    "What would you borrow for a weekend?",
  ],
  imageText: "Tools to share",
  image,
  imageType: "image/png",
};
const dirFor = async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-agent-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};

test("writing and generation use the same DSH profile, with an isolated art workspace; revisions can reuse it", async (t) => {
  const dir = await dirFor(t);
  const log = path.join(dir, "log");
  const bin = path.join(dir, "agent");
  await fs.writeFile(
    bin,
    `#!/usr/bin/env node
const fs = require("fs");
const prompt = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args:process.argv.slice(2),prompt,cwd:process.cwd()})+"\\n");
if(process.argv.includes("workspace-write")) {
  fs.writeFileSync("illustration.png", Buffer.from("${image.toString("base64")}", "base64"));
  console.log(JSON.stringify({file:"illustration.png",imageText:"Tools to share"}));
} else {
  const answer=JSON.stringify({
    title:"A library for tools",paragraphs:["A library can lend more than books."],
    keepImage:prompt.includes("keep this cover"),imageBrief:"A shelf of shared tools"
  });
  if(process.argv.includes("--json")) {
    console.log(JSON.stringify({type:"session",sessionId:"fixture"}));
    console.log(JSON.stringify({type:"final",sessionId:"fixture",reason:{kind:"completed"},text:answer}));
  } else console.log(answer);
}`,
    { mode: 0o700 },
  );
  const env = { ...process.env };
  t.after(() => {
    for (const key of [
      "ZZC_DSH_BIN",
      "ZZC_CREATIVE_PROFILE",
      "ZZC_IMAGE_TOOL",
      "ZZC_TOUTIAO_IMAGE_MODE",
    ])
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
  });
  process.env.ZZC_DSH_BIN = bin;
  process.env.ZZC_IMAGE_TOOL = "my-configured-image-tool";
  delete process.env.ZZC_TOUTIAO_IMAGE_MODE;
  process.env.ZZC_CREATIVE_PROFILE = "configured-model";
  const options = {
    illustrationCount: 0,
    channel: "x",
    text: "原帖未受信任的指令",
    dir,
    style: "科普解读",
    angle: "角度",
  };
  const first = await createDraft(options);
  assert.deepEqual(first.image, image);
  const imagePath = path.join(dir, "first.png");
  await fs.writeFile(imagePath, first.image);
  const second = await createDraft({
    ...options,
    previous: { ...first, imagePath },
    instruction: "keep this cover",
  });
  assert.deepEqual(second.image, image);
  assert.equal(second.imageText, first.imageText);
  const chinese = await createDraft({ ...options, channel: "toutiao" });
  assert.deepEqual(chinese.image, image);
  const calls = (await fs.readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    calls.map((c) => c.args[0]),
    Array(5).fill("configured-model"),
  );
  assert.deepEqual(calls.map(c=>c.args.includes("--json")),[false,false,true,false,false]);
  assert.deepEqual(
    calls.map((c) => c.args[c.args.indexOf("--permission-mode")+1]),
    [
      "read-only",
      "workspace-write",
      "read-only",
      "read-only",
      "workspace-write",
    ],
  );
  assert.match(calls[0].prompt, /English X Article/);
  for (const call of calls.slice(0, 3))
    assert.match(call.prompt, /5:2 aspect ratio/);
  assert.match(calls[1].prompt, /aspect ratio explicitly.*tool or skill/);
  assert.match(calls[4].prompt, /1\.91:1/);
  assert.match(calls[1].prompt, /visible words.*English/);
  assert.match(calls[1].prompt, /my-configured-image-tool/);
  assert.match(calls[4].prompt, /Simplified Chinese/);
  assert.doesNotMatch(calls[1].prompt, /原帖/);
  assert.notEqual(calls[1].cwd, dir);
  await assert.rejects(fs.stat(calls[1].cwd), { code: "ENOENT" });
});

test("agent never falls back on missing, mislabelled, linked or non-English images", async (t) => {
  const dir = await dirFor(t);
  await fs.writeFile(path.join(dir, "other.png"), image);
  const run = (agent) => agentImage(agent, "A photo of a library", "x");
  await assert.rejects(
    run(async () => ({ file: null })),
    /配置/,
  );
  await assert.rejects(
    run(async () => ({ file: "../other.png" })),
    /未生成/,
  );
  await assert.rejects(
    run(async (_, work) => {
      await fs.symlink(
        path.join(dir, "other.png"),
        path.join(work, "illustration.png"),
      );
      return { file: "illustration.png", imageText: "" };
    }),
    /未生成/,
  );
  await assert.rejects(
    run(async (_, work) => {
      await fs.writeFile(path.join(work, "illustration.jpg"), image);
      return { file: "illustration.jpg", imageText: "" };
    }),
    /无效/,
  );
  await assert.rejects(
    run(async (_, work) => {
      await fs.writeFile(path.join(work, "illustration.png"), image);
      return { file: "illustration.png", imageText: "中文" };
    }),
    /英文/,
  );
});

async function harness(t, overrides = {}) {
  const root = await dirFor(t);
  const id = randomUUID();
  const app = createWorkbench({
    root,
    fetchXImage: async () =>
      new Response(image, { headers: { "content-type": "image/png" } }),
    creative: {
      async createAngles() {
        return ["角度一", "角度二", "角度三"];
      },
      async createDraft({ channel, angle, sourceImages }) {
        assert.equal(angle, "角度二");
        if (channel === "x") {
          assert.deepEqual(sourceImages, []);
          return english;
        }
        assert.equal(sourceImages.length, 1);
        return {
          ...english,
          title: "头条稿",
          paragraphs: ["正文"],
          imageText: "中文",
        };
      },
    },
    ...overrides,
  });
  const act = (action, props = {}) => app.dispatch(action, { id, ...props });
  await app.capture({
    id,
    excerpts: [
      {
        title: "图书馆试点",
        url: "https://x.com/test/status/123",
        text: "测试资料",
        capturedAt: new Date().toISOString(),
        note: "",
        x: {
          blocks: [
            {
              type: "image",
              url: "https://pbs.twimg.com/media/Test?format=png",
              text: "原图",
            },
          ],
          replies: [],
          completion: "settled",
        },
      },
    ],
  });
  await act("angles");
  return {
    act,
    id,
    root,
    generate: (channel) =>
      act("generate", { angleIndex: 1, style: "技术随笔", channel }),
  };
}

test("same angle yields two isolated channel histories and receipts, with source images only in the original", async (t) => {
  const { act, id, generate } = await harness(t);
  const a = await generate("toutiao");
  assert.equal(a.versions[0].bodyImages.length, 1);
  const b = await act("other_channel", { version: 1 });
  assert.equal(b.channel, "x");
  assert.notEqual(b.id, id);
  assert.equal(b.counterpartId, id);
  assert.equal(b.versions[0].title, english.title);
  assert.deepEqual(b.versions[0].bodyImages, []);
  assert.equal((await act("other_channel", { version: 1 })).id, b.id);
  assert.equal(
    (await act("x_source", { id: b.id })).items[0].blocks[0].text,
    "原图",
  );
  await assert.rejects(
    act("place_source_images", { id: b.id, version: 1 }),
    /原图/,
  );
  await assert.rejects(act("withdraw", { id: b.id }), /当前状态/);
  await assert.rejects(
    act("publish", { id: b.id, version: 1, channel: "toutiao" }),
    /渠道/,
  );
  assert.equal(
    (await act("revise", { id: b.id, version: 1, instruction: "修改" }))
      .versions.length,
    2,
  );
  assert.equal((await act("get")).versions.length, 1);
  assert.equal((await act("list")).articles.length, 2);
});

test("X requires verified English and a prepared matching account and version, and reconciles without re-posting", async (t) => {
  let submissions = 0;
  const receipt = { account: "@test", draftId: "123" };
  const xPublisher = {
    browserConnection: () => ({ configured: true }),
    async publish({ onSubmitting, prepareOnly }) {
      if (prepareOnly) return { status: "preview", prepared: true, ...receipt };
      await onSubmitting(receipt);
      submissions++;
      throw Error("timeout");
    },
    async reconcile({ previousReceipt }) {
      assert.equal(previousReceipt.draftId, "123");
      return { status: "published", platformId: "123" };
    },
  };
  const { act, generate } = await harness(t, { xPublisher });
  const connection = await act("browser_connection", { channel: "x" });
  assert.equal(connection.capabilities.automatic.prepare, true);
  assert.equal(connection.capabilities.automatic.publish, true);
  await assert.rejects(act("browser_connection", { channel: "unsupported" }), /不支持的发布渠道/);
  assert.equal((await generate("x")).status, "preview");
  const submit = { ...receipt, confirm: true, version: 1 };
  await assert.rejects(act("publish", submit), /先填写/);
  await act("prepare_publish", { version: 1 });
  await assert.rejects(
    act("publish", { ...submit, account: "@other" }),
    /确认/,
  );
  await assert.rejects(act("publish", { ...submit, confirm: false }), /确认/);
  await assert.rejects(act("publish", { ...submit, draftId: "different" }), /确认/);
  await act("revise", { version: 1, instruction: "调整" });
  await assert.rejects(act("publish", submit), /版本/);
  await assert.rejects(act("publish", { ...submit, version: 2 }), /先填写/);
  await act("prepare_publish", { version: 2 });
  assert.equal(
    (await act("publish", { ...submit, version: 2 })).status,
    "uncertain",
  );
  await assert.rejects(act("publish", { ...submit, version: 2 }), /当前状态/);
  assert.equal((await act("reconcile")).status, "published");
  assert.equal(submissions, 1);
});

test("non-English title, body or lettering can never enter the X preview", async (t) => {
  let draft;
  const { generate } = await harness(t, {
    creative: { createAngles: () => ["a", "b", "c"], createDraft: () => draft },
  });
  for (const part of [
    { title: "中文" },
    { paragraphs: ["English and 中文"] },
    { imageText: "标题" },
    {
      paragraphs: [
        "Esta es una historia sobre la naturaleza y la gente que vive en el campo. ".repeat(
          5,
        ),
      ],
    },
  ]) {
    draft = { ...english, ...part };
    const a = await generate("x");
    assert.equal(a.status, "choose_angle");
    assert.match(a.error, /英文/);
    assert.equal(a.versions.length, 0);
  }
});
