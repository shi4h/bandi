import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import type {PlanCommand,PlanProgress} from '../shared/plan'
import type {AuthKey} from './authContext'
import {verifySampleChange} from './planWork'
import {fingerprint,items} from './queueRecords'
import {checkSource,confirmedPlan,stepSources} from './queueSource'
import {runLoginFormChecks} from './reviewChecks'

type Command=Extract<PlanCommand,{kind:'checkLoginForm'}>
type Binding={key:AuthKey,draftId:string,original:string,receipt:string,header:()=>string}
type Session=Binding&{ticket:string;stamp:string;acceptance:string}
const sessions=new WeakMap<DatabaseSync,Session|null>()
const required=['columns','fields','blankName','blankPhone','empty','login','wrong','before','expiry','after','resend']

/** 由专用宿主仅在首次建库时开启。旧库、个人对话、脚本伪造的任务号均不能单独取得一次检查资格。 */
export function enableLoginForm(db:DatabaseSync) {
  if(sessions.has(db)||db.isTransaction)throw Error('SCOPE_DENIED')
  sessions.set(db,null)
}

/** 从同一登记、原线程已停止及独立接收三份事实回到第二版。只接受同一草案和原验收条件，换任或改版须从头核实。 */
function basis(db:DatabaseSync,input:Binding,files:boolean) {
  const {key:{scopeId,taskId,stepId,version},draftId,original,receipt}=input
  const row=db.prepare(`SELECT version,draftId,review,mapping,requestId FROM plan_versions
    WHERE scope=? AND taskId=? ORDER BY version DESC LIMIT 1`).get(scopeId,taskId)
  if(!row||version!==2||row.version!==version||row.draftId!==draftId)throw Error('REVISION_CONFLICT')
  const events=db.prepare(`SELECT kind,version,requestId,proof FROM plan_events WHERE scope=? AND taskId=?
    AND draftId=? AND kind<>'verified' ORDER BY rowid`).all(scopeId,taskId,draftId)
  if(events.map(e=>e.kind).join(',')!=='recorded,stopped,received,included'||events[0].requestId!==original)
    throw Error('REVISION_CONFLICT')
  // 真接收的证明仍属于第一版。只允许在用户已单独确认新方案后登记本机模拟结果。
  const supplement='仅模拟短信，验证码 5 分钟有效'
  for(const event of events.slice(1)){
    const proof=JSON.parse(String(event.proof))
    if(proof.original!==original)throw Error('REVISION_CONFLICT')
    if(event.kind==='included'){
      if(event.version!==version||proof.supplement?.body!==supplement)throw Error('REVISION_CONFLICT')
    }else if(event.version!==1||proof.origin!=='project'||proof.writeReceipt!==receipt)throw Error('SCOPE_DENIED')
  }
  // 验收范围必须正好是两个受影响步骤。修改了输入、交付、依赖或新增验收项，不能继续使用这套固定虚构用例。
  const plan=confirmedPlan({review:row.review,mapping:row.mapping}),{acceptance}=plan.review.snapshot.form
  if(acceptance!=='登录表单可校验本地虚构输入。 '+supplement||plan.ids.size!==2||plan.ids.get('login')!==stepId||
    !isDeepStrictEqual(plan.review.order,['login','check'])||!isDeepStrictEqual(plan.steps.get('check')?.dependsOn,['login']))
    throw Error('SOURCE_CHANGED')
  const steps=stepSources(db,scopeId,taskId)
  const queue=items(db,scopeId).filter(i=>i.taskId===taskId&&steps.some(s=>s.step===i.step))
  if(steps.length!==2||queue.length!==2||queue.some(i=>i.state!=='queued'||i.attemptId||i.approvalId||i.workState!=='waiting'))
    throw Error('SCOPE_DENIED')
  for(const step of steps)checkSource(db,step,files)
  // 只为同一连接保存摘要。命令、路径、备注及验证过程一律不交给窗口。
  return {stamp:fingerprint([row,events,steps,queue,receipt]),acceptance}
}

/** 已签收且新版确认后才登记内存核对号。此时仅保留来源，不运行表单测试，不将确认方案当成用户同意验收。 */
export function offerLoginForm(db:DatabaseSync,input:Binding) {
  if(!sessions.has(db))return
  if(sessions.get(db)||db.isTransaction)throw Error('REVISION_CONFLICT')
  sessions.set(db,{...input,...basis(db,input,true),ticket:randomUUID()})
}

/** 只看本版原件一致的实测记录。首次结果必须由本服务保存，换件、撤权、改版后旧历史可查但当前状态不沿用。 */
function outcome(db:DatabaseSync,session:Session) {
  const {scopeId,taskId,version}=session.key
  return db.prepare(`SELECT e.proof,a.changeRef FROM plan_events e LEFT JOIN plan_sample_artifacts a
    ON a.scope=e.scope AND a.taskId=e.taskId AND a.version=e.version
    AND a.artifactId=json_extract(e.proof,'$.artifactId') AND a.artifactVersion=json_extract(e.proof,'$.artifactVersion')
    WHERE e.scope=? AND e.taskId=? AND e.version=? AND e.draftId=? AND e.kind='verified'`)
    .get(scopeId,taskId,version,session.draftId)
}

/** 三处进度仅返回当前原件检查过的可用操作或实测数量。服务重开、未知样本及失效凭证不恢复验证号。 */
export function loginProgress(db:DatabaseSync,task:{scope:string,taskId:string,version:number}):PlanProgress['loginTrial'] {
  const session=sessions.get(db)
  if(!session||db.isTransaction)return
  const {scopeId,taskId,version}=session.key
  if(scopeId!==task.scope||taskId!==task.taskId||version!==task.version)return
  try {
    if(basis(db,session,true).stamp!==session.stamp)return
    const header=session.header()
    const row=outcome(db,session)
    if(!row)return {ticket:session.ticket}
    // 宿主保存的测试事实与原件完整摘要必须同属这版成果，缺一项、缺一条引用或附加结论均不可沿用。
    const proof=JSON.parse(String(row.proof))
    const expected=fingerprint([session.stamp,header,proof.run,proof.results])
    if(proof.origin!=='login-form'||proof.original!==session.original||proof.changeRef!==expected||
      row.changeRef!==expected||proof.artifactId!==proof.run.attemptId||proof.run.source!=='memory')return
    if(!isDeepStrictEqual(proof.run.checks.map((c:{name:string})=>c.name),required)||
      !proof.run.checks.every((c:{passed:boolean})=>c.passed===true))return
    return {passed:required.length}
  }catch{return}
}

/** 仅在本次主动操作时运行虚构表单，返回短事务里的落库动作。原命令始终过期，既不申请文件修改也不运行外部程序。 */
export function prepareLoginCheck(db:DatabaseSync,cmd:Command,requestId:string) {
  const session=sessions.get(db)
  if(!session||db.isTransaction||cmd.ticket!==session.ticket||session.key.scopeId!==cmd.scopeId||
    session.key.taskId!==cmd.taskId||session.key.version!==cmd.version)throw Error('SCOPE_DENIED')
  if(outcome(db,session)||basis(db,session,true).stamp!==session.stamp)throw Error('REVISION_CONFLICT')
  const header=session.header()
  const run=runLoginFormChecks({header,minutes:5})
  if(!isDeepStrictEqual(run.checks.map(c=>c.name),required)||!run.checks.every(c=>c.passed===true))
    throw Error('OUTCOME_UNKNOWN')
  // 前五项核对写后的表单字段和空值，后六项核对本次五分钟及重发规则。原任务两个受影响步骤各有独立依据。
  const results=['login','check'].map((key,i)=>({key,passed:true,
    evidence:run.checks.slice(i?5:0,i?undefined:5).map(c=>c.observed).join('，')}))
  const changeRef=fingerprint([session.stamp,header,run,results])
  const proof={origin:'login-form',original:session.original,draftId:session.draftId,requestId,taskId:cmd.taskId,
    baseVersion:cmd.version,artifactId:run.attemptId,artifactVersion:1,acceptance:session.acceptance,changeRef,results,run}
  if(session.header()!==header)throw Error('SOURCE_CHANGED')
  // 在原分工幂等事务内保存实际执行结果。重复点击、竞争发布及中途换任均不得留下部分证据。
  return ()=>{
    if(!db.isTransaction||sessions.get(db)!==session||outcome(db,session)||
      basis(db,session,false).stamp!==session.stamp)throw Error('REVISION_CONFLICT')
    db.prepare('INSERT INTO plan_sample_artifacts VALUES(?,?,?,?,?,?)')
      .run(cmd.scopeId,cmd.taskId,cmd.version,proof.artifactId,proof.artifactVersion,changeRef)
    verifySampleChange(db,cmd.scopeId,proof)
    return {notice:'本版模拟表单与验证码检查通过，未发送短信，未执行旧命令。',taskId:cmd.taskId,
      version:cmd.version,changed:cmd.scopeId}
  }
}
