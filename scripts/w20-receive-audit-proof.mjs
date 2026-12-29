import {createHash} from 'node:crypto'
import {isDeepStrictEqual as equal} from 'node:util'

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const supplement='仅模拟短信，验证码 5 分钟有效'
const instruction='只逐字抄录以下虚构规则原文，保留换行，不加任何其他内容：\n'

/** 依 queueSource.resolveStep 从已确认版本重建单步来源。仅本题同一任职、无目录、无依赖及无独立复核的文字步骤可取证。 */
function sourceOf(version){
  const {scope,taskId,step,postId,permission,engine,skills}=version
  const {snapshot,order}=JSON.parse(version.review)
  const {form,posts}=snapshot,[job]=form.steps,[actor]=posts
  if(form.steps.length!==1||posts.length!==1||!equal(order,[job.key])||
    !equal(JSON.parse(version.mapping),[[job.key,step]])||form.deliveryId!==postId||job.postId!==postId||
    job.independent||!job.requiresDelivery||job.resourceIds.length||job.dependsOn.length||snapshot.resources.length)
    throw Error('RECEIVE_RANGE')
  // 原快照和现任权限都必须有效，默认引擎与本步骤选择分别核对。只查原任务已确认的技能。
  const selected=JSON.parse(skills)
  if(actor.id!==postId||actor.engine!==engine||actor.permission!==permission||(job.override||actor.engine)!=='Codex'||
    job.skill==='代码复核'||!selected.includes(job.skill)||!selected.includes(form.deliverySkill))throw Error('RECEIVE_POST')
  const delivery=[actor,form.deliverySkill,form.basis,form.feedback]
  const stamp=digest([scope,taskId,step,form.goal,form.acceptance,job.key,job.title,job.input,job.skill,
    job.independent,job.override,actor,delivery,[],[]])
  // 不能只比对封存在来源中的摘要，需逐项比对独立重算的完整字段和队列实际输入。
  const source=JSON.parse(version.source)
  if(version.body!==job.input||!equal(source,{scope,taskId,step,version:version.version,postId,permission,
    engine:'Codex',title:job.title,executor:actor.name,input:job.input,paths:[],stamp}))throw Error('RECEIVE_SOURCE')
  return {source,form,key:job.key}
}

/** 校对同一任务的两次确认与一次追加。首版原要求只允许多出本次补充，结果须逐行逐字完全相同。 */
function versions(first,next,answer){
  if(first.version!==1||next.version!==2||first.scope!==next.scope||first.taskId!==next.taskId||
    first.postId!==next.postId||first.permission!==next.permission||first.botId!==next.botId||
    first.step===next.step||first.itemId===next.itemId||first.draftId===next.draftId)throw Error('RECEIVE_MAPPING')
  const old=sourceOf(first),current=sourceOf(next)
  const base=old.form.acceptance.split('\n')
  if(base.length!==2||base[0]!=='逐行原文'||!/^虚构规则 TXT-[0-9A-F]{12}$/.test(base[1])||
    old.source.input!==instruction+base[1]||old.key!==current.key)throw Error('RECEIVE_BASE')
  // 比对已确认表单中的完整步骤与验收项。签收时的问句不能当作新版单独执行的成文答复。
  const [job]=old.form.steps,text=base[1]+'\n'+supplement
  if(answer!==text||current.form.goal!==old.form.goal||current.form.acceptance!=='逐行原文\n'+text||
    !equal(current.form.steps,[{...job,input:instruction+text}]))throw Error('RECEIVE_TEXT')
  return {old,current,text}
}

/** 依 queueReadingReceipt 和 queueReadingLines 复算签收码。签收归第一版，正式纳入与逐项核验都只归同一补充的新版本。 */
function history(events,first,next,base){
  const [initial,record,received,included,verified]=events
  if(!equal(events.map(e=>e.kind),['initial','recorded','received','included','verified'])||
    !equal(events.map(e=>e.version),[1,1,1,2,2])||new Set(events.map(e=>e.requestId)).size!==5||
    initial.draftId!==first.draftId||initial.requestId!==first.requestId||included.requestId!==next.requestId||
    events.slice(1).some(e=>e.draftId!==next.draftId))throw Error('RECEIVE_EVENTS')
  const proof=JSON.parse(record.proof)
  if(proof.entry!=='project'||proof.body!==supplement||!equal(proof.affected,[base.key])||
    !equal(proof.selected,[base.key])||!equal(proof.started,[]))throw Error('RECEIVE_CHANGE')
  // 原始序列化文字参与产品摘要，不能重新格式化原方案、替换草稿或借用已改派的执行者。
  const original=record.requestId
  const stamp=digest([original,next.draftId,record.proof,first.review,first.mapping,first.botId,base.source,first.itemId,first.lane])
  if(!equal(JSON.parse(included.proof),{baseVersion:1,original,supplement:proof}))throw Error('RECEIVE_INCLUDE')
  return {original,stamp,received:JSON.parse(received.proof),verified:JSON.parse(verified.proof)}
}

/** 只认本人保存的原逐行结果。行号、出处、所在原文段落的位置和摘要必须与两份正式要求完全对应。 */
export function confirmChain({versions:rows,events,receipt,answer}){
  if(rows.length!==2)throw Error('RECEIVE_VERSIONS')
  const [first,next]=rows
  const {old,current,text}=versions(first,next,answer.text)
  const {original,stamp,received,verified}=history(events,first,next,old)
  // 签收原文和回执仅通过内存核对，不能由计量次数反推出原文是否收到。
  const call=receipt.call,itemId=first.itemId
  if(!call||receipt.original!==original||receipt.draftId!==next.draftId||receipt.itemId!==itemId||
    receipt.stamp!==stamp||receipt.answer!=='已接收 '+stamp.slice(0,16)+'\n'+supplement||
    !equal(received,{origin:'readonly',original,call,itemId,stamp}))throw Error('RECEIVE_SIGNED')
  const second=digest([current.source.stamp,next.botId,next.step,next.itemId])
  if(!next.attemptId||answer.attemptId!==next.attemptId||call===next.attemptId||answer.stamp!==second)
    throw Error('RECEIVE_INDEPENDENT')
  // 逐行依据和整份成果分别重算，拒绝行被换位、增删、跨次接收或把另一版的通过证明套给本版。
  const lines=text.split('\n').map((value,i)=>({line:i+1,source:i?'supplement':'base',position:1,digest:digest(value)}))
  if(!equal(verified,{origin:'readonly',original,call,confirmed:next.requestId,itemId:next.itemId,
    attemptId:next.attemptId,stamp:second,answer:digest(text),lines}))throw Error('RECEIVE_LINES')
  return {原版签收一致:true,独立新版一致:true,同一任务与任职:true,目录授权:0,原文依据:1,
    补充依据:1,逐行摘要一致:lines.length,全文摘要一致:true,开发交付已验:false,验证码行为已验:false}
}
