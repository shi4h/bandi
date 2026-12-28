import assert from 'node:assert/strict'
import {test} from 'node:test'
import {briefFacts} from '../desktop/briefFacts'
import {taskDue,taskImpact} from '../desktop/briefRecords'
import {leadTerms} from '../desktop/lead'
import {taskCards} from '../desktop/leadTasks'
import {members} from '../desktop/orgRecords'
import {meterView} from '../desktop/queueMeter'
import {items} from '../desktop/queueRecords'
import {freshRecords} from './briefFixture'
import {deadlineTime} from '../shared/briefOrder'
import {seedBrief} from './briefSample'

test('六组原型、真实空项目与独立丙项目各有自己的任期和原请求，月度同任务五项只各计一次',t=>{
  const {db}=freshRecords(t)
  const before=Date.now(),ids=seedBrief(db),after=Date.now()
  assert.equal(new Set(Object.values(ids)).size,8)
  const snapshots=Object.values(ids).map(scope=>briefFacts(db,scope))
  assert.deepEqual(snapshots.map(x=>x.state),['full','full','full','full','full','unknown','full','full'])
  // 现任空缺不能以零代替未知；外部和执行中的记录真实存在但不算用户待决定。
  const counts=snapshots.map(x=>x.state==='unknown'?undefined:x.facts.filter(f=>f.group==='pending').length)
  assert.deepEqual(counts,[1,1,0,5,0,undefined,0,1])
  const [care,weekly,legal,audit,store,press,empty,other]=snapshots.map(x=>x.facts)
  assert.deepEqual([care,weekly,legal,audit,store,other].map(rows=>rows[0].blocker),
    ['approval','accept','external','approval','running','approval'])
  assert.deepEqual([care,weekly,legal,audit,store].map(rows=>rows[0].waiter),['user','user','external','user','ai'])
  // 交接时长只能取原起点。使用构造前后的时间区间，不依赖机器负载或某个固定毫秒。
  for(const [i,rows] of [care,weekly,legal,audit].entries()){
    for(const row of rows){
      const time=Date.parse(row.since!)+[2,180,2880,60][i]*60000
      assert.ok(time>=before&&time<=after)
    }
  }
  assert.equal(store[0].since,undefined)
  assert.equal(press.length+empty.length,0)
  assert.equal(new Set(audit.map(row=>row.ref.key)).size,5)
  assert.equal(new Set(audit.map(row=>row.taskId)).size,1)
  // 六份任务均同名，身份取原范围与任务号。审批与交接来源不得相互替代。
  const tasks=taskCards(db)
  assert.equal(tasks.length,6)
  assert.ok(tasks.every(card=>card.title==='核对结果'))
  const handoffs=db.prepare(`SELECT h.kind,w.approvalId FROM task_waits h
    JOIN org_work w ON h.scope=w.scope AND h.step=w.id WHERE h.endedAt IS NULL`).all()
  assert.equal(handoffs.length,9)
  for(const row of handoffs)assert.equal(!!row.approvalId,row.kind==='approval')
})

test('明确期限保留时区与相对时差，商城仅有一次真实本机模拟启动、一次建议，无外部调用或验收',t=>{
  const {db}=freshRecords(t)
  const ids=seedBrief(db)
  const facts=[ids.care,ids.weekly,ids.legal,ids.audit,ids.store].map(scopeId=>{
    const [{taskId,version}]=taskCards(db,scopeId)
    const key={scopeId,taskId,version}
    return {...taskDue(db,key),...taskImpact(db,key)}
  })
  // 周四 18 点比周五 12 点早 18 小时，周报又比养老早 5 小时。月度明确在之后的十号。
  const [care,weekly,legal,audit]=facts.map(entry=>deadlineTime(entry.due)!)
  assert.equal(weekly-legal,18*3600000)
  assert.equal(care-weekly,5*3600000)
  assert.ok(legal>Date.now()&&audit>care)
  for(const [i,{due}] of facts.slice(0,4).entries()){
    assert.equal(due.state,'known')
    if(due.state==='known')assert.ok(due.at.endsWith(['T17:00:00+08:00','T12:00:00+08:00','T18:00:00+08:00','-10T10:00:00+08:00'][i]))
  }
  // 只有用户确认过的影响参与排序。商城不得获得任意推测的期限或确认。
  assert.deepEqual(facts.map(row=>row.impact),[
    {source:'confirmed',level:'blocker'},{source:'confirmed',level:'normal'},{source:'confirmed',level:'important'},
    {source:'confirmed',level:'normal'},{source:'suggested',level:'important'}])
  assert.deepEqual(facts[4].due,{state:'unset'})
  assert.equal(facts[4].revision,1)
  const queue=items(db)
  assert.equal(queue.length,1)
  const [entry]=queue
  assert.equal(entry.scope,ids.store)
  assert.equal(entry.state,'running')
  // 仅保留在途模拟，不伪造完成回执。个人执行表与服务调用仍须为空。
  const meter=meterView(db,ids.store,entry.taskId)
  assert.deepEqual([meter.occupied,meter.held,meter.used],[1,0,1])
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_attempts WHERE startedAt IS NOT NULL AND endedAt IS NULL').get()?.n,1)
  assert.equal(db.prepare('SELECT (SELECT count(*) FROM attempts)+(SELECT count(*) FROM task_runs) AS n').get()?.n,0)
  assert.equal(db.prepare("SELECT count(*) AS n FROM queue_events WHERE label='模拟完成'").get()?.n,0)
})

test('各项目只存自己的虚构标记，重复装载会被拒绝且不改变待办或在途回合',t=>{
  const {db}=freshRecords(t)
  const ids=seedBrief(db)
  for(const [key,scope] of Object.entries(ids)){
    const [term]=leadTerms(db,scope)
    if(key==='press'){
      assert.equal(term.postId,null)
      assert.equal(term.readable,false)
      continue
    }
    // 当前任期、成员私聊和该任职记忆分别核对。用于交付的事实不能含有其中任何标记。
    const marker='样本标记-'+key
    const [post]=members(db,scope)
    assert.equal(post.id,term.postId)
    assert.deepEqual([term.draft,post.draft,...post.memories.map(row=>row.body)],[marker,marker,marker])
    assert.doesNotMatch(JSON.stringify(briefFacts(db,scope)),/样本标记/)
  }
  // 以 SQLite 本连接的累计写入量验证重复装载在写入前就被拦截，避免仅核查项目数量漏掉其他副作用。
  const changes=db.prepare('SELECT total_changes() AS n')
  const before=changes.get()?.n
  assert.throws(()=>seedBrief(db),/空白项目演练库/)
  assert.equal(changes.get()?.n,before)
  assert.equal(db.isTransaction,false)
  assert.equal(items(db).length,1)
})
