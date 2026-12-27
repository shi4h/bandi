import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import {prepareInput,type PreparedInput} from './input'
import {textInput} from './readonly'
import type {Address,Records} from './records'

const target=z.strictObject({scopeId:z.uuid(),chatId:z.uuid()})
const reference=z.strictObject({id:z.uuid(),revision:z.int().positive()})
const choices=z.array(reference)
type Ref=z.infer<typeof reference>
type Snapshot=ReturnType<typeof assemble>['snapshot']
type Ticket={digest:string;refs:Ref[];address:Address}

// 只对隔离验收中的原连接和原快照有效。弱键不延长正文生命周期，重启后必须重新核对。
const tickets=new WeakMap<Records,WeakMap<Snapshot,Ticket>>()

/** 用输入的有效任职与选中标识精确查询，不读取其他个人记忆或原回答摘要。跨聊天仍要求同范围、同 Bot。 */
function selected(records:Records,input:PreparedInput,refs:Ref[]) {
  if (!refs.length) return []
  // 一个只读语句取得同一时点的已确认版本。来源须为有效任职下的定稿，撤销和同文合并项均排除。
  const rows=records.db.prepare(`SELECT m.id,m.revision,m.attemptId,m.decidedAt,m.kind,m.body
    FROM json_each(?) choice JOIN visible_memory m ON m.id=json_extract(choice.value,'$.id')
    WHERE m.scopeId=? AND m.botId=? AND m.permission=? AND m.state='confirmed'
      AND m.decidedAt IS NOT NULL AND m.duplicateOf IS NULL ORDER BY choice.key`)
    .all(JSON.stringify(refs),input.scopeId,input.botId,input.permission)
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
