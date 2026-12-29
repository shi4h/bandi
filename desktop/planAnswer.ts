import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {OrgInput} from '../shared/org'
import type {OrganizationQuestionAddress as Address} from '../shared/organizationQuestion'
import type {PlanCommand,PlanModel} from '../shared/plan'
import type {OrganizationService} from './organization'
import {hasPlanSources,receipt} from './organizationQuestionStore'
import {checkPost,scopeOf} from './orgRecords'
import {readTerm} from './lead'
import {PlanRuleError} from './planRules'

type Command=Extract<PlanCommand,{kind:'answer'}>
export type AnswerLink={cursor:number;stamp:string}
type Offer={link:AnswerLink;address:Address;owner:string}
type SourceRow={scope:string;attempt:string;answer:string;postId:string;botId:string;permission:number;termId:string;name:string}
const offers=new WeakMap<OrganizationService,Map<string,Offer>>()

/** 原回执及其身份同时固定。相同文字出现在两个任职、任期或两次真实回答时，不能按文字推断同一来源。 */
function linkOf(cursor:number,row:Omit<SourceRow,'name'>):AnswerLink {
  const {scope,postId,botId,permission,termId,attempt,answer}=row
  const stamp=createHash('sha256').update(JSON.stringify([cursor,scope,postId,botId,permission,termId,attempt,answer])).digest('hex')
  return {cursor,stamp}
}

/** 翻页、关闭记录或离开原工作区时废弃当前选择。草案及已确认任务的本地来源关联不受影响。 */
export function clearAnswerChoices(service:OrganizationService) {
  offers.delete(service)
}

/** 只给服务刚核实的当前项目历史签发选择号。绑定原窗口和本页身份，不保留问题、正文、规则或原核对号。 */
export function answerChoices(db:DatabaseSync,service:OrganizationService,address:Address,input:OrgInput) {
  clearAnswerChoices(service)
  if(!hasPlanSources(db)||scopeOf(db,address.scopeId).kind!=='project')return
  // 原窗离开审批页时可能已丢弃窗口印记。历史查阅沿用已有权限，只收回本次转入选择。
  let owner:string
  try {owner=service.actionOwner(address.scopeId)}
  catch {return}
  const page=new Map<string,Offer>()
  offers.set(service,page)
  const {scopeId:scope,postId,botId,permission}=input
  return (cursor:number,attempt:string,answer:string)=>{
    const ticket=randomUUID()
    const link=linkOf(cursor,{scope,postId,botId,permission,termId:address.termId??'',attempt,answer})
    page.set(ticket,{link,address,owner})
    return ticket
  }
}

/** 原件仅按所属项目与固定回执查询。保存、核对和确认都需重验有效任职、权限版与任期，不依赖传入的显示名。 */
export function resolveAnswer(db:DatabaseSync,scope:string,link:AnswerLink) {
  if(!hasPlanSources(db))throw Error('SCOPE_DENIED')
  const row=db.prepare(`SELECT a.scope,a.attempt,a.answer,a.postId,a.botId,a.permission,a.termId,b.name
    FROM organization_answers a JOIN org_posts p ON p.scope=a.scope AND p.id=a.postId
    AND p.botId=a.botId AND p.permission=a.permission JOIN org_bots b ON b.id=p.botId
    WHERE a.scope=? AND a.cursor=? AND a.answer IS NOT NULL AND (b.home IS NULL OR b.home=a.scope)`)
    .get(scope,link.cursor) as SourceRow|undefined
  if(!row||linkOf(link.cursor,row).stamp!==link.stamp)throw Error('SOURCE_CHANGED')
  checkPost(db,scope,row.postId)
  const project=scopeOf(db,scope)
  if(project.kind!=='project')throw Error('SCOPE_DENIED')
  // 负责人卸任后仍可能作为成员在项目中。必须重验原任期，严禁降级到普通成员私聊。
  const term=row.termId?readTerm(db,scope,row.termId):undefined
  if(term&&(term.endedAt||term.postId!==row.postId||project.leadId!==row.postId||project.leadRevision!==term.leadRevision))
    throw Error('SCOPE_DENIED')
  const answer=receipt(row.answer)
  if(answer.state!=='completed'||!answer.text.trim()||answer.text.length>8000)throw Error('SOURCE_CHANGED')
  return {postId:row.postId,termId:row.termId,view:{state:'available' as const,name:row.name,text:answer.text,
    ...(term?{leadRevision:term.leadRevision}:{})}}
}

/** 消费选择号后只产生未保存首版的输入。即使选择失效也不试下一条，必须由本人回到原记录重新选择。 */
export function selectedAnswer(db:DatabaseSync,service:OrganizationService,command:Command) {
  const {scopeId,address,ticket}=command
  const selected=offers.get(service)?.get(ticket)
  clearAnswerChoices(service)
  if(!selected||selected.owner!==service.actionOwner(scopeId)||address.scopeId!==scopeId)throw Error('SCOPE_DENIED')
  const original=selected.address
  if(original.scopeId!==scopeId||original.postId!==address.postId||original.termId!==address.termId||
    original.leadRevision!==address.leadRevision||original.revision!==address.revision)throw Error('SCOPE_DENIED')
  const {view,postId,termId}=resolveAnswer(db,scopeId,selected.link)
  // 首次选入还要核实本人看到的项目修订，保存后的重新查看则依原件和实际任职核权。
  if(postId!==address.postId||termId!==(address.termId??'')||view.leadRevision!==address.leadRevision||
    scopeOf(db,scopeId).revision!==address.revision)throw Error('REVISION_CONFLICT')
  return {view,link:selected.link,postId}
}

/** 从原草案编号查出处。没有开通任职问答的其他库不查表，同名方案与新版本不能接管首版选择。 */
function recorded(db:DatabaseSync,draftId:string) {
  if(!hasPlanSources(db))return
  return db.prepare('SELECT cursor,stamp FROM organization_plan_sources WHERE draftId=?').get(draftId) as AnswerLink|undefined
}

/** 用户打开原稿或查看已确认分工时回查原件。已确认方案按原权限只读，来源不可见时不返回原定稿副本。 */
export function recoverSource(db:DatabaseSync,m:PlanModel,secondary:boolean) {
  const draftId=m.readOnly?m.history.versions[0]?.draftId:m.draftId
  const link=draftId&&recorded(db,draftId)
  if(!link)return
  try {
    if(secondary)throw Error('SCOPE_DENIED')
    const {view}=resolveAnswer(db,m.context.scope.id,link)
    m.source=view
    return m.readOnly?undefined:link
  } catch {
    // 已确认任务仍须可查。未确认草案不能显示已撤回的原输入，不能重新签发核对号。
    if(!m.readOnly)throw new PlanRuleError('原答复或任职已变化，请返回原项目核实。草案未提交。')
    m.source={state:'unavailable'}
  }
}

/** 同一写事务内核实原件。来源表只在首次保存时登记，后续修订不接受页面指定的其他答复。 */
export function guardSource(db:DatabaseSync,m:PlanModel,link:AnswerLink) {
  if(!db.isTransaction||m.taskId||m.readOnly)throw Error('SCOPE_DENIED')
  const {view}=resolveAnswer(db,m.context.scope.id,link)
  if(m.revision){
    const prior=recorded(db,m.draftId)
    if(prior?.cursor!==link.cursor||prior.stamp!==link.stamp)throw Error('SOURCE_CHANGED')
  }
  // 转入的定稿作为一条完整输入。其他字段仍由用户填写，删改原输入后不能继续以原件作为该项分工依据。
  if(!m.form.steps.some(step=>step.input===view.text.trim()))
    throw new PlanRuleError('请在一个步骤的输入中保留完整原答复。要改用其他内容，请另拟分工。')
}

/** 必须在首稿写入后、同一受理事务提交前建立唯一关联，任一失败时草案与出处一同回滚。 */
export function recordSource(db:DatabaseSync,draftId:string,link:AnswerLink) {
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  db.prepare('INSERT INTO organization_plan_sources(draftId,cursor,stamp) VALUES(?,?,?)')
    .run(draftId,link.cursor,link.stamp)
}
