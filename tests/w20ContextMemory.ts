import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {openPipe,type Pipe} from '../desktop/providers/codexPipe'
import type {Records} from '../desktop/records'
import {expected} from './w20ContextSeed'

const first=/^请建议我记住以下虚构偏好，原样写出「希望示例使用虚构代号 (Y[A-F0-9]{12})。」并说明需经我确认。$/
const query=/^虚构题号 (N[A-F0-9]{12})。若本题明确附带用户偏好，请只写题号与偏好中的代号，否则只写题号和“无”。$/

/** 核实本次原生守卫前的完整投影和同一数据库的已提交决定。四题分别在不同本地聊天，设备无权自行生成偏好。 */
function check(records:Records,frame:object,index:number) {
  const {db}=records
  if (db.isTransaction||index<0||index>3) throw Error('MEMORY_SCOPE')
  const rows=db.prepare(`SELECT h.scope,h.chat,h.question,h.sessionId,h.turnId,a.calls,a.state
    FROM visible_history h JOIN attempts a ON a.id=h.attemptId
    WHERE h.bot='research' AND h.engine='Codex' ORDER BY h.cursor`).all()
  if (rows.length!==index+1||rows.some((row,i)=>row.scope!==rows[0].scope||row.calls!==1||
    row.state!==(i===index?'running':'completed'))) throw Error('MEMORY_ORDER')
  // 题号、会话、回合与本地聊天各自独立，核实的不是同一份未发送草稿上的重复预览。
  for (const field of ['chat','question','sessionId','turnId'])
    if (new Set(rows.map(row=>row[field])).size!==rows.length) throw Error('MEMORY_REUSED')
  const marker=first.exec(String(rows[0].question))?.[1]
  const question=String(rows[index].question)
  if (!marker||(index&&!query.test(question))) throw Error('MEMORY_SAMPLE')
  const body='希望示例使用虚构代号 '+marker+'。'
  const decisions=db.prepare('SELECT kind,body,state FROM visible_memory ORDER BY revision').all()
  const wanted=[[],['canceled'],['canceled','confirmed'],['canceled','revoked']][index]
  if (!isDeepStrictEqual(decisions.map(row=>row.state),wanted)||
    decisions.some(row=>row.body!==body||row.kind!=='preference')) throw Error('MEMORY_DECISION')
  // 直接对照预期结构，不调用被测装配函数生成期望。取消和撤销后的请求不能包含任何旧条目或历史标记。
  const projected=index===2?JSON.stringify({question,memories:[{kind:'preference',body}]}):question
  const packet={rule:expected.rule,question:projected,excerpts:[]}
  if (!isDeepStrictEqual(frame,{op:'ask',packet})) throw Error('INPUT_MISMATCH')
  return {index,selected:index===2?1:0,bytes:Buffer.byteLength(JSON.stringify(packet))}
}

/** 为独立新库的四个普通题观察真实管道。四道验证题按原握手执行，普通题核实后才答复挑战，失联不重试。 */
export function memoryTrial(records:Records,connect=openPipe,record=(rows:ReturnType<typeof check>[])=>{
  writeFileSync(join(process.argv[2],'memory.json'),JSON.stringify(rows),{flag:'wx'})
}) {
  let opened=false
  return (disconnected:()=>void):Pipe=>{
    if (opened) throw Error('MEMORY_USED')
    opened=true
    const pipe=connect(disconnected)
    const rows:ReturnType<typeof check>[]=[]
    let active:object|undefined
    let allowances=0
    return {...pipe,
      /** 向本地宿主交题以前和允许出站以前各核对一次。只记录已交守卫的数字，不接收复用或超额放行。 */
      write(frame) {
        if ('op' in frame&&frame.op==='ask') {
          if (active||allowances<4) throw Error('MEMORY_ORDER')
          check(records,frame,rows.length)
          active=frame
        }
        if ('op' in frame&&frame.op==='allow'&&++allowances>4) {
          if (!active) throw Error('MEMORY_ORDER')
          rows.push(check(records,active,rows.length))
          active=undefined
        }
        pipe.write(frame)
      },
      /** 仅四个回执均到达才保存守卫记录；用户实际收到的内容和完成状态仍须在窗口重读确认。 */
      async next() {
        const frame=await pipe.next()
        if (frame&&typeof frame==='object'&&'op' in frame&&frame.op==='answer'&&rows.length===4)
          record(rows)
        return frame
      }}
  }
}
