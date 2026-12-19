import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { identity } from "../src/build.mjs";

test("only reuse a service matching the protocol, application version and runtime build", async t => {
  let reply = identity;
  const service = createServer((req, res) => {
    assert.equal(req.url, "/news/health");
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(() => service.close());
  const port = String(service.address().port);
  const launch = () => promisify(execFile)(process.execPath, ["scripts/start-workbench.mjs"], {
    env: { ZZC_PORT: port }, timeout: 6000,
  });
  for (const mismatch of [{ protocol: 0 }, { version: "0.3.1" }, { build: "different" }, { build: undefined }]) {
    reply = { ...identity, ...mismatch };
    await assert.rejects(launch(), error => error.code === 1 && !error.stdout && /构建不匹配/.test(error.stderr));
  }
  reply = identity;
  assert.equal((await launch()).stdout.trim(), "http://127.0.0.1:" + port + "/news/");
});
