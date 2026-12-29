import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import {assessQuestion,questionEngine} from './admission'
import {beginHistory,type Configuration} from './history'
import type {PreparedInput} from './input'
import {memoryCurrent,prepareQuestionInput} from './memoryInput'
import type {Address,Records} from './records'

type Intent=Address & {
  requestId:string; reviewId?:string; revision:number; permission:number; skillRevision:number; engine:PreparedInput['engine']
}
type Target=Parameters<typeof assessQuestion>[0]

const submission=z.strictObject({
  requestId:z.uuid(),reviewId:z.uuid().optional(),scopeId:z.uuid(),chatId:z.uuid(),revision:z.int().nonnegative(),
  permission:z.int().positive(),skillRevision:z.int().positive(),engine:questionEngine
})

/** 按原意图查回执，先复验访问权。新草稿或已替换文件不影响旧记录查询，缺失映射也不能再启动一次。 */
function previous(records:Records,intent:Intent,digest:string) {
  const {requestId,scopeId,chatId}=intent
  const current=records.locate(intent)
  const receipt=records.db.prepare('SELECT digest,revision FROM receipts WHERE id=?').get(requestId)
  if (!receipt) return
  if (receipt.digest!==digest) throw Error('REQUEST_CONFLICT')
  // 任职或能力重配后不沿用前一版本的可见性，与历史回查采用相同边界。
  if (current.permission!==intent.permission || current.skillRevision!==intent.skillRevision)
    throw Error('SCOPE_DENIED')
  // 可读回执必须同时对应本范围的历史与尝试，不能猜测最新的一条。
  const row=records.db.prepare(`SELECT a.id FROM chat_history h JOIN attempts a
    ON a.id=h.attemptId AND a.scope=h.scope AND a.chat=h.chat
    WHERE h.requestId=? AND h.scope=? AND h.chat=?`).get(requestId,scopeId,chatId)
  if (!row) throw Error('OUTCOME_UNKNOWN')
  return {requestId,attemptId:String(row.id),revision:Number(receipt.revision),first:false}
}

/** 按当次意图、目标和实测包核对权限，返回可登记的配置及本地复核用的证据摘要。缺证时不读取文件。 */
function authorize(intent:Intent,target:Target,evidence:unknown) {
  if (target.scopeId!==intent.scopeId) throw Error('SCOPE_DENIED')
  if (!target.current || target.engine!==intent.engine) throw Error('CAPABILITY_UNVERIFIED')
  // 直接受理也可能绕过窗口预检。旧配置与旧报告即使彼此匹配，仍无权处理新任职的输入。
  if (target.current.permissionRevision!==String(intent.permission)) throw Error('REVISION_CONFLICT')
  const {proofKey}=assessQuestion(target,evidence)
  if (!proofKey) throw Error('CAPABILITY_UNVERIFIED')
  const {profileRef,policyRevision,clientVersion,model}=target.current
  return {proofKey,config:{profileRef,policyRevision,clientVersion,model}}
}

/** 仅比较本地状态，不持有写锁访问文件。记忆撤销不会改变聊天修订，必须在同一事务中再查决定。 */
function checkCurrent(records:Records,input:PreparedInput) {
  const state=records.locate(input)
  // 事务内仍按原聊天重核，不能用其他未受限对话的路由、预览或旧能力决定替代这次授权。
  if(state.isolation==='system'||input.requireSystemIsolation)throw Error('CAPABILITY_UNVERIFIED')
  if (state.pending) throw Error('OUTCOME_UNKNOWN')
  if (!memoryCurrent(records,input,true)) throw Error('MEMORY_UNAVAILABLE')
  if (state.revision!==input.revision || state.permission!==input.permission ||
      state.skillRevision!==input.skillRevision || state.botId!==input.botId ||
      state.skill!==input.skill || state.draft.body!==input.question ||
      state.target.engine!==input.engine || state.target.model!==(input.requestedModel??'')) throw Error('REVISION_CONFLICT')
}

/** 在同一事务中记录一次本地受理和对应输入。running 表示本地占用，模型调用计数仍为零。 */
function record(records:Records,requestId:string,digest:string,input:PreparedInput,config:Configuration) {
  const {db}=records
  const {scopeId,chatId}=input
  const revision=input.revision+1,attemptId=randomUUID()
  db.prepare('INSERT INTO receipts(id,digest,revision,scope,chat) VALUES(?,?,?,?,?)')
    .run(requestId,digest,revision,scopeId,chatId)
  // 先登记尝试再绑定历史，两者任一失败都不得向调用方返回已受理。
  db.prepare("INSERT INTO attempts(id,scope,chat,state,calls) VALUES(?,?,?,'running',0)")
    .run(attemptId,scopeId,chatId)
  beginHistory(db,{requestId,scopeId,chatId,attemptId},input,config)
  // 只保留本题提供给模型的相对路径，受理失败时随聊天一并回滚。
  if(input.project)db.prepare('INSERT INTO local_projects.reads(attempt,files) VALUES(?,?)')
    .run(attemptId,JSON.stringify(input.project.files.map(file=>file.path)))
  // 只清除该修订已受理的文字、单次覆盖和引用，保留其他聊天及后续输入。
  const saved=db.prepare("UPDATE chats SET revision=?,body='',engine='' WHERE scope=? AND id=? AND revision=?")
    .run(revision,scopeId,chatId,input.revision)
  if (!saved.changes) throw Error('REVISION_CONFLICT')
  db.prepare('DELETE FROM sources WHERE scope=? AND chat=?').run(scopeId,chatId)
  return {requestId,attemptId,revision,first:true}
}

/** 由正式窗口按提交的核对标识找回原意图。重启后只凭本地原回执核实，不重新读取文件或创建尝试。 */
export function previousQuestion(records:Records,action:Address & {requestId:string;revision:number;reviewId:string}) {
  const {requestId,scopeId,chatId,revision,reviewId}=action
  const row=records.db.prepare(`SELECT permission,skillRevision,engine FROM chat_history
    WHERE requestId=? AND scope=? AND chat=?`).get(requestId,scopeId,chatId)
  if (!row) return
  // 所有提交字段按受理时的同一顺序重新计算。旧编号配新核对、改修订或换任均不得命中。
  const request=submission.parse({requestId,reviewId,scopeId,chatId,revision,...row})
  const digest=createHash('sha256').update(JSON.stringify({op:'chat.send',...request})).digest('hex')
  const receipt=previous(records,request,digest)
  if (!receipt) throw Error('OUTCOME_UNKNOWN')
  return receipt
}

/** 仅本地服务调用。窗口提交须带核对时的输入复本，受理前再读对比。返回原尝试及是否首次受理，不发起模型调用。 */
export function acceptQuestion(records:Records,intent:Intent,target:Target,evidence?:unknown,reviewed?:PreparedInput) {
  const parsed=submission.safeParse(intent)
  if (!parsed.success) throw Error('INVALID_REQUEST')
  // 严格结构将键顺序归一化。草稿和选区按同一修订冻结，避免向回执写明文。
  const request=parsed.data
  const digest=createHash('sha256').update(JSON.stringify({op:'chat.send',...request})).digest('hex')
  const existing=previous(records,request,digest)
  if (existing) return existing
  // 先检查准入再解析资料，解析和来源比对都在事务外完成。
  // 即使内部调用者没有传强隔离标记，也先从原聊天查明要求，阻止在未获系统证明时进入受理。
  if(records.chatIsolation&&records.locate(request).isolation!=='personal')throw Error('CAPABILITY_UNVERIFIED')
  const before=authorize(request,target,evidence)
  let input:PreparedInput
  try {
    // 只按本次核对时的编号与修订重新查库，不采纳调用者转交的记忆正文或来源。
    input=prepareQuestionInput(records,request,reviewed?.memory)
  } catch (error) {
    // 另一窗口可能在解析期间受理并清空草稿，原请求应查回结果，不能误报草稿为空或版本过期。
    const accepted=previous(records,request,digest)
    if (accepted) return accepted
    throw error
  }
  // 二次选区解析期间若来源被替换或权限改变，不能把新入库的记录与旧的待发送正文拼在一起。
  if ((reviewed || request.reviewId) && !isDeepStrictEqual(input,reviewed)) throw Error('REVISION_CONFLICT')
  if (input.engine!==request.engine) throw Error('REVISION_CONFLICT')
  // 仅提交阶段占用写锁，防止两条连接同时将相同修订判断为空闲，不对未知操作自动重试。
  records.db.exec('BEGIN IMMEDIATE')
  try {
    const concurrent=previous(records,request,digest)
    if (concurrent) {
      records.db.exec('COMMIT')
      return concurrent
    }
    // 解析期间权限、配置或有效期都可能变化，冻结最后核实的配置，不记录账号。
    const {proofKey,config}=authorize(request,target,evidence)
    // 两次核验各自通过仍可能引用不同证据。禁止将原选区和临时换入的配置一同受理。
    if (proofKey!==before.proofKey) throw Error('CAPABILITY_UNVERIFIED')
    checkCurrent(records,input)
    // 与复验结果一致时保留原对象身份，只有本次受理的输入才能领取适配器调用。
    const result=record(records,request.requestId,digest,reviewed??input,config)
    records.db.exec('COMMIT')
    return result
  } catch (error) {
    // 回滚后原草稿、引用和尝试数应与受理前一致。
    records.db.exec('ROLLBACK')
    throw error
  }
}
