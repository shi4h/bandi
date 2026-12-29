import {test,type TestContext} from 'node:test'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {recordManagerAnswer,originTasks} from '../desktop/nativePlanSource'
import {Records} from '../desktop/records'
import {NativeChatTurn,restoreChatTurns} from '../desktop/nativeChatTurn'
import {atomic} from '../desktop/queueRecords'
import {meterView,setCapacity,reserveCall,settleCall} from '../desktop/queueMeter'
import {initializeNativeQueue} from '../desktop/nativeQueue'
import {initializeOrg} from '../desktop/orgRecords'
import type {Job} from '../shared/agent'

/** 普通问题共享当前工作区名额，但不能伪造工作卡或借用已确认任务的调用次数。只建本例的空白库。 */
function sample(t:TestContext) {
  const folder=mkdtempSync(join(tmpdir(),'bandi-chat-'))
  const records=new Records(folder,{nativeWork:true,chatIsolation:true,initialize(db,personal){
    initializeOrg(db,personal)
    initializeNativeQueue(db)
  }})
  const {db}=records,scope=records.identity().scopeId,chat=randomUUID()
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true})})
  /** 同一主会话的请求始终用不同原号，不能在同一笔计量记录上重传。 */
  function open(){
    const stop=new AbortController()
    const job:Job={id:randomUUID(),project:chat,origin:chat,manager:true,question:'虚构问题',engine:'Codex',state:'running',
      created:Date.now(),role:'总管',name:'主会话',phase:'',output:'',model:'',steps:[],diff:'',approvals:[],cwd:folder}
    const turn=new NativeChatTurn({db,job,scope,stop:stop.signal})
    return {turn,stop,job,events:turn.events(),close:()=>atomic(db,()=>turn.finish())}
  }
  /** 另一会话先领走最后一席。给本例设置一名额不改变普通产品默认值。 */
  function occupy(){
    const id=randomUUID()
    atomic(db,()=>{
      setCapacity(db,1,0)
      reserveCall(db,{scope,sessionId:'other:'+randomUUID(),paths:[],taskId:null},id)
    })
    return ()=>atomic(db,()=>settleCall(db,id,'ended'))
  }
  return {db,records,scope,open,occupy,meter:()=>meterView(db,scope,null)}
}

test('未配置任务名额的首题可用，客户端投递、受理与结束分开，普通问答没有任务与额度',async t=>{
  const {open,meter,db}=sample(t),first=open()
  await first.turn.acquire()
  assert.equal(meter().occupied,1)
  assert.equal(meter().capacity,0)
  first.events.submitted!()
  first.events.started!()
  first.turn.first('原回执')
  first.events.ended!('completed')
  first.close()
  assert.equal(meter().occupied,0)
  assert.equal(first.job.meter?.state,'ended')
  assert.ok(first.job.meter?.firstAt&&first.job.meter?.endedAt)
  assert.equal(db.prepare('SELECT count(*) n FROM queue_budgets').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM queue_items').get()?.n,0)
})

test('用满名额后排队，重复唤醒不会重复派发，等待中停止只撤销本人这题',async t=>{
  const {open,meter,occupy}=sample(t),release=occupy()
  const first=open(),wait=first.turn.acquire()
  assert.equal(first.job.phase,'等待名额')
  first.turn.wake()
  first.stop.abort()
  await assert.rejects(wait)
  first.close()
  assert.equal(first.job.meter?.state,'notStarted')
  assert.equal(meter().occupied,1)
  const other=open(),pending=other.turn.acquire()
  release()
  other.turn.wake()
  other.turn.wake()
  await pending
  assert.equal(meter().occupied,1)
  other.close()
  assert.equal(meter().occupied,0)
})

test('断管和中断缺证不释放，新的同会话问题在消费草稿前就被拦截',async t=>{
  const {open,meter}=sample(t),attempt=open()
  await attempt.turn.acquire()
  attempt.events.submitted!()
  attempt.events.started!()
  assert.throws(()=>attempt.events.ended!('unknown'))
  attempt.close()
  assert.equal(attempt.job.state,'interrupted')
  assert.equal(attempt.job.meter?.state,'unknown')
  assert.equal(meter().occupied,1)
  assert.throws(open,/上一轮问答结果待核实/)
})

test('冷启根据预留记录区分仅等待和已领取，旧快照不能释放在途名额或虚报已发送',async t=>{
  const {db,scope,open,meter}=sample(t)
  db.exec("ATTACH ':memory:' AS local_projects")
  db.exec('CREATE TABLE local_projects.jobs(id TEXT PRIMARY KEY,scope TEXT,body TEXT,running INTEGER)')
  const first=open(),second=open()
  // 保留同为 waiting 的旧 UI 快照；只让其中一题真正取得名额。
  for(const {job} of [first,second])db.prepare('INSERT INTO local_projects.jobs VALUES (?,?,?,1)').run(job.id,scope,JSON.stringify(job))
  await second.turn.acquire()
  restoreChatTurns(db,scope)
  restoreChatTurns(db,scope)
  const rows=db.prepare('SELECT body,running FROM local_projects.jobs ORDER BY rowid').all()
  assert.deepEqual(rows.map(({body,running})=>[JSON.parse(String(body)).meter.state,running]),[['notStarted',0],['unknown',0]])
  assert.equal(meter().occupied,1)
  assert.throws(open,/上一轮问答结果待核实/)
})

test('原问答必须是当前个人主会话已结束且逐字相同的回答，其他聊天、伪造内容或未决回合不能建立关联',async t=>{
  const {db,records,scope,open}=sample(t)
  db.exec("ATTACH ':memory:' AS local_projects")
  db.exec('CREATE TABLE local_projects.jobs(id TEXT PRIMARY KEY,scope TEXT,project TEXT,body TEXT,running INTEGER)')
  const {job,turn,events,close}=open(),batch=randomUUID()
  const current=records.locate()
  const other=current.chats.find(row=>row.title!=='主会话')!
  records.rememberView({scopeId:scope,chatId:current.chatId})
  job.project=job.origin=current.chatId
  await turn.acquire()
  events.submitted!()
  events.started!()
  events.ended!('completed')
  close()
  // 构造本地已结算样本。记录中任何一个字段不同都要拒绝，不能从相同回答文字反推所有者。
  job.output='整理展台'
  job.state='ended'
  db.prepare('UPDATE queue_calls SET sessionId=? WHERE attemptId=?').run('manager:'+current.chatId,job.id)
  db.prepare('INSERT INTO local_projects.jobs VALUES (?,?,?,?,0)').run(job.id,scope,current.chatId,JSON.stringify(job))
  db.prepare('INSERT INTO plan_batches VALUES (?,?,?)').run(batch,scope,'不同的原文')
  const link=()=>atomic(db,()=>recordManagerAnswer(db,batch,job.id))
  assert.throws(link,/SOURCE_CHANGED/)
  db.prepare('UPDATE plan_batches SET message=? WHERE requestId=?').run(job.output,batch)
  records.rememberView({scopeId:scope,chatId:other.chatId})
  assert.throws(link,/SCOPE_DENIED/)
  records.rememberView({scopeId:scope,chatId:current.chatId})
  db.prepare('UPDATE local_projects.jobs SET running=1').run()
  assert.throws(link,/SCOPE_DENIED/)
  db.prepare('UPDATE local_projects.jobs SET running=0').run()
  link()
  assert.equal(db.prepare('SELECT count(*) AS n FROM plan_manager_sources').get()?.n,1)
  assert.equal(originTasks(db,scope),undefined)
})
