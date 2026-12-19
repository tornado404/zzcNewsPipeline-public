// Each channel exposes only the supported, explicitly guarded actions.
const channels = new Map([
  ["toutiao", {
    load: () => import("./toutiao.mjs"),
    manual: { publish: true, withdraw: true, recordPublication: false },
    actions: ["prepare", "publish", "reconcile", "repost"],
  }],
  ["x", {
    load: async () => (await import("./x-publisher.mjs")).xPublisher,
    manual: { publish: true, withdraw: true, recordPublication: false },
    actions: ["prepare", "publish", "reconcile", "withdraw", "reconcileWithdrawal"],
  }],
  ["xiaohongshu", {
    load: async () => (await import("./xhs-publisher.mjs")).xhsPublisher,
    manual: { publish: true, withdraw: false, recordPublication: true },
    actions: ["prepare","publish"],
  }],
]);

const adapterMethods = {
  prepare: "publish",
  publish: "publish",
  reconcile: "reconcile",
  withdraw: "withdraw",
  reconcileWithdrawal: "reconcileWithdrawal",
  repost: "repost",
};

function channelPolicy(channel) {
  const policy = channels.get(channel);
  if (!policy) throw Error("不支持的发布渠道");
  return policy;
}

export function createPublishingRegistry({ toutiao, x, xiaohongshu } = {}) {
  const overrides = { toutiao, x, xiaohongshu };

  async function get(channel = "toutiao") {
    const policy = channelPolicy(channel);
    const adapter = overrides[channel] ?? await policy.load();
    if (!adapter || typeof adapter !== "object")
      throw Error("发布适配器不可用");
    return adapter;
  }

  async function connection(channel = "toutiao") {
    const policy = channelPolicy(channel);
    const adapter = await get(channel);
    // This is a configuration snapshot, not a login probe or permission to
    // publish. Article versions, accounts and receipts are checked by dispatch.
    const browser = await adapter.browserConnection?.();
    const configured = browser?.configured === true;
    const xhs = channel === "xiaohongshu";
    const supports = (action) => policy.actions.includes(action) && browser?.automatic?.[action] !== false &&
      (xhs && action==="publish" ? browser?.submitAvailable===true&&typeof adapter.submitPrepared==="function" :
        typeof adapter[adapterMethods[action]]==="function");
    const autofillAvailable = configured && supports("prepare") &&
      browser?.autofillAvailable === true;

    return {
      configured,
      ...(xhs ? { autofillAvailable } : {}),
      ...(channel==="x" && browser?.transport==="ego" ? {transport:"ego"} : {}),
      // These legacy flags describe support; clients already combine them
      // with configured and, for withdrawal, with a verified receipt.
      withdraw: supports("withdraw"),
      reconcileWithdrawal: supports("reconcileWithdrawal"),
      repost: supports("repost"),
      capabilities: {
        manual: { ...policy.manual },
        automatic: Object.fromEntries(Object.keys(adapterMethods).map(action => [
          action,
          configured && supports(action) && (!xhs || autofillAvailable),
        ])),
      },
    };
  }

  return { get, connection };
}
