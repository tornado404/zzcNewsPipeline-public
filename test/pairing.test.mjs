import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createPairing } from "../src/pairing.mjs";
import { dataRoot } from "../src/paths.mjs";

test("plugin user data is outside the install tree and respects explicit roots", () => {
  assert.equal(dataRoot({ DSH_HOME: "/tmp/isolated" }), "/tmp/isolated/zzc-news");
  assert.equal(dataRoot({ DSH_HOME: "/tmp/isolated", ZZC_DATA_DIR: "/tmp/articles" }), "/tmp/articles");
});

test("one-time pairing survives restart as a private verifier and revocation is immediate", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zzc-pair-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const first = createPairing(dir);
  const request = first.issue();
  await assert.rejects(first.exchange("wrong"), { statusCode: 403 });
  const { token } = await first.exchange(request.code);
  await assert.rejects(first.exchange(request.code), { statusCode: 403 });
  const file = path.join(dir, "extension.sha256");
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.ok(!(await fs.readFile(file, "utf8")).includes(token));
  const restarted = createPairing(dir);
  const old = "Bearer " + token;
  assert.ok(await restarted.verify(old));
  assert.equal(await restarted.verify(), false);
  const next = "Bearer " + (await restarted.exchange(restarted.issue().code)).token;
  assert.ok(await first.verify(old), "pairing another browser preserves 0.3.0 authorization");
  const rotated = "Bearer " + (await first.exchange(first.issue().code, old)).token;
  assert.equal(await first.verify(old), false);
  assert.ok(await restarted.verify(rotated));
  await restarted.revoke(rotated);
  assert.equal(await first.verify(rotated), false);
  await first.revoke(old);
  assert.ok(await first.verify(next));
  const outstanding = first.issue();
  await first.revoke();
  await assert.rejects(first.exchange(outstanding.code), { statusCode: 403 });
  assert.equal(await restarted.verify(next), false);
});
