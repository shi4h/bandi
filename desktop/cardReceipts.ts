import {createHash} from 'node:crypto'
import type {Action} from '../shared/local'
import type {Records} from './records'
import {localDecision} from './dispatch'
import {cancelTask,checkTask,prepareTask,taskStatus,type TaskDraft} from './task'
import {cancelMemory,confirmMemory,proposeMemory,replayMemory,revokeMemory,type MemoryItem} from './memory'

type Card=Extract<Action,{op:'task.prepare'|'task.cancel'|'memory.propose'|'memory.confirm'|'memory.cancel'|'memory.revoke'}>
type Result={task?:TaskDraft;memory?:MemoryItem}
type Saved=Result&{revision:number}

// 只留意图摘要及原业务结果的修订号。提议来源和决定对象已由意图绑定，不另存回答、记忆或用户输入。
export const cardReceiptSchema=`
  CREATE TABLE card_receipts(
    requestId TEXT PRIMARY KEY REFERENCES accepted_requests(id),intent TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>0));
  CREATE TRIGGER record_card_request BEFORE INSERT ON card_receipts BEGIN
    SELECT RAISE(ABORT,'REQUEST_CONFLICT') WHERE EXISTS(SELECT 1 FROM accepted_requests WHERE id=NEW.requestId);
    INSERT INTO accepted_requests VALUES(NEW.requestId);
  END;
`

/** 只对尚未受理的请求执行一次。准备和提议可能复用相同内容，必须登记服务实际返回的修订号。 */
function submit(records:Records,action:Card):Saved {
  switch (action.op) {
    case 'task.prepare': {
      const task=prepareTask(records,action,action.input)
      return {task,revision:task.revision}
    }
    case 'task.cancel': return {revision:cancelTask(records,action,action.input).revision}
    // 合并确认返回原条目，受理回执记录合并目标的实际修订。
    case 'memory.propose':
    case 'memory.confirm': {
      const memory=action.op==='memory.propose'?proposeMemory(records,action,action.input):
        confirmMemory(records,action,action.input)
      return {memory,revision:memory.revision}
    }
    // 取消和撤销不返回旧正文，重查只证明指定版本已有对应决定。
    case 'memory.cancel': cancelMemory(records,action,action.input);break
    case 'memory.revoke': revokeMemory(records,action,action.input);break
  }
  return {revision:action.input.revision}
}

/** 回执不代替当前权限。只读原答复上仍有效的修订，已消费、已撤销或被新稿替换时不得再执行。 */
function replay(records:Records,action:Card,revision:number):Result {
  if (action.op==='task.prepare')
    return {task:checkTask(records,action,{attemptId:action.input.attemptId,revision})}
  if (action.op==='task.cancel') {
    const status=taskStatus(records,action,action.input.attemptId)
    if (status.draft || status.revision!==revision) throw Error('REVISION_CONFLICT')
    return {}
  }
  return {memory:replayMemory(records,action,revision)}
}

/** 仅接收通道严格解析后的字段。聊天及操作参数参与意图，换窗口不改变同一次决定，异意图与全局其他受理互斥。 */
export function applyCard(records:Records,action:Card):Result&{replayed:boolean} {
  const {op,requestId,scopeId,chatId,revision,input}=action
  const intent=createHash('sha256').update(JSON.stringify([op,scopeId,chatId,revision,input])).digest('hex')
  return localDecision(records,true,()=>{
    const {db}=records
    const owner=records.locate(action)
    // 同一写锁内先查全局编号。其他业务已受理的请求也不能用于确认记忆或清空草案。
    const prior=db.prepare(`SELECT c.intent,c.revision FROM accepted_requests r
      LEFT JOIN card_receipts c ON c.requestId=r.id WHERE r.id=?`).get(requestId)
    if (prior) {
      if (prior.intent!==intent) throw Error('REQUEST_CONFLICT')
      return {...replay(records,action,Number(prior.revision)),replayed:true}
    }
    // 未受理的操作必须匹配当前聊天修订。回执或业务写入任一失败，整个决定连同占用编号一并撤销。
    if (owner.revision!==revision) throw Error('REVISION_CONFLICT')
    const saved=submit(records,action)
    db.prepare('INSERT INTO card_receipts(requestId,intent,revision) VALUES(?,?,?)').run(requestId,intent,saved.revision)
    return {task:saved.task,memory:saved.memory,replayed:false}
  })
}
