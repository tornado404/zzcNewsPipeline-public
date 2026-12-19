import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataRoot } from "../src/paths.mjs";

const source = path.resolve(process.argv[2] || fileURLToPath(new URL("../.local/", import.meta.url)));
const target = dataRoot();
const parent = path.dirname(target);
if (path.resolve(source) === target) throw Error("已经在使用原数据目录");
const temporary = name => /^(\.work-|.*\.lock$|.*\.tmp$|.*\.capture$)/.test(name);
function rejectLink(file, stat) {
  if (stat.isSymbolicLink())
    throw Error("稿件路径包含符号链接，请恢复原文件后重试：" + (path.relative(source, file) || "."));
}

async function requireEntry(file, directory) {
  const stat = await fs.lstat(file);
  rejectLink(file, stat);
  if (directory ? !stat.isDirectory() : !stat.isFile()) throw Error("稿件目录或元数据类型不正确");
}

await requireEntry(source, true);
await fs.mkdir(parent, { recursive: true, mode: 0o700 });
const stage = await fs.mkdtemp(path.join(parent, ".news-import-"));
try {
  // Copy only durable user content. Never follow symlinks or copy a live job.
  const articles = path.join(source, "articles");
  await requireEntry(articles, true);
  const ids = [];
  for (const entry of await fs.readdir(articles, { withFileTypes: true })) {
    if (temporary(entry.name)) continue;
    rejectLink(path.join(articles, entry.name), entry);
    if (/^[a-f0-9-]{36}$/i.test(entry.name)) ids.push(entry.name);
  }
  for (const id of ids) {
    const dir = path.join(articles, id);
    const metadata = path.join(dir, "article.json");
    await requireEntry(dir, true);
    await requireEntry(metadata, false);
    const { status } = JSON.parse(await fs.readFile(metadata));
    if (!["uploaded", "choose_angle", "preview", "reviewing", "published", "submitted_manually", "withdrawn",
      "needs_attention", "needs_login", "uncertain"].includes(status))
      throw Error("请等待工作台任务结束再导入");
    const copy = path.join(stage, "articles", id);
    await fs.cp(dir, copy, {
      recursive: true,
      filter: async file => {
        if (temporary(path.basename(file))) return false;
        rejectLink(file, await fs.lstat(file));
        return true;
      },
    });
    await requireEntry(path.join(copy, "article.json"), false);
  }
  for (const name of ["style.json", "image-model", "text-agents.json"]) {
    const file = path.join(source, name);
    const stat = await fs.lstat(file).catch(e => { if (e.code !== "ENOENT") throw e; });
    if (!stat) continue;
    rejectLink(file, stat);
    if (stat.isFile()) await fs.copyFile(file, path.join(stage, name));
  }
  // rename will also refuse to replace a directory populated during the copy.
  if (await fs.lstat(target).catch(e => { if (e.code !== "ENOENT") throw e; }))
    throw Error("目标目录已存在，未覆盖任何文件");
  await fs.rename(stage, target);
  console.log("已复制", ids.length, "篇稿件到", target);
} finally {
  await fs.rm(stage, { recursive: true, force: true });
}
