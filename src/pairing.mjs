import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";

const hash = value => createHash("sha256").update(value).digest("hex");
const equal = (a, b) => typeof a === "string" && typeof b === "string" &&
  a.length === b.length && timingSafeEqual(Buffer.from(a, "utf16le"), Buffer.from(b, "utf16le"));
const verifier = header => /^Bearer [a-f0-9]{64}$/.test(header || "") ? hash(header.slice(7)) : null;

// 0.3.0 wrote a single SHA-256 verifier without a newline. Store one per
// browser installation, preserving existing credentials across upgrades.
export function createPairing(root) {
  const file = path.join(root, "extension.sha256");
  let pending;
  async function read() {
    const saved = await fs.readFile(file, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    return saved.split("\n").filter(line => /^[a-f0-9]{64}$/.test(line));
  }
  async function update(fn) {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(file, { realpath: false, retries: 3 });
    try {
      const values = fn(await read());
      if (!values.length) return await fs.rm(file, { force: true });
      const tmp = file + "." + randomBytes(8).toString("hex");
      try {
        await fs.writeFile(tmp, values.join("\n"), { mode: 0o600, flag: "wx" });
        await fs.rename(tmp, file);
      } finally { await fs.rm(tmp, { force: true }); }
    } finally { await release(); }
  }
  return {
    async verify(header) {
      const value = verifier(header);
      return !!value && (await read()).some(saved => equal(saved, value));
    },
    issue() {
      pending = { code: randomBytes(16).toString("hex"), expiresAt: Date.now() + 300000 };
      return pending;
    },
    async exchange(code, previousHeader) {
      if (!pending || Date.now() >= pending.expiresAt || !equal(code, pending.code))
        throw Object.assign(Error("配对码无效或已过期"), { statusCode: 403 });
      pending = undefined;
      const token = randomBytes(32).toString("hex");
      const old = verifier(previousHeader);
      await update(saved => [...saved.filter(v => !equal(v, old)), hash(token)]);
      return { token };
    },
    async revoke(header) {
      if (!header) pending = undefined;
      const value = verifier(header);
      await update(saved => header ? saved.filter(v => !equal(v, value)) : []);
    },
  };
}
