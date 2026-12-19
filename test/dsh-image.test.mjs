import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { imageRoute, generateImage } from "../src/dsh-image.mjs";
import { agentImage } from "../src/agent-image.mjs";

const model = "codex/gpt-6-luna";
const route = {
  url: "http://127.0.0.1:3425/v1/responses",
  model,
  key: "test-key",
};

test("image route requires the selected local profile and leaves explicit agent tools alone", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-route-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const env = { DSH_HOME: home, ZZC_IMAGE_MODEL: model };
  const dir = path.join(home, "profiles", "writer");
  await fs.mkdir(dir, { recursive: true });
  const configure = (baseURL) =>
    fs.writeFile(
      path.join(dir, "cordis.patch.yml"),
      JSON.stringify([
        {
          id: "llm-pi-ai",
          config: {
            providers: {
              "magpie-responses": {
                api: "openai-responses",
                apiKeyEnv: "MAGPIE_GATEWAY_KEY",
                baseURL,
                models: [{ id: model }],
              },
            },
          },
        },
      ]),
    );
  await configure("http://127.0.0.1:3425/v1");
  await assert.rejects(imageRoute("writer", env), /凭据/);
  await fs.writeFile(path.join(home, ".env"), "MAGPIE_GATEWAY_KEY=test-key\n");
  assert.deepEqual(await imageRoute("writer", env), route);
  assert.equal(
    await imageRoute("writer", { ...env, ZZC_IMAGE_TOOL: "existing" }),
    null,
  );
  assert.equal(
    await imageRoute("writer", { ...env, ZZC_IMAGE_MODEL: "" }),
    null,
  );
  await assert.rejects(
    imageRoute("writer", { ...env, ZZC_IMAGE_MODEL: "other" }),
    /生图模型/,
  );
  await configure("https://example.org/v1");
  await assert.rejects(imageRoute("writer", env), /本机/);
});

function stream(...events) {
  const data = events
    .map((event) => "data: " + JSON.stringify(event) + "\r\n\r\n")
    .join("");
  const bytes = new TextEncoder().encode(data);
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 13)
          controller.enqueue(bytes.slice(i, i + 13));
        controller.close();
      },
    }),
  );
}
const complete = (item) => ({
  type: "response.completed",
  response: { output: [item] },
});
const image = PNG.sync.write(new PNG({ width: 50, height: 20 }));
const item = {
  type: "image_generation_call",
  result: image.toString("base64"),
};

test("accept final image item when Magpie omits it from the completed summary", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    stream(
      { type: "response.output_item.done", item },
      { type: "response.completed", response: { output: [] } },
    ),
  );
  assert.deepEqual(await generateImage(route, "A wave", true), image);
});

test("generate, decode and inspect the actual cover, refusing non-English lettering", async (t) => {
  let imageText = "";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, route.url);
    assert.equal(init.redirect, "error");
    const body = JSON.parse(init.body);
    assert.equal(body.model, model);
    calls.push(body);
    if (body.tools) return stream({ type: "response.created" }, complete(item));
    return stream(
      complete({
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify({ imageText }) }],
      }),
    );
  });
  const run = () =>
    agentImage(assert.fail, "A highlighted film frame", "x", route);
  const cover = await run();
  assert.deepEqual(cover.image, image);
  assert.equal(cover.imageText, "");
  assert.equal(calls[0].tool_choice.type, "image_generation");
  assert.match(calls[0].input[0].content[0].text, /5:2.*highlighted/);
  assert.equal(
    calls[1].input[0].content[0].image_url,
    "data:image/png;base64," + item.result,
  );
  assert.equal(calls[1].tools, undefined);
  imageText = "中文";
  await assert.rejects(run(), /英文/);
});

test("stop on failed or truncated image calls, without leaking response details", async (t) => {
  const events = [
    stream(
      { type: "response.output_item.done", item },
      { type: "response.failed" },
    ),
    stream({ type: "response.created" }),
    stream(complete({ type: "message" })),
    new Response("private", { status: 429 }),
  ];
  t.mock.method(globalThis, "fetch", async () => events.shift());
  for (const pattern of [/未完成/, /中断/, /生图结果/, /HTTP 429/])
    await assert.rejects(generateImage(route, "A film strip", true), pattern);
});
