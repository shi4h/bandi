import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import type {AuthKey} from './authContext'
import type {Trial} from './authPolicy'
import type {AuthService} from './authService'
import {observeProjectSignal,stoppedProjectLane} from './planWork'
import {recordProjectChange} from './projectChange'
import {verifyLinks,type ProjectProof} from './projectProof'
import {confirmProjectDraft} from './projectPublication'
import {finish} from './queueFacts'
import {reserveCall,settleCall} from './queueMeter'
import {atomic,fingerprint,itemOf,logEvent} from './queueRecords'
import {original,type Ticket} from './queueSchedule'
import {checkSource} from './queueSource'
import {frozen,isIsolatedProject} from './queueState'

type Request=Trial&{auth:AuthService,key:AuthKey}
type Change=ReturnType<typeof recordProjectChange>
type Session={request:Request,ticket:Ticket,first:ProjectProof,caseId:string,attempt:string,change:Change}

/** 以本次已核实的原生关联生成计划凭证。原生编号和正文不持久化，业务事实分别回指本机尝试及写入。 */
function signal(session:Session,kind:'stopped'|'received',proof:ProjectProof) {
  const {request:{db,key},change}=session
  observeProjectSignal(db,key.scopeId,{taskId:key.taskId,baseVersion:key.version,requestId:randomUUID(),
    draftId:change.draftId,original:change.original,attemptId:change.attemptId,writeReceipt:change.writeReceipt,
    kind,source:fingerprint(proof),call:proof.attemptId})
}

/** 只有已结束的首轮候选、有回执的实际写入和未执行的待批命令能进入安全节点。冻结与接收属于不同事实。 */
export function pauseLogin(request:Request,ticket:Ticket,first:ProjectProof,caseId:string) {
  const {db,key}=request
  if (!isIsolatedProject(db)||first.attemptId!==ticket.id||!/^W17-L-[0-9a-f]{16}$/.test(caseId)) throw Error('SCOPE_DENIED')
  const change=recordProjectChange({...request,attemptId:ticket.id})
  const session={request,ticket,first,caseId,change,attempt:randomUUID()}
  // 原卡登记已经令旧许可失效。仅在核对当前原件、原回执和冻结后才结束宿主工作，不宣称打断了原生回合。
  change.check()
  atomic(db,()=>{
    const {item}=original(db,ticket)
    if (!frozen(item)||item.state!=='running'||item.step!==key.stepId) throw Error('REVISION_CONFLICT')
    checkSource(db,item.source,false)
    finish(db,ticket,'stopped','proposal')
    signal(session,'stopped',first)
    // 本次仅接收补充，无目录、无工具，不复活被冻结的工作。与前一回合共用 A 的额度，独占另一次调用。
    const target={scope:key.scopeId,taskId:key.taskId,sessionId:item.lane,paths:[]}
    if (!reserveCall(db,target,session.attempt)) throw Error('REVISION_CONFLICT')
    logEvent(db,item,'等待接收补充','已核实安全暂停，等待原任职在独立回合确认收到。')
  })
  return new Continuation(session)
}

/** 单独持有本次接收的原始证明。旧回合已结束，接收失败只保留冻结与尚未核实的调用，不会回退到模拟接收。 */
class Continuation {
  private state:'reserved'|'started'|'received'|'closed'='reserved'
  private proof?:ProjectProof
  /** 仅使用正在进行的本批内存凭据，重开时不能从已写记录补发新题。 */
  constructor(private session:Session) {}

  /** 返回无目录接收调用的独立尝试号。它与已冻结的原步骤及本轮题号分别绑定。 */
  get attemptId() {return this.session.attempt}

  /** 核验独立线程与新题投递。启动先计量，当前草案、实际写入或任职变化时拒绝外发。 */
  start(raw:unknown) {
    if (this.state!=='reserved') throw Error('REVISION_CONFLICT')
    const {request:{db},first,attempt,caseId,change}=this.session
    const proof=verifyLinks(raw,attempt,caseId,first)
    atomic(db,()=>settleCall(db,attempt,'started'))
    // 启动后的资格复查不得持有写锁。若复查失败，不开放候选接收或事后重新发送。
    this.state='started'
    change.check()
    this.proof=proof
  }

  /** 逐字段核对新线程明确收到和本次五分钟边界，不能用旧登录结果、任意短信号码或另一线程的回答代替。 */
  receive(raw:unknown) {
    const {request:{db},caseId,attempt,change}=this.session
    const answer={case:caseId,received:true,mode:'mock',seconds:300,validAt299:true,validAt300:false}
    const proof=this.proof
    if (this.state!=='started'||!proof||!isDeepStrictEqual(raw,{...proof,answer})) throw Error('REVISION_CONFLICT')
    // 有效的本批原生终态只证明接收。登记前再查原草案和已写结果，不能随接收自动发布新版。
    change.check()
    atomic(db,()=>{
      settleCall(db,attempt,'ended')
      signal(this.session,'received',proof)
    })
    this.state='received'
  }

  /** 发布前把持久化信号和两次内存原生凭据逐个对照，拒绝错题、替换过的来源或调用计量缺失。 */
  private matches() {
    const {request:{db,key},first,change}=this.session
    const current=this.proof
    if (this.state!=='received'||!current) return false
    // 只按 ended 找计量曾漏掉接收后的会话串换、夹入目录或原停止状态丢失。发布时重用登记阶段的归属检查。
    const lane=stoppedProjectLane(db,key.scopeId,key.taskId,key.stepId,first.attemptId)
    const events=db.prepare(`SELECT e.kind,e.proof FROM plan_events e JOIN queue_calls c
      ON c.attemptId=json_extract(e.proof,'$.call') AND c.scope=e.scope AND c.taskId=e.taskId AND c.state='ended'
      AND c.sessionId=? AND (e.kind='stopped' OR c.paths='[]')
      WHERE e.scope=? AND e.taskId=? AND e.draftId=? AND e.kind IN ('stopped','received') ORDER BY e.rowid`)
      .all(lane,key.scopeId,key.taskId,change.draftId)
    // 停止绑定已核实的提议，接收绑定无目录新线程。额外字段也不能被带进后续复核。
    return events.length===2&&[first,current].every((receipt,i)=>{
      const row=events[i]
      const expected={origin:'project',original:change.original,attemptId:first.attemptId,writeReceipt:change.writeReceipt,
        source:fingerprint(receipt),call:receipt.attemptId}
      return row.kind===(i?'received':'stopped')&&isDeepStrictEqual(JSON.parse(String(row.proof)),expected)
    })
  }

  /** 只接受独立的确认动作。原分工服务发布新版后执行内存边界核对，不发短信、不调度下游。 */
  confirm() {
    const {request:{db,key},change}=this.session
    const verify=()=>this.matches()
    // 只允许本轮原卡同步发布；普通窗口即使持有两条历史回执，也无法绕过当前授权、原件和计量核实。
    const result=confirmProjectDraft(db,{scope:key.scopeId,taskId:key.taskId,baseVersion:key.version,
      draftId:change.draftId,original:change.original,verify},()=>change.confirm(verify))
    this.state='closed'
    return result
  }

  /** 未确认就断管时保留原调用及草案，不能制造停止、接收或已纳入事实，也不能在当前对象继续提交。 */
  lost() {
    if (this.state==='closed') return
    const {request:{db},ticket}=this.session
    // 重开可能比断管更早。先撤销当前对象的资格，旧连接已关闭时不再补写事件，也不借新库释放原占用。
    this.state='closed'
    if (!db.isOpen) return
    logEvent(db,itemOf(db,ticket.itemId),'补充核对中断','请核对原登记及接收结果，不会补发。')
  }
}
