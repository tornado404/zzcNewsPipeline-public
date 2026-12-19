import * as creative from "./creative.mjs";
import * as toutiao from "./toutiao.mjs";
import * as x from "./x.mjs";
import * as workbench from "./workbench.mjs";

export const inject = ["webServer", "connection"];

export function apply(ctx) {
  // Cordis owns the child scopes, including route and browser teardown.
  for (const plugin of [creative, toutiao, x, workbench]) ctx.plugin(plugin);
}
