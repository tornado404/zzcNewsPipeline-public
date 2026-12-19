import * as publisher from "../src/toutiao.mjs";
export function apply(ctx) {
  ctx.provide("newsToutiao", publisher);
  ctx.on("dispose", () => publisher.closeToutiaoBrowser());
}
