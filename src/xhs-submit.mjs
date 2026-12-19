// Public posting is a distinct action, not a flag on upload/prepare.
const ensure=(condition,message)=>{if(!condition)throw Error(message);};
const safeAnchor=a=>typeof a?.key==="string"&&/^[a-f0-9]{32}$/.test(a.key)&&
  Number.isInteger(a.count)&&a.count>=1&&a.count<=18;
export const xhsAnchorReady=fill=>fill?.phase==="prepared"&&safeAnchor(fill.anchor);
export function visibleXhsFill(fill){
  if(!fill)return fill;
  const {anchor,...publicFields}=fill;
  return {...publicFields,canSubmit:xhsAnchorReady(fill)};
}

export async function submitXhs({article,payload,adapter,save,now}) {
  const version=article.versions.at(-1);
  const attempt=article.xhsFill;
  ensure(article.channel==="xiaohongshu"&&payload.confirm===true&&payload.xhsConfirmed===true,
    "请先核对小红书编辑页，并明确确认发布该版本");
  ensure(["preview","needs_attention"].includes(article.status)&&!article.pendingPublicationAction&&!article.workingDraft,
    "当前稿件不能发布，请先核对平台或定稿");
  ensure(version&&version.version===payload.version&&attempt?.version===version.version&&
    attempt.id===payload.attemptId&&xhsAnchorReady(attempt)&&article.receipt?.prepared===true&&
    article.receipt.version===version.version,"只能发布当前已核对并填写的版本；旧填写记录不可自动提交");
  const connection=await adapter.browserConnection?.();
  ensure(connection?.submitAvailable===true&&typeof adapter.submitPrepared==="function","小红书当前不支持工作台提交");
  const backup={status:article.status,receipt:article.receipt,phase:attempt.phase};
  let started=false,result;
  try {
    result=await adapter.submitPrepared({anchor:attempt.anchor,version:version.version,
      title:version.title,paragraphs:version.paragraphs,confirm:true,onSubmitting:async()=>{
        ensure(!started,"已启动小红书提交，请勿重复发布");
        attempt.phase="submitting";
        article.status="submitting";
        article.receipt={channel:"xiaohongshu",version:version.version,submittedAt:now()};
        try{await save();}
        catch(error){
          attempt.phase=backup.phase;article.status=backup.status;article.receipt=backup.receipt;
          throw error;
        }
        started=true;
      },
    });
  }catch(error){
    result={message:error.message};
  }
  if(started){
    const status=["submitted","reviewing"].includes(result?.status) ? result.status : "uncertain";
    article.status=status;
    attempt.phase=status==="uncertain"?"submit_unknown":"submitted";
    article.receipt={...article.receipt,checkedAt:now(),message:status==="uncertain"?
      "未核实小红书发布结果，请先查看作品列表，不要再次提交。" : result.message};
    if(status==="uncertain")article.error=article.receipt.message;
    else delete article.error;
  }else{
    article.status="needs_attention";
    article.error=result?.status==="needs_attention"&&result.message ?
      result.message : "未通过小红书发布前核对，没有提交。请检查原编辑页。";
  }
  await save();
}
