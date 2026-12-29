import type {DatabaseSync} from 'node:sqlite'
import type {PlanForm} from '../shared/planRules'
import type {InboxSource} from './inboxSource'
import {taskCards} from './leadTasks'
import {planContext} from './planDesk'
import {PlanRuleError,validateDraft} from './planRules'
import {requiredStarts} from './planWork'
import {fingerprint} from './queueRecords'
import {selectedStepRules} from './queueSource'
import {isNativeWorkStore} from './records'

type Draft={draftId:string,taskId:string,baseVersion:number,revision:number,form:string,status:string,recorded:number}
type Receipt={kind:string,version:number,at:string,proof:string}
export type Area=ReturnType<typeof projectArea>

/** 同一任务号或模拟待批号可以在不同项目出现。决定绑定范围，内部也不明文传递操作编号。 */
export function projectKey(scope:string,identity:string) {
  return 'project:'+fingerprint([scope,identity])
}

/** 短标题只用于辨认原卡。自动拆出的原句、粘贴路径、多行正文或疑似凭据一律以固定名称替代。 */
export function shortName(text:string,fallback:string) {
  if (!text.trim()||text.length>60||/[\\/\r\n]|密钥|口令|密码|token|secret|password|api[-_ ]?key/i.test(text)) return fallback
  return text
}

/** 拆单会自动截取消息开头作为标题。即使后续追加了输入，也不能把原句当作独立命名传给总览。 */
export function titleOf(text:string,fallback:string,inputs:{input:string}[]) {
  return inputs.some(s=>s.input.startsWith(text))?fallback:shortName(text,fallback)
}

/** 只取一个个人或项目范围。沿用分工的任职和授权查询，用本地档案版本核验已登记引用，不读取原件。 */
export function projectArea(db:DatabaseSync,scopeId:string) {
  const context=planContext(db,scopeId,false)
  const resources=db.prepare(`SELECT id,json_extract(catalog,'$.version') AS version FROM org_resources
    WHERE scope=? AND active=1`).all(scopeId)
  // 无版本的来源不能继续核对。此处不需要目录名或路径，也不将可用性视为执行前的原件核对。
  context.resources=resources.map(row=>({id:String(row.id),name:'',version:String(row.version??''),available:!!row.version}))
  const cards=new Map(taskCards(db,scopeId).map(card=>[card.taskId,card]))
  const scopeName=shortName(context.scope.name,context.scope.kind==='personal'?'个人空间':'项目')
  // 个人清单也复用分工和队列。标题与原文重合时按真实归属脱敏，避免显示成其他项目的任务。
  const taskLabel=context.scope.kind==='personal'?'个人任务':'项目任务'
  return {scopeId,scopeName,context,cards,taskLabel}
}

/** 每次列表与旧回执都按同一原任职复验。只绑定实际选用的成员与目录，旁支配置改变不应使草案失效。 */
function authority(db:DatabaseSync,area:Area,form:PlanForm) {
  const {context}=area
  let rules=context.rules
  try {
    // 列表默认不加载任职规则。只取本份草案显式选中的规则核对有效性，避免含规则的真实草案在总览消失。
    if(context.native)rules=form.steps.flatMap(step=>selectedStepRules(db,area.scopeId,step)
      .map(rule=>({...rule,postId:step.postId})))
    // 拆单后验收条件可暂空。占位只供只读的结构与权限检查，不回传、不保存、更不产生核对号。
    validateDraft({...context,rules},form.acceptance?form:{...form,acceptance:'待填写'})
  } catch (error) {
    if (error instanceof PlanRuleError||error instanceof Error&&error.message==='SCOPE_DENIED') return
    throw error
  }
  const posts=new Set([form.proposer.postId,form.deliveryId,...form.steps.map(step=>step.postId)])
  const resources=new Set(form.steps.flatMap(step=>step.resourceIds))
  const owner=context.posts.find(p=>p.id===form.deliveryId)!
  // 权限修订与任职编号均入印记。负责人提议的任期由 validateDraft 独立核对，普通用户草案不跟随换任。
  const stamp=fingerprint([context.posts.filter(p=>posts.has(p.id)).map(p=>[p.id,p.permission]),
    context.resources.filter(r=>resources.has(r.id)).map(r=>[r.id,r.version]),...(rules?.length?[rules]:[])])
  return {stamp,botId:owner.botId,botName:shortName(owner.name,'交付人')}
}

/** 记录号而非入口决定一份补充。按原记录版核对安全停止与执行者接收，不能把已受理当成已接收。 */
function changeState(db:DatabaseSync,scope:string,draft:Draft) {
  const rows=db.prepare(`SELECT version,kind,at,CASE WHEN kind='recorded' THEN proof ELSE '' END AS proof
    FROM plan_events WHERE scope=? AND taskId=? AND draftId=? ORDER BY rowid`)
    .all(scope,draft.taskId,draft.draftId) as Receipt[]
  const recorded=rows.find(row=>row.kind==='recorded')
  if (!recorded||rows.some(row=>row.kind==='included'||row.kind==='rejected')) return
  // 被明确证实未启动的预留可由用户直接核对，缺失证据的实际尝试必须继续核实。
  const wait=requiredStarts(db,scope,draft.taskId,recorded.proof).length>0
  const facts=new Set(rows.filter(r=>r.version===recorded.version).map(r=>r.kind))
  const received=facts.has('received'),stopped=facts.has('stopped')
  // 正式补充在本人确认新版后才可投递。若仍要求先签收，原回合已核停后总览会一直误报待核实。
  if(isNativeWorkStore(db)){
    const unknown=wait&&!stopped
    const reason=unknown?'补充已记录，原回合尚未核实结束。':
      stopped?'原回合已核实结束，请核对并确认新版分工。':'补充已记录，请核对并确认新版分工。'
    return {at:rows.at(-1)!.at,unknown,reason}
  }
  const unknown=wait&&(!received||!stopped)
  // 即使多项工作一起冻结，所有入口都显示同一条原补充及其已知状态。
  const reason=unknown?(!stopped?'补充已记录，原执行结果待核实。':'已核实停止，补充等待接收。'):
    received?'补充已接收，请核对新版分工。':'补充已记录，原工作未启动，请核对新版分工。'
  return {at:rows.at(-1)!.at,unknown,reason}
}

/** 首版草案尚无正式任务号。旧版与失权草案留在原管理入口重新比较，不加入下一项。 */
export function planSources(db:DatabaseSync,area:Area):InboxSource[] {
  const {scopeId,scopeName,cards}=area
  const drafts=db.prepare(`SELECT draftId,taskId,baseVersion,form,recorded,revision,status FROM plan_drafts
    WHERE scope=? AND status='open' ORDER BY rowid`).all(scopeId) as Draft[]
  return drafts.flatMap(draft=>{
    const {taskId,draftId,baseVersion}=draft
    if (taskId&&cards.get(taskId)?.version!==baseVersion) return []
    // 用户未确认的新分工不得借用已确认任务的旧任职、权限或来源。
    const form:PlanForm=JSON.parse(draft.form)
    const auth=authority(db,area,form)
    if (!auth) return []
    const change=draft.recorded?changeState(db,scopeId,draft):undefined
    if (draft.recorded&&!change) return []
    // 批次生成的标题常等于被选择的原文。用户未单独命名时保留固定名称，不复制消息正文。
    const title=titleOf(form.goal,'分工草案',form.steps)
    const reason=change?.reason??(taskId?'分工有变，请核对差异并确认。':'草案待核对，尚未派发。')
    const target={page:'plan' as const,draftId,...(taskId?{taskId}:{})}
    return [{scopeId,scopeName,botId:auth.botId,botName:auth.botName,title,reason,target,displayRevision:draft.revision,
      version:baseVersion||undefined,at:change?.at??'',group:'pending',kind:change?.unknown?'unknown':area.context.native?'confirm':'dispatch',
      decision:projectKey(scopeId,'plan:'+draftId),revision:auth.stamp+':'+fingerprint([draft.revision,baseVersion,reason,change?.at])}]
  })
}

/** 旧草案只有取消事实或同一编号的已确认版本可回查。无法证明原授权时连历史结论也不返还。 */
export function planOutcome(db:DatabaseSync,area:Area,prior:InboxSource):string|undefined {
  const {target,scopeId}=prior
  if (target.page!=='plan'||prior.decision!==projectKey(scopeId,'plan:'+target.draftId)) return
  const draft=db.prepare(`SELECT taskId,form,status,recorded FROM plan_drafts WHERE scope=? AND draftId=?`)
    .get(scopeId,target.draftId)
  if (!draft||draft.taskId!==(target.taskId??'')||draft.status==='open') return
  // 此处仅核对已落库的原决定，不获取新核对号或调用窗口编辑入口。
  const auth=authority(db,area,JSON.parse(String(draft.form)))
  if (!auth||!prior.revision.startsWith(auth.stamp+':')) return
  if (draft.status==='cancelled') return draft.recorded?'该补充已拒绝，旧许可未恢复。':'该草案已取消。'
  // 首版草案表中的任务号仍为空，以发布表的唯一草案关联回查原任务，不能按标题猜测。
  const version=db.prepare('SELECT taskId,version FROM plan_versions WHERE scope=? AND draftId=?').get(scopeId,target.draftId)
  if (!version||draft.status!=='confirmed'||target.taskId&&target.taskId!==version.taskId) return
  return draft.recorded?'该补充已纳入 v'+version.version+'。':'该分工已确认 v'+version.version+'。'
}
