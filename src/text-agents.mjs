import { execFile } from "node:child_process";
import { parseEnv, promisify } from "node:util";
import { parse } from "yaml";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { dshHome } from "./paths.mjs";

const exec = promisify(execFile);
export const actions = ["default", "angles", "generate", "revise"];
export const defaultProfile = () => process.env.ZZC_CREATIVE_PROFILE || "headless";
const endpoints = {
  "openai-completions": "chat/completions",
  "openai-responses": "responses",
  "anthropic-messages": "v1/messages",
};
const validProfile = name => typeof name === "string" && /^[\w][\w.-]{0,99}$/.test(name);

export async function profiles() {
  const entries = await readdir(path.join(dshHome(), "profiles"), { withFileTypes: true }).catch(e => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  return [...new Set([defaultProfile(), ...entries.filter(e => e.isDirectory() && validProfile(e.name)).map(e => e.name)])];
}

async function readProfile(profile) {
  if (!validProfile(profile)) throw Error("无效的 DSH profile");
  try {
    const { stdout } = await exec(process.env.ZZC_DSH_BIN || "dsh", ["--profile", profile, "--dump-config"], { timeout: 15000 });
    const entries = parse(stdout, { logLevel: "silent" });
    if (!entries.some(e => e.id === "headless-runner" && e.disabled !== true))
      throw Error("该 profile 不支持 headless 任务");
    const config = id => entries.find(e => e.id === id && e.disabled !== true)?.config;
    return { providers: config("llm-pi-ai")?.providers || {}, selected: config("agent-default-model") || {} };
  } catch (error) {
    if (error.message === "该 profile 不支持 headless 任务") throw error;
    throw Error("无法读取 DSH profile");
  }
}

export async function catalog(profile = defaultProfile()) {
  const { providers, selected } = await readProfile(profile);
  const routes = [];
  for (const [provider, p] of Object.entries(providers)) {
    if (!Object.hasOwn(endpoints, p.api)) continue;
    for (const { id: model } of p.models || []) routes.push({ profile, provider, model, protocol: p.api });
  }
  const active = routes.find(r => r.provider === selected.provider && r.model === selected.model);
  return { routes, active: active || { profile, provider: selected.provider, model: selected.model, protocol: "DSH 原生" } };
}

function checkProtocol(value, protocol) {
  if (value.protocol !== protocol) throw Error("模型协议已变更，请重新选择并保存绑定");
}

export async function validateRoute(value) {
  const result = await catalog(value?.profile);
  const route = result.routes.find(r => r.provider === value?.provider && r.model === value?.model);
  if (!route) throw Error("该 profile 未配置所选 provider 和模型");
  checkProtocol(value, route.protocol);
  return route;
}

// Connection checks use one fixed text request. The normal writer runs inside DSH.
export async function probe(value) {
  const { providers } = await readProfile(value?.profile);
  const p = Object.hasOwn(providers, value.provider) && providers[value.provider];
  if (!p || !Object.hasOwn(endpoints, p.api) || !p.models?.some(m => m.id === value.model))
    throw Error("模型路由不可用");
  checkProtocol(value, p.api);
  if (!URL.canParse(p.baseURL)) throw Error("模型 Base URL 无效");
  const url = new URL(p.baseURL);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))))
    throw Error("模型 Base URL 无效");
  let key = process.env[p.apiKeyEnv];
  if (!key && p.apiKeyEnv) {
    const file = await readFile(path.join(dshHome(), ".env"), "utf8").catch(e => {
      if (e.code === "ENOENT") return "";
      throw Error("无法读取凭据引用");
    });
    key = parseEnv(file)[p.apiKeyEnv];
  }
  if (!key) throw Error("缺少宿主 apiKeyEnv 凭据引用");
  const anthropic = p.api === "anthropic-messages";
  const responses = p.api === "openai-responses";
  const prompt = "Reply with OK.";
  const body = { model: value.model, ...(responses ? { input: prompt, store: false } :
    { messages: [{ role: "user", content: prompt }] }), ...(anthropic ? { max_tokens: 16 } : {}) };
  try {
    const res = await fetch(p.baseURL.replace(/\/$/, "") + "/" + endpoints[p.api], {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json", ...(anthropic ? { "x-api-key": key, "anthropic-version": "2023-06-01" } :
        { Authorization: "Bearer " + key }) }, body: JSON.stringify(body),
    });
    if (!res.ok) throw Error([401,403].includes(res.status) ? "认证失败" : res.status === 429 ? "模型限流" : "模型连接失败");
    const data = await res.json();
    if (!data || typeof data !== "object") throw Error("响应协议不匹配");
    const blocks = anthropic ? data.content : responses ? data.output : [];
    if (!Array.isArray(blocks)) throw Error("响应协议不匹配");
    if (blocks.some(b => ["tool_use","function_call"].includes(b.type)) || data.choices?.[0]?.message?.tool_calls)
      throw Error("连接测试不支持工具调用");
    const content = anthropic ? blocks?.find(b => b.type === "text")?.text :
      responses ? blocks?.flatMap(b => b.content || []).find(b => b.type === "output_text")?.text : data.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw Error("响应协议不匹配");
  } catch (e) {
    if (["认证失败","模型限流","模型连接失败","连接测试不支持工具调用","响应协议不匹配"].includes(e.message)) throw e;
    throw Error(e.name === "TimeoutError" ? "连接超时" : e instanceof SyntaxError ? "响应协议不匹配" : "模型连接失败");
  }
  return { ok: true };
}
