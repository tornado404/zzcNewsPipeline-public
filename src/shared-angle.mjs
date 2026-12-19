export function relatedDraftIds(a) {
  return [a.counterpartId,a.xhsCounterpartId,a.xhsOriginId,
    ...Object.values(a.channelSiblings || {})].filter(Boolean);
}

export function draftAngle(a) {
  if (a.sharedAngle?.id && typeof a.sharedAngle?.text==="string" && a.sharedAngle.text.trim())
    return a.sharedAngle;
  const text=a.angles?.[a.angleIndex];
  return typeof text==="string"&&text.trim() ? {id:a.id,text:text.trim()} : null;
}

export async function draftFamily(root, read) {
  const family=[], queue=[root.id], seen=new Set();
  while (queue.length && seen.size<12) {
    const id=queue.shift();
    if(seen.has(id))continue;
    seen.add(id);
    const a=id===root.id ? root : await read(id);
    if(!a)continue;
    family.push(a);
    queue.push(...relatedDraftIds(a));
  }
  return family;
}

// Legacy siblings copied candidate arrays. Prefer the oldest committed
// member, not the channel whose UI happens to initiate this operation.
export function familyAngle(family) {
  const frozen=family.filter(a=>a.sharedAngle).map(draftAngle).filter(Boolean);
  if(frozen.length) {
    if(frozen.some(a=>a.id!==frozen[0].id||a.text!==frozen[0].text))
      throw Error("渠道稿的已锁定选题不一致，请先核对原稿");
    return frozen[0];
  }
  const committed=family.filter(a=>a.versions?.length && draftAngle(a))
    .sort((a,b)=>String(a.createdAt||"").localeCompare(String(b.createdAt||"")) || a.id.localeCompare(b.id));
  return committed.length ? draftAngle(committed[0]) : null;
}
