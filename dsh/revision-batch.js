const editable = new Set(["preview","needs_login","needs_attention"]);
const latest = a => a?.versions?.at(-1)?.version;
const channel = a => a?.channel || "toutiao";

export function revisionPlan(group, article, all) {
  return group.filter(item=>all || item.channel===channel(article)).map(item=>{
    const a=item.article;
    const base=latest(a);
    let reason="";
    if(!base) reason="还没有渠道稿";
    else if(a.workingDraft) reason="有手动编辑未定稿";
    else if(a.xhsFill) reason="有待核对的小红书填写记录";
    else if(!editable.has(a.status)||a.pendingPublicationAction) reason="当前状态不可改稿";
    return {id:a?.id,channel:item.channel,name:item.name,base,reason};
  });
}

export async function reviseBatch(plan, {instruction, origin, count, results, request, report}) {
  for(const item of plan) {
    const prior=results.get(item.channel);
    if (prior?.kind==="done" || prior?.kind==="unknown") continue;
    if(item.reason){report(item,"skipped",item.reason);continue;}
    report(item,"running","正在生成新版…");
    let current;
    try { current=await request("get",{id:item.id}); }
    catch {report(item,"failed","无法核对当前稿件，未发起调整");continue;}
    if(current.id!==item.id||channel(current)!==item.channel||latest(current)!==item.base||
      !editable.has(current.status)||current.workingDraft||current.xhsFill||current.pendingPublicationAction) {
      report(item,"skipped","稿件或版本已变化，未发起调整");
      continue;
    }
    let next;
    try {
      next=await request("revise",{id:item.id,version:item.base,instruction,requestId:crypto.randomUUID(),
        ...(item.id===origin?{illustrationCount:count}:{}),
      });
    } catch(error) {
      if(error instanceof TypeError)report(item,"unknown","未收到结果，请刷新核对最新稿；不会自动重跑");
      else report(item,"failed",error.message||"调整未完成");
      continue;
    }
    if(next?.error) report(item,"failed",next.error);
    else if(next?.id===item.id && channel(next)===item.channel && latest(next)>item.base)
      report(item,"done","已生成 v"+latest(next));
    else report(item,"unknown","没有核对到新版，请刷新确认");
  }
}
