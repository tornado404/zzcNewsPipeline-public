import { xPublisher } from "../src/x-publisher.mjs";

export function apply(ctx) {
  ctx.provide("newsX", xPublisher);
}
