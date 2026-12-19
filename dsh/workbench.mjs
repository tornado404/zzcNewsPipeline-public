import { identity } from "../src/build.mjs";
import { readFile } from "node:fs/promises";
import { createPairing } from "../src/pairing.mjs";
import { dataRoot } from "../src/paths.mjs";
import { createWorkbench } from "../src/api.mjs";

export const inject = [
  "webServer",
  "connection",
  "newsCreative",
  "newsToutiao",
  "newsX",
];
const prefix = "/news/";
const assets = new Map([
  ["", "index.html"],
  ["app.js", "app.js"],
  ["publish-picker.js", "publish-picker.js"],
  ["channel-editor.js", "channel-editor.js"],
  ["revision-batch.js", "revision-batch.js"],
  ["model-settings.js", "model-settings.js"],
  ["platform-editorial.js", "platform-editorial.js"],
  ["launch.js", "launch.js"],
  ["review.js", "review.js"],
  ["style.css", "style.css"],
]);
const mime = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
};
const maxBytes = 34 * 1024 * 1024;

async function readRequest(req, limit) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw Object.assign(new Error("请求内容过大"), { statusCode: 413 });
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}

const json = (res, status, body) =>
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));

export function apply(ctx) {
  const app = createWorkbench({
    creative: ctx.newsCreative,
    publisher: ctx.newsToutiao,
    xPublisher: ctx.newsX,
  });
  const server = ctx.webServer;
  const origin = server.getOrigin();
  const authority = new URL(origin).host;
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(
    new URL(origin).hostname,
  );
  if (!loopback)
    throw new Error(
      "单人文章工作台需绑定到回环地址。服务器部署请使用 SSH 端口转发。",
    );
  const pairing = createPairing(dataRoot());
  void app.resumeCaptures().catch((error) => console.error(error.message));
  const handler = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    const requestHost = req.headers.host;
    const port = new URL(origin).port;
    const hosts = new Set([
      authority,
      "localhost:" + port,
      "127.0.0.1:" + port,
    ]);
    if (!hosts.has(requestHost)) {
      res.writeHead(403).end();
      return;
    }
    const subroute = new URL(req.url, origin).pathname.slice(prefix.length);
    if (subroute === "health" && req.method === "GET")
      return json(res, 200, identity);
    if (subroute === "extension" && req.method === "POST") {
      try {
        if (req.headers["content-type"] !== "application/json") return json(res, 415, { error: "需要 JSON 请求" });
        const { action, payload = {} } = await readRequest(req, 2 * 1024 * 1024);
        if (action === "pair") return json(res, 200, await pairing.exchange(payload.code, req.headers.authorization));
        if (!(await pairing.verify(req.headers.authorization)))
          return json(res, 401, { error: "授权已失效，请在工作台重新配对" });
        if (action === "ping") return json(res, 200, { connected: true });
        if (action === "video_capture") return json(res, 202, await app.videoCapture(payload));
        if (action === "capture") return json(res, 202, await app.capture(payload));
        if (action === "status") return json(res, 200, await app.captureStatus(payload.id));
        if (action === "retry") return json(res, 202, await app.retryCapture(payload.id));
        if (action === "disconnect") {
          await pairing.revoke(req.headers.authorization);
          return json(res, 200, {});
        }
        return json(res, 404, { error: "未知扩展操作" });
      } catch (error) {
        return json(res, error.statusCode || (error.code === "ENOENT" ? 404 : 400), {
          error: error.code === "ENOENT" ? "任务不存在" : error.message,
        });
      }
    }
    const admission = ctx.connection.admit(req);
    if ("rejection" in admission) {
      res
        .writeHead(admission.rejection, {
          "Content-Type": "text/html; charset=utf-8",
        })
        .end(
          '<p>请先通过 DSH 启动日志中的登录链接进入工作台。</p><a href="/">DeepSeek Harness</a>',
        );
      return;
    }
    if (req.url === "/news") {
      res.writeHead(302, { Location: prefix }).end();
      return;
    }
    try {
      if (req.method === "GET" && assets.has(subroute)) {
        const name = assets.get(subroute);
        const body = await readFile(new URL(name, import.meta.url));
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'self'; img-src 'self' data:; frame-ancestors 'self'; base-uri 'none'; object-src 'none'",
        );
        res
          .writeHead(200, { "Content-Type": mime[name.split(".").at(-1)] })
          .end(body);
      } else if (req.method === "POST" && subroute === "api") {
        if (
          req.headers.origin !== "http://" + requestHost &&
          req.headers.origin !== "https://" + requestHost
        ) {
          res.writeHead(403).end();
          return;
        }
        if (req.headers["content-type"] !== "application/json") {
          res.writeHead(415).end();
          return;
        }
        const { action, payload } = await readRequest(req, maxBytes);
        if (action === "extension_pair") return json(res, 200, pairing.issue());
        if (action === "extension_revoke") {
          await pairing.revoke();
          return json(res, 200, {});
        }
        const data = await app.dispatch(action, payload);
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(data));
      } else res.writeHead(404).end();
    } catch (err) {
      if (!res.headersSent)
        res
          .writeHead(err.statusCode || 400, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: err.message }));
    }
  };
  ctx.on(
    "dispose",
    server.register({ kind: "prefix", path: "/news", handler }),
  );
  ctx.on(
    "dispose",
    server.tapIndex((html) =>
      html.replace("</head>", '<script src="/news/launch.js"></script></head>').replace(
        "</body>",
        '<a href="/news/" style="position:fixed;right:16px;bottom:16px;z-index:9999;background:#174b3d;color:white;padding:9px 16px;border-radius:6px;font:14px system-ui">文章工作台</a></body>',
      ),
    ),
  );
}
