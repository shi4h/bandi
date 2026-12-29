import type {DatabaseSync} from 'node:sqlite'
import {projectReturn,reviewCommand,type ReviewAnswer,type ReviewDesk,type ReviewTarget} from '../shared/review'
import {controlledDelivery,deliveryBlock,handoffBlock,manualDelivery,returnForSupplement,verifyDeliveryReturn} from './projectDelivery'
import {authorizeReview,snapshotInput,type ReviewHost} from './reviewAccess'
import {compareColumns,confirmColumns,decisionProof,verifyColumns} from './reviewColumns'
import {approvedTest,freshEdition,handoff,testCurrent,validateApproval,verifyEvidence,verifyTest} from './reviewEvidence'
import {opinions,reviewPage} from './reviewProjection'
import {endDevelopment,reviewBlock,runReviewStep} from './reviewQueue'
import {binding,editions,replayReview,saveDecision,saveEdition,
  type Evidence,type ReviewBinding,type ReviewDecision} from './reviewRecords'
import {runReviewSession} from './reviewSession'
import {reviewSnapshot,verifySnapshot,type ReviewSnapshot} from './reviewSnapshot'
import {atomic,fingerprint} from './queueRecords'

type Config=ReviewHost&{owner:(scopeId:string,secondary:boolean)=>string,notify:(scopeId:string)=>void}
type Located={source:ReviewBinding,desk:ReviewDesk,row?:Evidence}
const codes=['SCOPE_DENIED','SOURCE_CHANGED','SOURCE_LIMIT','SOURCE_UNSUPPORTED','REVISION_CONFLICT',
  'REQUEST_CONFLICT','OUTCOME_UNKNOWN','INVALID_REQUEST']

/** 审批成功到准备首版之间可能重存同一模板。旧回执仍可查，原文件身份或执行条件变化时须撤下准备入口。 */
function initialBlock(host:ReviewHost,proof:ReturnType<typeof approvedTest>) {
  if (!proof) return ''
  try {
    validateApproval(host,proof)
    return ''
  } catch (error) {
    // 只有原件变化给出现场提示。失权或凭证损坏必须由原有错误分支拒绝，不能当成普通换版。
    if (!(error instanceof Error)||error.message!=='SOURCE_CHANGED') throw error
    return '原件或测试条件已变化。请保留后续编辑，返回原步骤核对操作记录。旧回执不能用于准备首版。'
  }
}

/** 重新比较只针对本次选入的文件。列顺序与空值位置共用一份映射，涉及两者的输入变化须共同验证。 */
function difference(old:ReviewSnapshot,next:ReviewSnapshot) {
  const changed=new Set<string>()
  for (const repo of next.repos) {
    const prior=old.repos.find(item=>item.id===repo.id)
    if (!prior||prior.checkout!==repo.checkout||prior.head!==repo.head) changed.add(repo.name+'基线或检出')
    // 同名重建或时间变化也视为新原件。未选文件不参加本次对照，不扩大测试到登录或其他项目。
    for (const file of repo.files) if (prior?.files.find(item=>item.path===file.path)?.version!==file.version)
      changed.add(repo.name+' / '+file.path)
  }
  // 只保存变化事实。复测要求由当前阶段决定，完成后不能继续提示用户重复执行。
  return changed.size?[...changed].join('、')+'已变化。':'已重新取得两份检出。'
}

/** 固定内存用例也须从原任务取得一次新的开发尝试。复测只验证选入的映射或模拟登录，不发命令或写文件。 */
function testEdition(db:DatabaseSync,source:ReviewBinding,row:Evidence):Evidence {
  const run=()=>testCurrent(source,row)
  const outcome=runReviewStep(db,source.target,'developer',run)
  return {...row,test:outcome.result,testAttempt:outcome.attemptId,testStamp:row.stamp,stage:'ready'}
}

/** 从原分工推进当前成果。专用首版只允许本人退回，普通演练保留模拟交接，各项决定仍独立核对。 */
function advance(db:DatabaseSync,source:ReviewBinding,row:Evidence,cmd:ReviewDecision):Evidence {
  if (source.origin==='project'&&row.version===1) return returnForSupplement(db,source,row,cmd)
  // 旧流程将首项核对推迟到整版复核之后。仅明确选择本版对照时允许先核 01，仍须另外点击补测。
  if (row.stage==='testing'&&cmd.op==='resolve') return confirmColumns(row,cmd)
  if (cmd.op==='test') {
    if (row.columns&&!row.columns.confirmed) throw Error('REVISION_CONFLICT')
    const tested=testEdition(db,source,row)
    return row.columns?{...tested,columns:{...row.columns,tested:decisionProof(cmd)}}:tested
  }
  if (cmd.op==='handoff') {
    // 普通服务不持有专用传输许可。即使其他入口绕过外层分发，也不能让模拟结果占用真实复核名额。
    if (source.origin==='project') throw Error('REVISION_CONFLICT')
    verifyTest(db,source,row)
    const input=handoff(source,row)
    const call=runReviewStep(db,source.target,'reviewer',()=>runReviewSession(input))
    return {...row,session:call.result,attemptId:call.attemptId,stage:'reviewed'}
  }
  // 所有以复核为依据的决定都反查同一份输入、回执和执行尝试。未运行或跨版测试没有人工放行入口。
  verifyEvidence(db,source,row)
  const at=new Date().toISOString()
  if (cmd.op==='resolve') {
    const issue=opinions(source,row).find(item=>item.item===cmd.item)
    if (!issue?.verified||issue.resolvedAt) throw Error('REVISION_CONFLICT')
    return {...row,resolved:{...row.resolved,[cmd.item]:at}}
  }
  // 必须项由原任务决定，页面不能把它们改为可选。登录的修改意见由本人填写，不凭空生成。
  if (opinions(source,row).some(issue=>!issue.verified||!issue.resolvedAt)) throw Error('REVISION_CONFLICT')
  if (cmd.op==='submit') return {...row,stage:'submitted',submittedAt:at}
  if (!row.submittedAt) throw Error('REVISION_CONFLICT')
  if (cmd.op==='accept') return {...row,stage:'accepted',decidedAt:at}
  if (cmd.op!=='return'||source.kind==='login'&&!cmd.reason) throw Error('INVALID_REQUEST')
  const required=source.kind==='export'?projectReturn:''
  return {...row,stage:'returned',decidedAt:at,reason:[required,cmd.reason].filter(Boolean).join(' ')}
}

/** 原项目内只读核对或明确操作。外部 Git 读取不占写锁，回到写事务再查本版、原窗口、任职和请求去重。 */
export class ReviewService {
  private closed=false
  /** 宿主提供隔离两仓、已核实的 Git 及当前窗口身份。页面不能设定本机目录、工具、任职与结果。 */
  constructor(private host:Config) {}

  /** 只按当前窗口和原任务核对。专用交接由宿主另行授权，不让普通重放或任一窗口尝试模拟复核。 */
  async handle(raw:unknown,secondary=false):Promise<ReviewAnswer> {
    const parsed=reviewCommand.safeParse(raw)
    if (!parsed.success) return {requestId:'',error:'INVALID_REQUEST'}
    const cmd=parsed.data,{requestId,target}=cmd
    try {
      const current=this.locate(target,secondary)
      if (cmd.op==='handoff'&&(current.source.origin==='project'||cmd.manualReview)) throw Error('REVISION_CONFLICT')
      if (cmd.op==='read'||replayReview(this.host.db,cmd)) return {requestId,desk:current.desk}
      this.allowed(current,cmd)
      // 只有准备和重取要求重新读取两仓对象。其余动作只比较已检查过的精确现场，不能从窗口提交快照。
      const create=cmd.op==='prepare'||cmd.op==='rebase'
      const candidate=create?await this.prepare(current,cmd,secondary):undefined
      const fresh=create?this.locate(target,secondary):current
      if (!replayReview(this.host.db,cmd)) {
        this.allowed(fresh,cmd)
        this.commit(fresh,cmd,secondary,candidate)
        this.host.notify(target.scopeId)
      }
      return {requestId,desk:this.locate(target,secondary).desk}
    } catch (error) {
      // 原生错误可能包含临时路径和检出信息，不能下发。写入回执不明时只重读，禁止自动重复复核或验收。
      const code=error instanceof Error?error.message:''
      return {requestId,error:codes.includes(code)?code:'OUTCOME_UNKNOWN'}
    }
  }

  /** 所见即本次决定对象。重放在调用方先查原请求，改变参数或继续沿用旧按钮都须拒绝。 */
  private allowed(current:Located,cmd:ReviewDecision) {
    if (cmd.stamp!==current.desk.stamp||!current.desk.available.includes(cmd.op)) throw Error('REVISION_CONFLICT')
  }

  /** 复核窗口身份与原角色。重载、切回总览或副窗换项目都不能把异步取得的文件交给另一个入口。 */
  private owner(source:ReviewBinding,secondary:boolean) {
    if (this.closed) throw Error('OUTCOME_UNKNOWN')
    return this.host.owner(source.target.scopeId,secondary)
  }

  /** 用原始归属和有效回执生成当前窗口视图。专用版先检查此连接用途，防止重开到普通入口后误发模拟交接。 */
  private locate(target:ReviewTarget,secondary:boolean):Located {
    if (this.closed) throw Error('OUTCOME_UNKNOWN')
    const {db}=this.host,source=binding(db,target)
    const project=controlledDelivery(db,source)
    const owner=this.owner(source,secondary)
    authorizeReview(db,source,true)
    const items=editions(db,source)
    // 退回后每次办理由原决定追溯首版，已有二版或交接结果也不能跳过丢失的退回回执。
    if (project&&(items.length>1||items[0]?.stage==='returned')) verifyDeliveryReturn(db,source,items)
    let row=items.at(-1)
    if (row&&this.invalidate(source,row)) {
      // 文件变化若在答复时才被发现，同样先撤下旧决定，再让用户选择是否重新取证。
      row=editions(db,source).at(-1)!
      items[items.length-1]=row
      this.host.notify(target.scopeId)
    }
    // 测试已回传但缺开发回合结束凭证时，卡片、详情和交接三个入口均只允许核实，不能再次消耗复核名额。
    if (row?.stage==='testing') verifyColumns(db,source,row)
    if (row?.stage==='ready') verifyTest(db,source,row)
    if (row&&['reviewed','submitted','accepted'].includes(row.stage)) verifyEvidence(db,source,row)
    const proof=!row&&source.kind==='export'?approvedTest(db,source):undefined
    // 失联后先展示真实队列阻碍。只有原本可交接的二版再核对本窗专用通道，历史和已签收记录仍可查看。
    const block=deliveryBlock(source,row)||reviewBlock(db,source,row)||handoffBlock(db,source,row,secondary)||initialBlock(this.host,proof)
    const desk=reviewPage(source,items,owner,proof?fingerprint(proof.approval):'',block)
    // 仅在原手动连接上说明用例与两次挑战。断开后即使仍能查看退回记录，也不能再次请求提供文件。
    const manual=manualDelivery(db,source)
    if(manual&&row?.version===1&&row.stage==='returned'&&!block&&(secondary||!manual.available(target))) {
      desk.available=[]
      desk.notice='本次手动交付通道已关闭。保留首版记录，不会补发。'
    } else if(manual&&desk.available.length)desk.manualUntil=manual.until
    return {source,desk,row}
  }

  /** 已交付的历史不因后续编辑被改写。待办理记录现场变化则永久失效，恢复同名同内容也须重新取证。 */
  private invalidate(source:ReviewBinding,row:Evidence) {
    if (!row.snapshot||['stale','accepted','returned'].includes(row.stage)) return false
    const {db}=this.host
    try {
      const input=snapshotInput(this.host,source,()=>authorizeReview(db,source))
      verifySnapshot(input,row.snapshot)
      return false
    } catch (error) {
      if (!(error instanceof Error)||!['SOURCE_CHANGED','SOURCE_UNSUPPORTED','SOURCE_LIMIT'].includes(error.message)) throw error
      atomic(db,()=>saveEdition(db,source,{...row,stage:'stale'},row))
      return true
    }
  }

  /** 只检查本连接有权办理的原任务快照。未登记的专用包与普通演练包不能互借总览入口访问原文件。 */
  sweep(scopeId?:string) {
    if (this.closed) return
    const {db}=this.host
    const rows=db.prepare(`SELECT scope AS scopeId,taskId,planVersion AS version FROM review_versions
      WHERE stage NOT IN ('stale','returned','accepted') AND (? IS NULL OR scope=?)`).all(scopeId??null,scopeId??null)
    for (const target of rows) {
      try {
        const source=binding(db,target as ReviewTarget)
        if (source.kind!=='export') continue
        controlledDelivery(db,source)
        authorizeReview(db,source)
        const row=editions(db,source).at(-1)
        if (row&&this.invalidate(source,row)) this.host.notify(source.target.scopeId)
      } catch {
        // 失权的卡片由原任务投影撤下，不能为取得摘要改查同名目录，亦不阻塞其他项目。
      }
    }
  }

  /** 首版附上实际批准的本机回执。专用二版只允许补充约定用例，普通演练仍按原规则重新取证。 */
  private async prepare(current:Located,cmd:ReviewDecision,secondary:boolean) {
    const {source,row}=current
    const version=cmd.op==='rebase'?row!.version:(row?.version??0)+1
    // 首版、重开和普通演练不能借手动按钮取得写权限。缺少本人选用固定样本的原决定，同样不可准备手动二版。
    const manual=manualDelivery(this.host.db,source)
    const provide=cmd.op==='prepare'&&cmd.provideExample===true
    const compare=cmd.op==='prepare'&&cmd.compareColumns===true
    if(provide!==!!(manual&&version===2)||provide&&secondary||compare&&!provide)throw Error('SCOPE_DENIED')
    if (source.kind==='login') return freshEdition(source,version)
    const {db}=this.host,owner=this.owner(source,secondary)
    const input=snapshotInput(this.host,source,()=>{
      if (owner!==this.owner(source,secondary)) throw Error('SCOPE_DENIED')
      authorizeReview(db,source)
    })
    // 先复核已退回的原件，才允许外层提供唯一的虚构文件。无路径或正文参数，失联、重送和重开都不补写。
    if(provide&&manual) {
      if(row?.stage!=='returned'||!row.snapshot||!manual.available(source.target))throw Error('SCOPE_DENIED')
      const expected=row.snapshot
      /** 外层独占提供固定样本期间也可能被撤权、替换原件或损坏退回凭据。两侧都查原决定，不能因已有新文件恢复资格。 */
      function verifyReturn() {
        const items=editions(db,source)
        if(items.length!==1||fingerprint(items[0])!==fingerprint(row))throw Error('OUTCOME_UNKNOWN')
        verifyDeliveryReturn(db,source,items)
        verifySnapshot(input,expected)
      }
      verifyReturn()
      await manual.provide()
      if(!manual.available(source.target))throw Error('OUTCOME_UNKNOWN')
      verifyReturn()
    }
    // Git 查询前后都对照现有许可，防止两个窗口之间以同名文件替换实际测试时的输入。
    const snapshot=await reviewSnapshot(input,version===1?1:2)
    // 退回后若仅比对二版字节，同内容重存也会套用首版写入回执。复核原检出与已批文件，不把新增用例算作旧文件。
    if (source.origin==='project'&&row) {
      if (row.version!==1||row.stage!=='returned'||!row.snapshot) throw Error('REVISION_CONFLICT')
      verifySnapshot(input,row.snapshot)
    }
    const next=freshEdition(source,version,snapshot)
    // 只有补样与本轮两仓取证都成功才生成对照，既不调用测试命令，也不把首版结果写入本版。
    if(compare)next.columns=compareColumns(source,next,decisionProof(cmd))
    if (row) {
      if (cmd.op==='rebase') next.change=difference(row.snapshot!,snapshot)
      return next
    }
    const {test,approval,write}=validateApproval(this.host,approvedTest(db,source))
    if (snapshot.repos[0].files[0].content!==write.spec.patch) throw Error('SOURCE_CHANGED')
    return {...next,stage:'ready' as const,test,approval,testStamp:next.stamp}
  }

  /** 文件复核后持锁重查原绑定、本人退回和待办印记，避免同时准备、抢答、撤回或退出造成额外版本。 */
  private commit(current:Located,cmd:ReviewDecision,secondary:boolean,candidate?:Evidence) {
    const {db}=this.host,{source,row}=current
    const snapshot=candidate?.snapshot??row?.snapshot
    if (snapshot) verifySnapshot(snapshotInput(this.host,source,()=>authorizeReview(db,source)),snapshot)
    atomic(db,()=>{
      if (replayReview(db,cmd)) return
      authorizeReview(db,source)
      const items=editions(db,source),proof=!row?approvedTest(db,source):undefined
      // 首版退回与随后的补测分属两次明确决定。准备期间若绑定被换或原意见缺失，不能另建或核销二版。
      if (controlledDelivery(db,source)) {
        if (fingerprint(binding(db,cmd.target))!==fingerprint(source)) throw Error('SCOPE_DENIED')
        if (items.length>1||items[0]?.stage==='returned') verifyDeliveryReturn(db,source,items)
      }
      // 入锁后重建完整核对号，不能依据上个异步查询返回的可用按钮核销决定。
      const latest=items.at(-1)
      // 本人核对或补测入锁后再读一次分段依据，防止核对后事件失效却仍能领取测试额度。
      if(latest?.stage==='testing')verifyColumns(db,source,latest)
      const desk=reviewPage(source,items,this.owner(source,secondary),proof?fingerprint(proof.approval):'',
        deliveryBlock(source,latest)||reviewBlock(db,source,latest)||handoffBlock(db,source,latest,secondary))
      this.allowed({source,row,desk},cmd)
      if (!row&&candidate?.approval&&proof) endDevelopment(db,source.target,proof.command.context.attemptId)
      const next=candidate??advance(db,source,row!,cmd)
      saveEdition(db,source,next,candidate?undefined:row)
      saveDecision(db,cmd,next,row)
    })
  }

  /** 宿主关闭后使正在等待 Git 的请求失去决定资格，重开后只读取同次演练已经保存的记录。 */
  close() {this.closed=true}
}
