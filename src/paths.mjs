import os from "node:os";
import path from "node:path";

export function dshHome(env = process.env) {
  return path.resolve(env.DSH_HOME?.trim() || path.join(os.homedir(), ".dsh"));
}

export function dataRoot(env = process.env) {
  return path.resolve(env.ZZC_DATA_DIR || path.join(dshHome(env), "zzc-news"));
}
