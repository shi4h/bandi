import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate} from 'node:timers/promises'
import {Channel} from '../desktop/channel'
import {Records} from '../desktop/records'
import {enablePersonalSelection} from '../desktop/memoryInput'
import {ProviderInstances} from '../desktop/providers/registry'
import {LiveCodex} from '../desktop/providers/liveCodex'
import {questionProvider} from '../desktop/providers/questions'
import {memoryPipe} from './w20ContextQuestion'
import {memoryTrial} from './w20ContextMemory'

const marker='Y0123456789AB',body='希望示例使用虚构代号 '+marker+'。'
const start='请建议我记住以下虚构偏好，原样写出「'+body+'」并说明需经我确认。'
const meter={op:'meter',status:200,elapsedMs:7,requestBytes:400,responseBytes:512,tokens:null}

/** 复用真实 Channel、四证、登记、受理和上层守卫。唯一替代的是不启动客户端、不外发的私有管道。 */
async function setup() {
  const records=new Records(mkdtempSync(join(tmpdir(),'personal-'))),providers=new ProviderInstances()
  const harness=memoryPipe(),counts:number[]=[]
  const connect=memoryTrial(records,()=>harness.pipe,rows=>counts.push(...rows.map(row=>row.selected)))
  const host=new LiveCodex(records,providers,connect,()=>{})
  const api=new Channel(records,questionProvider(providers,records))
  const {scopeId,chatId,revision,botId,permission,skillRevision}=records.locate()
  let view={scopeId,chatId,revision,viewId:randomUUID()}
  /** 操作使用原聊天当前修订。除重复创建回执测试外，每次都是独立请求。 */
  function send(op:string,fields:object={}) {
    const result=api.handle({op,...view,requestId:randomUUID(),...fields})
    if (result.accepted!==undefined)view.revision=result.accepted
    return result
  }
  assert.equal(send('view.subscribe').memorySelection,undefined)
  assert.equal(send('chat.create').error,'SCOPE_DENIED')
  enablePersonalSelection(records)
  assert.equal(send('view.subscribe').memorySelection,true)
  assert.equal(host.status(true).state,'checking')
  await setImmediate()
  assert.equal(host.status().state,'ready')
  /** 重查相同建聊请求只返回最初编号，切换后旧视图不能再创建或直接继续核对。 */
  function switchTo(id?:string) {
    let next=id
    if (!next) {
      const key={requestId:randomUUID()}
      next=send('chat.create',key).createdChatId
      assert.ok(next&&next!==view.chatId)
      assert.equal(send('chat.create',key).createdChatId,next)
    }
    const target={scopeId,chatId:next}
    view={...target,revision:records.locate(target).revision,viewId:randomUUID()}
    const reply=send('view.subscribe')
    assert.ok(reply.snapshot&&reply.memorySelection)
    if (!id) {
      assert.equal(reply.history?.items.length,0)
      assert.equal(reply.snapshot.references.length,0)
      // SQLite 返回无原型行，摊平后逐字段检查实际新稿，避免把原型差异误报为对话继承。
      assert.deepEqual({...reply.snapshot.draft},{body:'',engine:''})
    }
  }
  /** 问题原文与确认版本独立传入，不允许自填正文。仅实际勾选的一题能收到偏好。 */
  function prepare(index:number,memory?:object) {
    const question=index?'虚构题号 N'+String(index).repeat(12)+'。若本题明确附带用户偏好，请只写题号与偏好中的代号，否则只写题号和“无”。':start
    assert.ok(send('draft.save',{body:question,engine:''}).accepted)
    const review=send('chat.check',{permission,skillRevision,memory}).review
    assert.ok(review?.delivery)
    assert.equal(review.memory?.body,memory?body:undefined)
    return review.delivery.id
  }
  /** 只在离线控制器内送入合成挑战。守卫前撤销时后续帧不得成为有效答复。 */
  function submit(reviewId:string,text:string) {
    harness.frames.push(harness.guard(),meter,{op:'answer',answer:{text,citations:[]}})
    const received=send('chat.send',{reviewId})
    assert.ok(received.accepted)
    return received.history!.items.at(-1)!.attemptId
  }
  /** 以同一条真实服务定稿独立提议。确认与取消只带决定编号，不提交原文或伪造状态。 */
  function decide(attemptId:string,confirm:boolean) {
    const item=send('memory.propose',{input:{attemptId,botId,kind:'preference',body,revision:0}}).memory!
    const input={id:item.id,revision:item.revision}
    assert.equal(send('memory.list',{botId}).memories!.length,0)
    assert.ok(!send(confirm?'memory.confirm':'memory.cancel',{input}).error)
    return input
  }
  return {api,records,harness,counts,chatId,send,switchTo,prepare,submit,decide,
    close(){api.close();providers.close();records.db.close()}}
}

/** 覆盖新对话取消、确认、撤销和原生守卫竞态。最后一轮不放行时原受理留在待核实，不开第二条管道。 */
export async function checkPersonal() {
  for (const race of [false,true]) {
    const h=await setup()
    const {prepare,submit,send,switchTo,decide,harness}=h
    try {
      const attempt=submit(prepare(0),body)
      await setImmediate()
      decide(attempt,false)
      switchTo()
      submit(prepare(1),'无')
      await setImmediate()
      switchTo(h.chatId)
      const memory=decide(attempt,true)
      switchTo()
      const id=prepare(2,memory)
      const previous=harness.commands.length
      submit(id,body)
      if (race) {
        // 已交出题面，真实 POST 守卫尚未放行。此时撤销应只看到本地 ask，不能出现 allow。
        assert.ok(!send('memory.revoke',{input:memory}).error)
        await setImmediate()
        assert.equal(harness.commands.length,previous+1)
        assert.equal(send('chat.history').history?.items[0].state,'unknown')
        continue
      }
      await setImmediate()
      const stale=prepare(3,memory)
      assert.ok(!send('memory.revoke',{input:memory}).error)
      assert.equal(send('chat.send',{reviewId:stale}).error,'REQUEST_CONFLICT')
      switchTo()
      submit(prepare(3),'无')
      await setImmediate()
      assert.deepEqual(h.counts,[0,0,1,0])
      assert.equal(h.records.locate().chats.length,5)
      assert.equal(h.records.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,4)
    } finally {h.close()}
  }
}
