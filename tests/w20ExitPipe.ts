import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {openPipe,type Pipe} from '../desktop/providers/codexPipe'
import type {Records} from '../desktop/records'
import {expected} from './w20ContextSeed'

/** 只接受本次脚本产生的公开虚构题号。足够长的回答让真实客户端有机会回报增量，不承诺一定能抢在完成前操作。 */
export function exitQuestion(marker:string) {
  if (!/^LOST-[A-F0-9]{12}$/.test(marker)) throw Error('INVALID_SAMPLE')
  return '虚构题号 '+marker+'。正文开头先原样写出本题号，再用约 360 字连续讲述虚构灯会中一只纸船的旅行，不列小标题。'
}

/** 领用前在同一连接确认仅有本次新聊天、单条受理和一次领取，没有历史、偏好、资料或额外权限进入投影。 */
function verify(records:Records,frame:object) {
  const {db}=records
  if (db.isTransaction||db.prepare('SELECT count(*) n FROM attempts').get()?.n!==1) throw Error('ASK_SCOPE')
  const rows=db.prepare(`SELECT h.scope,h.chat,h.question FROM visible_history h JOIN attempts a
    ON a.id=h.attemptId AND a.scope=h.scope AND a.chat=h.chat WHERE a.calls=1 AND a.state='running'
    AND h.bot='research' AND h.engine='Codex' AND h.seq=0`).all()
  const {scopeId,chatId,title,pending}=records.locate()
  // 不允许同库其他尝试或同名地址借用专案验收的单次代理。
  if (rows.length!==1||rows[0].scope!==scopeId||rows[0].chat!==chatId||title!=='主会话'||pending!==1)
    throw Error('ASK_SCOPE')
  const marker=/^虚构题号 (LOST-[A-F0-9]{12})。/.exec(String(rows[0].question))?.[1]
  const packet={rule:expected.rule,question:exitQuestion(marker??''),excerpts:[]}
  if (rows[0].question!==packet.question||!isDeepStrictEqual(frame,{op:'ask',packet})) throw Error('INPUT_MISMATCH')
  return Buffer.byteLength(JSON.stringify(packet))
}

/** 独立验证一次，只允许四次验证放行和一题普通问答。首次启动前必须为空库，重连、审核不符或断管均不补发。 */
export function exitPipe(records:Records,connect=openPipe,record=(numbers:object)=>{
  writeFileSync(join(process.argv[2],'exit.json'),JSON.stringify(numbers),{flag:'wx'})
}) {
  let opened=false
  return (disconnected:()=>void):Pipe=>{
    if (opened||records.db.prepare('SELECT 1 FROM attempts').get()) throw Error('ASK_USED')
    opened=true
    const pipe=connect(disconnected)
    let issued=false,allowed=0,active:object|undefined
    return {...pipe,
      /** 对真实挑战的回信由 LiveCodex 验明身份并生成，仅在原守卫之后记一次本机许可。它不能证明第三方已经收到。 */
      write(frame) {
        if (!('op' in frame)||allowed>=5) throw Error('ASK_ORDER')
        if(frame.op==='verify'&&!issued) issued=true
        else if(frame.op==='ask'&&allowed===4&&!active) {
          verify(records,frame)
          active=structuredClone(frame)
        } else if(frame.op==='allow'&&issued) {
          // 不把提交阶段的快照当成此刻的授权。核权失败不得将第五次回信写给客户端。
          if(++allowed===5) {
            if (!active) throw Error('ASK_ORDER')
            const bytes=verify(records,active)
            pipe.write(frame)
            record({checks:4,asked:1,bytes})
            return
          }
        } else throw Error('ASK_ORDER')
        pipe.write(frame)
      }}
  }
}
