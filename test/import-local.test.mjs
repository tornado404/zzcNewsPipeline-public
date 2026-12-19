import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

test("import preserves article versions and agent routes without copying sessions or overwriting data", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-import-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const source = path.join(temp, "legacy");
  const target = path.join(temp, "dsh", "zzc-news");
  const article = path.join("articles", "11111111-1111-4111-8111-111111111111");
  const route = { angles: { profile: "headless", provider: "fixture", model: "mock", protocol: "openai-responses" } };
  const create = () => execFileSync(process.execPath, ["scripts/import-local.mjs", source],
    { env: { DSH_HOME: path.dirname(target) }, stdio: "pipe" });
  await fs.mkdir(path.join(source, article, "v1"), { recursive: true });
  await fs.writeFile(path.join(source, article, "article.json"), '{"status":"preview"}');
  await fs.writeFile(path.join(source, article, "v1/article.md"), "原稿");
  await fs.writeFile(path.join(source, "text-agents.json"), JSON.stringify(route));
  await fs.writeFile(path.join(source, ".env"), "ZZC_TEST=fixture");
  for (const name of [".work-draft", "article.lock", "write.tmp", "request.capture"])
    await fs.symlink(path.join(source, ".env"), path.join(source, article, name));
  await fs.mkdir(path.join(source, article, "v1/.work-scratch"));
  await fs.symlink("missing", path.join(source, article, "v1/.work-scratch/unresolved"));
  await fs.writeFile(path.join(source, article, "v1/preview.tmp"), "partial");
  create();
  assert.deepEqual((await fs.readdir(target)).sort(), ["articles", "text-agents.json"]);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(target, "text-agents.json"))), route);
  assert.deepEqual((await fs.readdir(path.join(target, article))).sort(), ["article.json", "v1"]);
  assert.deepEqual(await fs.readdir(path.join(target, article, "v1")), ["article.md"]);
  assert.throws(create, /目标目录已存在/);
  assert.equal(await fs.readFile(path.join(target, article, "v1/article.md"), "utf8"), "原稿");
});

for (const component of ["articles", "article directory", "article.json"]) {
  test("import rejects a symlink at " + component + " atomically and allows retry", async t => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-link-"));
    t.after(() => fs.rm(temp, { recursive: true, force: true }));
    const source = path.join(temp, "legacy");
    const target = path.join(temp, "dest");
    const articles = path.join(source, "articles");
    const id = "22222222-2222-4222-8222-222222222222";
    const article = path.join(articles, id);
    const metadata = path.join(article, "article.json");
    const json = JSON.stringify({ status: "preview", id });
    const entry = { articles, "article directory": article, "article.json": metadata }[component];
    const original = path.join(temp, "actual");
    const run = () => execFileSync(process.execPath, ["scripts/import-local.mjs", source],
      { env: { ZZC_DATA_DIR: target }, stdio: "pipe" });
    await fs.mkdir(article, { recursive: true });
    await fs.writeFile(metadata, json);
    await fs.rename(entry, original);
    await fs.symlink(original, entry);
    assert.throws(run, /符号链接/);
    await assert.rejects(fs.lstat(target), { code: "ENOENT" });
    assert.ok(!(await fs.readdir(temp)).some(name => name.startsWith(".news-import-")));
    assert.equal(await fs.readlink(entry), original);
    assert.equal(await fs.readFile(metadata, "utf8"), json);
    await fs.unlink(entry);
    await fs.rename(original, entry);
    run();
    assert.equal(await fs.readFile(path.join(target, "articles", id, "article.json"), "utf8"), json);
  });
}

for (const file of ["v1-abcdef12/article.md", "v1-abcdef12/illustration.png", "source-assets/original.jpg", "text-agents.json"]) {
  test("a persistent link at " + file + " aborts the whole batch and can be repaired", async t => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-nested-link-"));
    t.after(() => fs.rm(temp, { recursive: true, force: true }));
    const source = path.join(temp, "legacy");
    const target = path.join(temp, "dest");
    const good = "articles/11111111-1111-4111-8111-111111111111";
    const second = "articles/22222222-2222-4222-8222-222222222222";
    const relative = file === "text-agents.json" ? file : path.join(second, file);
    const link = path.join(source, relative);
    const external = path.join(temp, "original");
    const run = () => execFileSync(process.execPath, ["scripts/import-local.mjs", source],
      { env: { ZZC_DATA_DIR: target }, stdio: "pipe" });
    for (const article of [good, second]) {
      await fs.mkdir(path.join(source, article, "v1-abcdef12"), { recursive: true });
      await fs.writeFile(path.join(source, article, "article.json"), '{"status":"preview"}');
    }
    await fs.writeFile(path.join(source, good, "v1-abcdef12/article.md"), "保留原稿");
    await fs.mkdir(path.dirname(link), { recursive: true });
    const bytes = Buffer.from(file.endsWith(".json") ? "{}" : "fixture");
    await fs.writeFile(external, bytes);
    await fs.symlink(external, link);
    assert.throws(run, /符号链接/);
    await assert.rejects(fs.lstat(target), { code: "ENOENT" });
    assert.deepEqual((await fs.readdir(temp)).sort(), ["legacy", "original"]);
    assert.equal(await fs.readlink(link), external);
    assert.deepEqual(await fs.readFile(external), bytes);
    assert.equal(await fs.readFile(path.join(source, good, "v1-abcdef12/article.md"), "utf8"), "保留原稿");
    await fs.unlink(link);
    await fs.copyFile(external, link);
    run();
    assert.deepEqual(await fs.readFile(path.join(target, relative)), bytes);
    assert.equal(await fs.readFile(path.join(target, good, "v1-abcdef12/article.md"), "utf8"), "保留原稿");
  });
}

test("import preserves Xiaohongshu links marked as manually published and unverified", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-import-xhs-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const source = path.join(temp, "legacy");
  const target = path.join(temp, "dest");
  const articlePath = "articles/11111111-1111-4111-8111-111111111111";
  const article = {
    status: "submitted_manually",
    channel: "xiaohongshu",
    receipt: { version: 1, url: "https://www.xiaohongshu.com/explore/abcdef1234567890abcdef12" },
  };
  await fs.mkdir(path.join(source, articlePath), { recursive: true });
  await fs.writeFile(path.join(source, articlePath, "article.json"), JSON.stringify(article));
  execFileSync(process.execPath, ["scripts/import-local.mjs", source],
    { env: { ZZC_DATA_DIR: target }, stdio: "pipe" });
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(target, articlePath, "article.json"), "utf8")), article);
});
