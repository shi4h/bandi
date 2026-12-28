import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import type {QueueCommand,QueueRow} from '../shared/queue'
import {increaseAuthBudget} from './authFixture'
import {after,decide,desk,harness,prior} from './authHarness'

type Trial=ReturnType<typeof harness>

/** 只经当前主窗组织入口提交真实队列意图。重开后重新取服务实例，不能沿用已关闭的连接。 */
function submit(h:Trial,command:QueueCommand) {
  return h.windows[0].handle({op:'queue',requestId:randomUUID(),command})
}

/** 根据原分工实际步骤找唯一条目。每次从窗口读取新令牌，排除仅因修订号过期导致的拒绝。 */
function read(h:Trial) {
  const {scopeId,taskId,stepId}=h.key
  const id=h.db.prepare('SELECT id FROM queue_items WHERE scope=? AND taskId=? AND step=?').get(scopeId,taskId,stepId)?.id
  const view=submit(h,{kind:'list',scopeId}).queue!.view
  const group=view.groups.find(group=>group.taskId===taskId)!
  const row=group.rows.find(item=>item.itemId===id)!
  return {row,budget:group.budget,occupied:view.occupied}
}

/** 只用真实条目和当前核对号，不能借另一条模拟回合的完成或失败信号替代实际操作回执。 */
function target({itemId,token}:QueueRow) {
  return {itemId,token}
}

/** 以当前令牌探测普通队列的重试、模拟结束及追加入口，拒绝后必须仍保留原尝试与原操作详情。 */
function blocked(h:Trial,row:QueueRow) {
  const key=target(row)
  assert.equal(submit(h,{kind:'act',action:'retry',...key}).error,'REVISION_CONFLICT')
  assert.equal(submit(h,{kind:'follow',body:'继续原工作',...key}).error,'REVISION_CONFLICT')
  for (const signal of ['done','failed'] as const)
    assert.equal(submit(h,{kind:'sample',signal,...key}).error,'REVISION_CONFLICT')
  assert.equal(row.canFollow,false)
  assert.ok(!row.actions.includes('retry')&&!row.signals.includes('done')&&!row.signals.includes('failed'))
}

test('AUTH-01 拒写后打断和追加额度不能令原步骤借重试恢复模拟完成',t=>{
  const h=harness(t)
  const denied=desk(h.send(decide(h.read(),false,'保留原表'))).entries[0]
  const first=read(h).row
  blocked(h,first)
  assert.ok(first.actions.includes('stop'))
  assert.ok(submit(h,{kind:'act',action:'stop',...target(first)}).queue)
  // 只有停止回执释放占用。再次提供足够额度，确保挡住的是审批约束而非额度不足。
  const stopping=read(h)
  assert.equal(stopping.occupied,1)
  assert.ok(submit(h,{kind:'sample',signal:'stopped',...target(stopping.row)}).queue)
  increaseAuthBudget(h.db,h.key)
  const stopped=read(h)
  assert.deepEqual([stopped.row.status,stopped.occupied,stopped.budget.limit],['已停止',0,2])
  blocked(h,stopped.row)
  // 旧尝试仍可查，拒绝没有写入回执，也不因显式调度而重新执行。
  assert.ok(submit(h,{kind:'dispatch'}).queue)
  assert.deepEqual(h.read().entries,[denied])
  assert.deepEqual([read(h).row.attempts,read(h).budget.used,h.contents()],[1,1,prior])
})

test('AUTH-01 服务中断后仅允许核实原回合停止，未知操作结果和已有字节保持不变',async t=>{
  const h=harness(t)
  const approved=desk(h.send(decide(h.read())))
  // 写入已返回但尚未登记回执即模拟重开。真实文件已有修改，不能把停止消息当作改动已撤销。
  const pending=h.starts.shift()!()
  assert.equal(h.contents(),after)
  h.reopen()
  await pending
  const current=read(h)
  assert.deepEqual([current.row.status,current.occupied,current.row.signals],['待核实',1,['stopped']])
  blocked(h,current.row)
  assert.ok(submit(h,{kind:'sample',signal:'stopped',...target(current.row)}).queue)
  // 核销仅作用于队列占用，不能重试、提供反向操作或覆盖服务中断留下的不确定性。
  const ended=read(h),record=h.read()
  assert.deepEqual([ended.occupied,ended.budget.used,ended.row.attempts],[0,1,1])
  assert.deepEqual([record.attemptId,record.entries[0].state,record.entries[0].receiptId],[approved.attemptId,'unknown',undefined])
  assert.deepEqual(record.available,[])
  assert.equal(h.contents(),after)
  blocked(h,ended.row)
})

test('AUTH-01 模拟失联后可独立核实停止，专用限制不阻断个人普通问答',t=>{
  const h=harness(t)
  assert.ok(submit(h,{kind:'sample',signal:'unknown',...target(read(h).row)}).queue)
  const lost=read(h)
  assert.deepEqual(lost.row.signals,['stopped'])
  assert.ok(submit(h,{kind:'sample',signal:'stopped',...target(lost.row)}).queue)
  // 失联发生在决定之前。没有批准或执行，停止并不构成一次成功的操作回执。
  assert.equal(h.read().entries[0].state,'expired')
  assert.deepEqual([read(h).occupied,h.contents(),h.starts.length],[0,prior,0])
  const view=submit(h,{kind:'question',body:'整理明日清单'}).queue!.view
  const question=view.groups.find(group=>!group.taskId)!.rows[0]
  assert.ok(question.signals.includes('done'))
  assert.equal(submit(h,{kind:'sample',signal:'done',...target(question)}).queue?.view.occupied,0)
})
