import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import {containsWindowsPath} from '../shared/agent'
import {prepareInput,type PreparedInput} from './input'
import {nativeWindows} from './nativeMode'
import {textInput} from './readonly'
import type {Address,Records} from './records'

const target=z.strictObject({scopeId:z.uuid(),chatId:z.uuid()})
const reference=z.strictObject({id:z.uuid(),revision:z.int().positive()})
const choices=z.array(reference)
type Ref=z.infer<typeof reference>
type Snapshot=ReturnType<typeof assemble>['snapshot']
type Ticket={digest:string;refs:Ref[];address:Address}

// 仅本轮新库的受信宿主可开启，默认服务、旧库、任务及其他角色均不借用这份选择能力。
const enabled=new WeakSet<Records>()
// 原生连接只附加本题选择权。分开保存，防止原来与选择绑定的 R8 新建对话权限随之开放。
const nativeConnections=new WeakSet<Records>()

/** 仅由 Windows 宿主完成本机项目登记后绑定当前连接。不迁移旧库，也不读取或恢复任何历史选择。 */
export function enableNativePersonalSelection(records:Records) {
  // 旧版用“存在隔离表”识别中转演练，导致独立工作区首启直接断开。新库按真实用途区分，不能放开旧演练库。
  if (!nativeWindows||!records.projects||records.chatIsolation&&!records.nativeWork||enabled.has(records))
    throw Error('CAPABILITY_UNVERIFIED')
  nativeConnections.add(records)
}

/** 按当前聊天和本人设置判断原生入口能否显示选择。Bot 内置的同名默认值不能代替本机选择。 */
export function nativePersonalSelectionEnabled(records:Records,chat:{project?:unknown,isolation?:string}) {
  return nativeConnections.has(records)&&!!records.projects&&!chat.project&&chat.isolation!=='system'&&records.personalDefault==='Codex'
}

/** 在受控新工作区首次建立后登记本地选取能力。不会枚举记忆、自动提议、获得原生资格或写入旧库。 */
export function enablePersonalSelection(records:Records) {
  enabled.add(records)
}

/** 只报告服务持有的当前连接能力，重载页面可查询，重开连接不继承。 */
export function personalSelectionEnabled(records:Records) {
  return enabled.has(records)
}

// 只对隔离验收中的原连接和原快照有效。弱键不延长正文生命周期，重启后必须重新核对。
const tickets=new WeakMap<Records,WeakMap<Snapshot,Ticket>>()

/** 用输入的有效任职与选中标识精确查询，不读取其他个人记忆或原回答摘要。跨聊天仍要求同范围、同 Bot。 */
function selected(records:Records,input:PreparedInput,refs:Ref[]) {
  if (!refs.length) return []
  // 独立工作区也可创建系统隔离对话。早期离线入口只查过项目目录，若直接交入同 Bot 的受限地址就会读出偏好。
  // 在查询正文前重新核实当前对话；即便旧快照声称允许，也不能越过用户对本对话的隔离要求。
  if(records.nativeWork&&(!nativePersonalSelectionEnabled(records,records.locate(input))||input.requireSystemIsolation||
    input.engine!=='Codex'||input.questionRole&&input.questionRole!=='general'))throw Error('CAPABILITY_UNVERIFIED')
  // Windows 个人与项目聊天可能共用 Bot。单看任职会把项目记忆送进个人题，解绑目录仍须排除其来源。
  // 只读查询本次指定的标识；旧验收连接没有本机目录表，沿用原口径。
  const boundary=nativeConnections.has(records)?`AND NOT EXISTS (SELECT 1 FROM local_projects.folders f
    WHERE f.scope=m.scopeId AND f.chat IN (m.chatId,?))`:''
  const target=boundary?[input.chatId]:[]
  // 两个个人聊天可共享已确认偏好，但永远只读独立工作区明确登记为个人的有效来源。
  const personal=records.nativeWork?`AND EXISTS(SELECT 1 FROM chat_isolation i
    WHERE i.scope=m.scopeId AND i.chat=m.chatId AND i.mode='personal')`:''
  // 一个只读语句取得同一时点的已确认版本。来源须为有效任职下的定稿，撤销和同文合并项均排除。
  const rows=records.db.prepare(`SELECT m.id,m.revision,m.attemptId,m.decidedAt,m.kind,m.body
    FROM json_each(?) choice JOIN visible_memory m ON m.id=json_extract(choice.value,'$.id')
    WHERE m.scopeId=? AND m.botId=? AND m.permission=? AND m.state='confirmed'
      AND m.decidedAt IS NOT NULL AND m.duplicateOf IS NULL ${boundary} ${personal} ORDER BY choice.key`)
    .all(JSON.stringify(refs),input.scopeId,input.botId,input.permission,...target)
  // 不可用的标识与越权标识给出相同错误。整批失效，不把剩余条目当成用户同意的另一份输入。
  if (rows.length!==refs.length) throw Error('SCOPE_DENIED')
  return rows.map((row,index)=>{
    if (row.id!==refs[index].id || row.revision!==refs[index].revision) throw Error('REVISION_CONFLICT')
    const {kind,body}=row
    // 记忆只作结构化正文，不能借由类型或原回答附加操作、角色和资料。
    if ((kind!=='preference'&&kind!=='experience') || typeof body!=='string' ||
        !body.trim() || body.length>2000) throw Error('INVALID_REQUEST')
    return {id:row.id,revision:row.revision,attemptId:row.attemptId,decidedAt:row.decidedAt,kind,body}
  })
}

/** 个人问答明确选取一条确认版本。复用隔离验证的有效来源查询，仅在本次内存保留来源和决定时点。 */
function pick(records:Records,input:PreparedInput,ref:Ref) {
  // 受理和临发时仍按这次输入查验。不能从下一份草稿取目标，也不让项目、强隔离或开发角色借用个人记忆。
  const allowed=nativeWindows?nativePersonalSelectionEnabled(records,input)&&!input.requireSystemIsolation&&
    (!input.questionRole||input.questionRole==='general'):enabled.has(records)
  if (!allowed||input.engine!=='Codex') throw Error('CAPABILITY_UNVERIFIED')
  try {
    const [entry]=selected(records,input,[ref])
    const {attemptId,decidedAt,body,kind}=entry
    if (typeof attemptId!=='string'||typeof decidedAt!=='number') throw Error('INVALID_REQUEST')
    // 用户可编辑记忆正文。不能借选择入口绕过原生问题的绝对路径限制，也不替本人删改后重发。
    if (nativeWindows&&containsWindowsPath(body)) throw Error('MEMORY_UNAVAILABLE')
    return {id:ref.id,revision:ref.revision,attemptId,decidedAt,body,kind}
  } catch {
    // 已撤销、错范围和来源过期都不透露旧正文，整题保留，不能静默移除后继续发送。
    throw Error('MEMORY_UNAVAILABLE')
  }
}

/** 核对与受理均从原始草稿和确认版本重新生成。未明确选择时沿用原问答结构，零读取个人记忆。 */
export function prepareQuestionInput(records:Records,address:Parameters<typeof prepareInput>[1],ref?:Ref):PreparedInput {
  if (ref&&records.db.isTransaction) throw Error('MEMORY_UNAVAILABLE')
  // 拒绝伪造的项目核对时不应先读取项目源码或附件。最终投递仍按已确认的同一份输入重验。
  if (ref&&nativeWindows&&!nativePersonalSelectionEnabled(records,records.locate(address))) throw Error('CAPABILITY_UNVERIFIED')
  const input=prepareInput(records,address)
  return ref?{...input,memory:pick(records,input,ref)}:input
}

/** 受理事务与最终原生守卫复查同一决定。守卫不能复用旧读事务，已受理清稿后也不能拿下一题补足原输入。 */
export function memoryCurrent(records:Records,input:PreparedInput,accepting=false) {
  if (!input.memory) return true
  if (records.db.isTransaction!==accepting) return false
  try {return isDeepStrictEqual(input.memory,pick(records,input,input.memory))}
  catch {return false}
}

/** 重读问题、资料选区和记忆。摘要绑定本机来源、版本、顺序与权限，仅最小正文投影可供隔离验收使用。 */
function assemble(records:Records,address:Address,refs:Ref[]) {
  // 外层写事务可能尚未提交确认，旧读事务也看不到另一连接已提交的撤销。
  // 初次装配与交付前重验均须从事务外开始，拒绝时连资料也不读，更不能代调用者提交或回滚。
  if (records.db.isTransaction) throw Error('INVALID_REQUEST')
  const input=prepareInput(records,address)
  const entries=selected(records,input,refs)
  const digest=createHash('sha256').update(JSON.stringify({input,entries})).digest('hex')
  // 资料编号与正式问答一致，记忆单列，引用标识、来源回答、文件名和路径都不进入正文包。
  const memories=entries.map(({kind,body})=>({kind,body}))
  const packet={...textInput(input),memories}
  return {snapshot:{packet,refs},digest}
}

/** 仅用于本机隔离验证。调用方必须显式选择标识与修订，空数组不带任何记忆，不授予发送权限。 */
export function memoryInput(records:Records,address:Address,selection:Ref[]) {
  const owner=target.safeParse(address)
  if (!owner.success) throw Error('SCOPE_DENIED')
  const parsed=choices.safeParse(selection)
  // 拒绝正文、状态、重复标识及数组附带的额外字段，解析错误不得携带原始内容。
  if (!parsed.success || Object.keys(selection).length!==selection.length ||
      new Set(parsed.data.map(ref=>ref.id)).size!==parsed.data.length) throw Error('INVALID_REQUEST')
  const {snapshot,digest}=assemble(records,owner.data,parsed.data)
  // 核对依据只保留独立引用和摘要，调用方修改数组不能扩大本次选择。
  const known=tickets.get(records)??new WeakMap<Snapshot,Ticket>()
  known.set(snapshot,{digest,address:owner.data,refs:parsed.data.map(ref=>({...ref}))})
  tickets.set(records,known)
  return snapshot
}

/** 在本地验收交付前同步重验，返回重新构造的正文包。每次等待后必须再验，不能把旧预览当成许可。 */
export function recheckMemoryInput(records:Records,address:Address,snapshot:Snapshot) {
  const ticket=tickets.get(records)?.get(snapshot)
  if (!ticket || !isDeepStrictEqual(address,ticket.address) ||
      !isDeepStrictEqual(snapshot.refs,ticket.refs)) throw Error('INPUT_MISMATCH')
  // 只按原选择查询。即便问题或资料正文恰巧相同，版本、来源、任职或确认决定变化也使预览失效。
  const current=assemble(records,ticket.address,ticket.refs)
  if (current.digest!==ticket.digest || !isDeepStrictEqual(snapshot,current.snapshot)) throw Error('INPUT_MISMATCH')
  return current.snapshot.packet
}
