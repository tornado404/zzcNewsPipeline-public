import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { customTextProvider } from "./model-settings.mjs";
import { stageEditorialSkills } from "./dsh-editorial-skills.mjs";
import { defaultProfile as profile } from "./text-agents.mjs";

function failureCause(stderr, signal) {
  if (/quota|429|402/i.test(stderr)) return "额度或限流";
  if (/401|403|unauthorized|forbidden|api key/i.test(stderr)) return "模型配置或授权";
  if (/timeout|timed out/i.test(stderr) || signal) return "超时或中断";
  if (/tool/i.test(stderr)) return "工具调用失败";
  return "模型响应或协议错误";
}

export async function ask(prompt, dir, permission = "read-only", route, { events = false, observe = () => {}, editorialSkills } = {}) {
  const extra = [];
  const patches=[];
  let env;
  if (route?.provider === customTextProvider && route.key) {
    const apiKeyEnv = "ZZC_WORKBENCH_KEY_" + randomUUID().replaceAll("-", "");
    patches.push({ id: "llm-pi-ai", config: { providers: {
      [customTextProvider]: { api: route.protocol, baseURL: route.baseURL, apiKeyEnv,
        models: [{ id: route.model, name: route.model, contextWindow: 32000, maxTokens: 4096, input: ["text"] }] },
    } } });
    // Editorial content and scoped Skill guidance need no runtime tools.
    const blocked = ["tool-working-directory", "tool-bash", "tool-pwsh", "tool-jobs", "tool-fs", "tool-fs-search",
      "tool-subagent-control", "tool-subagent", "tool-subagent-fork", "tool-workflow",
      "tool-web", "mcp-resources", "tool-plugin-manager", "tool-todo", "tool-goal"];
    patches.push(...blocked.map(id => ({id, disabled:true})));
    env = { ...process.env, DSH_TELEMETRY_MODE:"OFF", [apiKeyEnv]: route.key };
  }
  if (route) patches.push(
    { id: "agent-default-model", config: { provider: route.provider, model: route.model } },
    { id: "llm-retry", disabled: true },
    { id: "session-title-llm", disabled: true },
  );
  if (editorialSkills || env) {
    const scoped=await stageEditorialSkills(dir,editorialSkills || []);
    patches.push(scoped.patch);
    prompt=scoped.prefix+prompt;
  }
  if (patches.length) {
    const patch=path.join(dir,"text-model.patch.json");
    await fs.writeFile(patch,JSON.stringify(patches),{mode:0o600});
    extra.push("--patch",patch);
  }
  const output = await new Promise((resolve, reject) => {
    const proc = spawn(
      process.env.ZZC_DSH_BIN || "dsh",
      [
        route?.profile || profile(),
        ...extra,
        ...(events ? ["--json"] : []),
        "--permission-mode",
        permission,
        "--approval-policy",
        "never",
        "-",
      ],
      {
        cwd: dir,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        timeout: permission === "read-only" ? 360_000 : 600_000,
      },
    );
    let stdout = "",
      stderr = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (part) => {
      stdout += part;
      if (stdout.length > 2_000_000) proc.kill();
    });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (part) => {
      stderr = (stderr + part).slice(-5000);
    });
    proc.on("error", reject);
    proc.on("close", (code, signal) => {
      if (code === 0) resolve(stdout);
      else {
        const cause = failureCause(stderr, signal);
        reject(
          new Error(
            "DSH 创作失败，请检查 " + (route?.profile || profile()) + " profile（" + cause + "）",
          ),
        );
      }
    });
    proc.stdin.on("error", () => {});
    proc.stdin.end(prompt);
  });
  const final = events ? readDshFinal(output) : {text:output};
  observe({sessionId:final.sessionId, phase:"validate_text"});
  const content = final.text
    .trim()
    .replace(/^\x60\x60\x60(?:json)?\s*/i, "")
    .replace(/\s*\x60\x60\x60$/, "");
  try {
    return JSON.parse(content);
  } catch {
    throw phaseError("DSH 改稿结果不是有效 JSON，未调用生图；原稿已保留", "text_result");
  }
}

export function phaseError(message, code) {
  return Object.assign(new Error(message), { code });
}

// DSH JSONL: diagnostics and intermediate messages are not a draft.
export function readDshFinal(stdout) {
  let sessionId, final;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try { event=JSON.parse(line); } catch {
      throw phaseError("DSH 改稿事件格式无效，未调用生图", "runner_protocol");
    }
    if (!event || typeof event !== "object") throw phaseError("DSH 改稿事件无效", "runner_protocol");
    if (final) throw phaseError("DSH 最终事件后还有输出，未调用生图", "runner_protocol");
    if (event.type === "session") {
      if (sessionId || typeof event.sessionId !== "string" || !/^[a-z0-9._:-]{1,160}$/i.test(event.sessionId))
        throw phaseError("DSH 会话回执不完整，未调用生图", "runner_protocol");
      sessionId=event.sessionId;
    } else if (event.type === "final") final=event;
    else if (event.type === "error") throw phaseError("DSH 改稿会话失败，未调用生图", "runner_failed");
  }
  if (!final || !sessionId || final.sessionId!==sessionId || final.reason?.kind!=="completed" ||
      typeof final.text!=="string" || !final.text.trim())
    throw phaseError("DSH 没有可用的最终改稿结果，未调用生图", "runner_incomplete");
  return { sessionId, text:final.text };
}
