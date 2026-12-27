import {isDeepStrictEqual} from 'node:util'
import type {InboxPersonalDetail,InboxTarget} from '../shared/inbox'
import type {InboxSource} from './inboxSource'
import {localDecision} from './dispatch'
import {finalizedAnswer,historyPage} from './history'
import {personalTasks,type PersonalFact} from './inboxDocuments'
import {shortName,titleOf} from './inboxPlan'
import {fingerprint} from './queueRecords'
import {taskStatus} from './task'
import type {Address,Records} from './records'

type Owner=ReturnType<Records['identity']>
type PersonalTarget=Extract<InboxTarget,{page:'chat'|'personal'}>
type Context={records:Records,owner:Owner,target?:PersonalTarget}
type Entry={source:InboxSource,detail?:InboxPersonalDetail,outcome?:string}

/** 整个列表或一次定位只看一个数据库快照。已有外层读事务时不再开启事务，也不触发资料复检。 */
function read<T>(records:Records,query:()=>T):T {
  return records.db.isTransaction?query():localDecision(records,false,query)
}

/** 失权或来源不完整只撤下对应事项，不能牵连其他聊天。存储异常须继续报告，不能假装没有待办。 */
function visible<T>(query:()=>T):T|undefined {
  try {return query()}
  catch (error) {
    if (error instanceof SyntaxError) return
    if (error instanceof Error&&['SCOPE_DENIED','REVISION_CONFLICT','SOURCE_CHANGED'].includes(error.message)) return
    throw error
  }
}

/** 由原请求及具体决定构成稳定身份。窗口、聊天草稿修订、提醒次数和临时定位凭据都不参与计数。 */
function project(owner:Owner,fact:PersonalFact):Entry {
  const {scopeId,scope,botId,bot,permission,skillRevision}=owner
  const {kind,reason,at='',progress,target,detail,outcome}=fact
  const title=shortName(fact.title,'个人任务')
  // 个人和组织范围可同号，共用的资料 Bot 身份也不得带入个人任职许可。
  const decision='personal:'+fingerprint([scopeId,target.chatId,target.attemptId,...fact.key])
  const revision=fingerprint([botId,permission,skillRevision,kind,fact.stamp])
  // 列表只保留任务标题和状态。原文、引用及决定结果仅在受权的单项查询中传回。
  const group=kind==='running'?'running':kind==='recent'?'recent':'pending'
  const version=target.page==='personal'?target.version:undefined
  const source:InboxSource={scopeId,scopeName:shortName(scope,'个人空间'),botId,botName:shortName(bot,'资料 Bot'),title,kind,group,version,
    decision,revision,reason,at,progress,target}
  return {source,detail:detail&&{title,status:reason,version,...detail},outcome}
}

/** 仅从有权查看的原问答提取失败及未知状态。此服务不持有实时投递，旧 running 与不完整终态均待核实。 */
function questions({records,owner,target}:Context):PersonalFact[] {
  const {scopeId,botId}=owner
  const rows=records.db.prepare(`SELECT h.chat,h.attemptId,h.cursor,a.state,
      CASE WHEN ${finalizedAnswer} THEN 1 ELSE 0 END AS complete
    FROM visible_history h JOIN attempts a ON a.id=h.attemptId AND a.scope=h.scope AND a.chat=h.chat
    WHERE h.scope=? AND h.bot=? AND h.skill=? AND h.skillRevision=? AND (? IS NULL OR h.attemptId=?)
    AND (a.state IN ('running','failed','unknown') OR (a.state='completed' AND NOT (${finalizedAnswer})) OR ?)`)
    .all(scopeId,botId,owner.skill,owner.skillRevision,target?.attemptId??null,target?.attemptId??null,Number(!!target))
  // 不向页面转交历史正文或引擎异常原文，具体问题只供单项回查。
  const result:PersonalFact[]=[]
  for (const row of rows) {
    const chatId=String(row.chat),attemptId=String(row.attemptId)
    const base:PersonalFact={target:{page:'chat',chatId,attemptId},key:['question'],kind:'unknown',
      title:'个人资料问答',reason:'回答未核实，未重新发送。'}
    // 只有按原编号查到明确终态才能解释旧通知。正常完成或停止的聊天不成为新的待办。
    if (row.complete||row.state==='stopped'||row.state==='failed') {
      if (target) result.push({...base,outcome:row.complete?'原问答已完成。':row.state==='stopped'?'原问答已停止。':'原问答已失败。'})
      if (row.state!=='failed') continue
      base.kind='failure'
      base.reason='回答失败，已保留原问题。'
    }
    // 总览不批量取消息内容。点击后沿用原历史的序号缺口及任职检查，只取命中条目。
    if (target) {
      const page=historyPage(records.db,{scopeId,chatId},Number(row.cursor)+1)
      const item=page.items.find(item=>item.attemptId===attemptId)
      if (!item||item.state!==(base.kind==='failure'?'failed':'unknown')) continue
      base.detail={body:item.question,evidence:[item.engine,item.text?'已记录片段，尚非定稿':'尚无定稿']}
    }
    result.push(base)
  }
  return result
}

/** 只计有正式修订的未派发草案。快捷建议和取消占位不产生待办，另一次改稿也不能承接旧卡片。 */
function draftFact(records:Records,address:Address,attemptId:string,selection?:PersonalTarget):PersonalFact[] {
  const status=taskStatus(records,address,attemptId)
  const {chatId}=address
  const draft=status.draft
  if (!draft) {
    // 确认与取消都会清空草案，必须先排除已经生成正式任务的情况。
    if (selection?.page!=='personal'||!selection.version||status.revision!==selection.version+1) return []
    const task=records.db.prepare('SELECT 1 FROM local_tasks WHERE scope=? AND chat=? AND sourceAttempt=? AND revision=?')
      .get(address.scopeId,chatId,attemptId,selection.version)
    if (task) return []
    return [{target:{page:'personal',chatId,attemptId,version:selection.version},key:['draft',selection.version],
      kind:'dispatch',title:'个人任务草案',reason:'',outcome:'原草案已取消。'}]
  }
  const {revision:version,goal,criteria,engine,sources}=draft
  const target={page:'personal' as const,chatId,attemptId,version}
  const title=titleOf(goal,'个人任务草案',[{input:draft.message}])
  return [{target,key:['draft',version],kind:'dispatch',title,reason:'草案已保存，尚未确认派发。',
    detail:selection?{body:goal,evidence:['验收条件　'+criteria,engine,'引用 '+sources.length+' 处']}:undefined}]
}

/** 定位时只查该答复，不能从同名草案或另一个聊天补齐来源。未保存的建议和记忆提议均不计入派发。 */
function drafts({records,owner,target}:Context):PersonalFact[] {
  const {scopeId}=owner
  const rows=records.db.prepare(`SELECT chat,attemptId FROM task_drafts WHERE scope=? AND
    (payload IS NOT NULL OR ? IS NOT NULL) AND (? IS NULL OR attemptId=?)`)
    .all(scopeId,target?.attemptId??null,target?.attemptId??null,target?.attemptId??null)
  return rows.flatMap(row=>visible(()=>draftFact(records,{scopeId,chatId:String(row.chat)},String(row.attemptId),target))??[])
}

/** 一项已确认任务可以有多个受理回执。仅使用第一份回执定位，同一来源答复的不同任务独立核权。 */
function tasks({records,owner,target}:Context):PersonalFact[] {
  const rows=records.db.prepare(`SELECT t.chat,t.sourceAttempt,
    (SELECT requestId FROM task_receipts r WHERE r.task=t.id ORDER BY r.rowid LIMIT 1) AS confirmationId
    FROM local_tasks t WHERE t.scope=? AND t.permission=? AND (? IS NULL OR t.sourceAttempt=?)`)
    .all(owner.scopeId,owner.permission,target?.attemptId??null,target?.attemptId??null)
  return rows.flatMap(row=>{
    if (!row.confirmationId) return []
    const address={scopeId:owner.scopeId,chatId:String(row.chat)}
    return visible(()=>personalTasks(records,address,String(row.confirmationId),String(row.sourceAttempt),target))??[]
  })
}

/** 只接受本服务已有的来源引用。入口、任职、原对象和有效版本都相符才能返回原件或已核实的结果。 */
function lookup(records:Records,prior:InboxSource,settled:boolean) {
  const {target}=prior
  if (target.page!=='chat'&&target.page!=='personal') return
  return read(records,()=>visible(()=>{
    const owner=records.locate({scopeId:prior.scopeId,chatId:target.chatId})
    if (owner.botId!==prior.botId) return
    // 按旧目标重新投影，不能因另一个合法目标共用聊天编号而替换引用。
    const context={records,owner,target}
    const facts=target.page==='chat'?questions(context):target.confirmationId?tasks(context):
      [...drafts(context),...tasks(context)]
    return facts.map(fact=>project(owner,fact)).find(({source,outcome})=>!!outcome===settled&&
      source.decision===prior.decision&&source.revision===prior.revision&&isDeepStrictEqual(source.target,target))
  }))
}

/** 仅使用当前试验库中的个人表，组织任职不能替代资料聊天的独立权限。不写入提醒或读取任何文件。 */
export function personalSources(records:Records):InboxSource[] {
  return read(records,()=>{
    const owner=visible(()=>records.identity())
    if (!owner) return []
    const context={records,owner}
    return [...questions(context),...drafts(context),...tasks(context)]
      .filter(fact=>!fact.outcome).map(fact=>project(owner,fact).source)
  })
}

/** 旧入口只返回已证实的决定，不退回最新版。权限失效、证据不完整和未决均不提供结果。 */
export function personalOutcome(records:Records,prior:InboxSource):string|undefined {
  return lookup(records,prior,true)?.outcome
}

/** 点击定位才返回单份原文与证据。过期、已处理或失权时不返回任何缓存正文。 */
export function personalDetail(records:Records,source:InboxSource):InboxPersonalDetail|undefined {
  return lookup(records,source,false)?.detail
}
