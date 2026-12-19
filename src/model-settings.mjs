import path from "node:path";

const roles = ["text", "image"];
const allowed = {
  text: ["openai-completions", "openai-responses"],
  image: ["openai-responses"],
};
export const customTextProvider = "zzc-workbench-text";

function field(value, size, label) {
  if (typeof value !== "string" || !value.trim() || value.length > size ||
      /[\x00-\x1f\x7f]/.test(value)) throw Error(label + "无效");
  return value.trim();
}

function server(value) {
  const address = field(value, 512, "服务地址");
  if (!URL.canParse(address)) throw Error("服务地址无效");
  const url = new URL(address);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" ||
        (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))))
    throw Error("服务地址须使用 HTTPS 或本机 HTTP，且不能带凭据、查询或片段");
  return url.href.replace(/\/+$/, "");
}

function masked(key) {
  if (!key) return "";
  return key.length < 9 ? "********" : key.slice(0, 3) + "********" + key.slice(-3);
}

export function createModelSettings({ root, readJson, atomicWrite, withLock }) {
  const file = path.join(root, "workbench-models.json");
  async function read() {
    try { return await readJson(file); }
    catch (error) { if (error.code === "ENOENT") return {}; throw Error("无法读取模型设置"); }
  }
  function visible(saved) {
    return Object.fromEntries(roles.map(role => {
      const { key, provider, protocol, model, baseURL } = saved[role] || {};
      return [role, { provider, protocol, model, baseURL, configured: Boolean(key), keyMask: masked(key) }];
    }));
  }
  return {
    read,
    async list() { return visible(await read()); },
    async save({ role, provider, protocol, model, baseURL, keyAction = "keep", apiKey }) {
      if (!roles.includes(role) || !allowed[role].includes(protocol) ||
          !["keep", "replace", "clear"].includes(keyAction)) throw Error("无效的模型设置");
      const next = {
        provider: field(provider, 64, "供应商名称"),
        protocol,
        model: field(model, 160, "模型 ID"),
        baseURL: server(baseURL),
      };
      return withLock(root, async () => {
        const saved = await read();
        const prior = saved[role];
        if (keyAction === "replace") {
          next.key = field(apiKey, 4096, "API 密钥");
          if (!/^[!-~]+$/.test(next.key) || /\*{4}/.test(next.key)) throw Error("请输入完整的 API 密钥");
        } else if (keyAction === "keep" && prior?.key) {
          // Copying the other role's configuration must not transplant a token.
          if (["provider", "protocol", "baseURL"].some(name => prior[name] !== next[name]))
            throw Error("供应商、协议或服务地址已变更，请重新输入密钥或明确移除旧密钥");
          next.key = prior.key;
        }
        saved[role] = next;
        try { await atomicWrite(file, saved); }
        catch { throw Error("无法保存模型设置"); }
        return visible(saved);
      });
    },
  };
}

export function textModelRoute(settings, profile) {
  if (!settings?.key) return undefined;
  return { profile, ...settings, label:settings.provider, provider:customTextProvider };
}

export function imageModelRoute(settings) {
  if (!settings?.key) return undefined;
  return { url:settings.baseURL + "/responses", key:settings.key, model:settings.model };
}
