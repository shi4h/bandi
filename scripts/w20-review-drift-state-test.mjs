import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {testArea} from './win-test-area.mjs'
import {ownershipState} from './w20-ownership-state.mjs'
import {driftState} from './w20-review-drift-state.mjs'

const mark=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const target={scopeId:'库',taskId:'任务',version:1}
const binding={target,developer:'开发步',reviewer:'复核步',developerPost:'开发岗',reviewerPost:'复核岗',origin:'project',kind:'export'}
const review={scopeId:'库',taskId:'任务',planVersion:1,version:2,developerId:'开发岗',reviewerId:'复核岗',
  attemptId:'复核',testId:'结果',testStamp:'本版',sourceStamp:'本版'}

/** 只在测试新建的虚构库建只读脚本所需字段。占位版次、观察和调用均不来自产品或业务记录。 */
function tables(db){
  db.exec("PRAGMA application_id=0x42445233;PRAGMA user_version=1;"+
    "CREATE TABLE review_tasks(scope,taskId,planVersion,developer,reviewer,kind,binding,stamp);"+
    "CREATE TABLE lead_tasks(scope,taskId,version); INSERT INTO lead_tasks VALUES('库','任务',1);"+
    "CREATE TABLE review_versions(scope,taskId,planVersion,seq,id,version,stage,record,seal,testId,attemptId,receiptId);"+
    "CREATE TABLE review_events(edition,op,item,result); CREATE TABLE attempts(id);"+
    "CREATE TABLE auth_actions(id); INSERT INTO auth_actions VALUES(1),(2);"+
    "CREATE TABLE org_posts(scope,id,active); INSERT INTO org_posts VALUES('库','开发岗',1),('库','复核岗',1);"+
    "CREATE TABLE org_work(scope,id,active,postId); INSERT INTO org_work VALUES('库','开发步',1,'开发岗'),('库','复核步',1,'复核岗');"+
    "CREATE TABLE queue_attempts(id,itemId,threadId,turnId,startedAt,endedAt,state);"+
    "CREATE TABLE queue_items(id,scope,taskId,attemptId,state,lane,step,source,reason,workState,queueHold);"+
    "CREATE VIEW queue_live AS SELECT * FROM queue_items;"+
    "CREATE TABLE queue_calls(attemptId,scope,taskId,sessionId,state,reservedAt,revision,paths);"+
    "CREATE TABLE queue_budgets(scope,taskId,ceiling,revision); INSERT INTO queue_budgets VALUES('库','任务',3,1);"+
    "CREATE TABLE queue_events(seq,label,itemId,attemptId);"+
    "CREATE TABLE plan_sample_attempts(scope,taskId,step,attemptId,threadId,turnId,version);")
  db.prepare("INSERT INTO review_tasks VALUES('库','任务',1,'开发步','复核步','export',?,?)").run(JSON.stringify(binding),mark(binding))
}

/** 同一任务先开发，再补测，复核只允许存在预留。复核启动时间留空，以免把后续失效的肯定候选当成已签收。 */
function occupy(db,id){
  const agent=id==='复核',step=agent?'复核步':'开发步',state=agent?'claimed':'done'
  const thread=id+'原线程',turn=id+'原回合',source=JSON.stringify({engine:agent?'Antigravity':'Codex'})
  db.prepare('INSERT INTO queue_attempts VALUES(?,?,?,?,?,?,?)').run(id,id,thread,turn,agent?null:'开始',agent?null:'结束',state)
  db.prepare("INSERT INTO queue_items VALUES(?,'库','任务',?,?,?,?,?,'',?,0)").run(id,id,state,thread,step,source,agent?'running':'done')
  db.prepare("INSERT INTO queue_calls VALUES(?,'库','任务',?,?,'预留',1,'[]')").run(id,thread,agent?'held':'ended')
  db.prepare("INSERT INTO plan_sample_attempts VALUES('库','任务',?,?,?,?,1)").run(step,id,thread,turn)
}

/** 仅本例通过写端造前后两组本地状态。测试调用另开只读连接，返回值只含计数与临时印记。 */
function scenario(t){
  const profile=join(testArea(t,'org').root,'profile'),database=join(profile,'bandi-p3-review.sqlite')
  mkdirSync(profile)
  const db=new DatabaseSync(database)
  try{
    tables(db)
    for(const id of ['提议','补测','复核'])occupy(db,id)
    const first={id:'初',version:1,stage:'returned',decidedAt:'早',returnProof:{stamp:'原件'}}
    const second={id:'次',version:2,stage:'ready',test:{source:'memory',attemptId:'结果'},testAttempt:'补测',
      stamp:'本版',testStamp:'本版',resolved:{'01':'本版时间'}}
    for(const item of [first,second])db.prepare("INSERT INTO review_versions VALUES('库','任务',1,?,?,?,?,?,?,?,NULL,NULL)")
      .run(item.version,item.id,item.version,item.stage,JSON.stringify(item),mark([binding,item]),item.test?.attemptId??null)
    const record=db.prepare('INSERT INTO review_events VALUES(?,?,?,?)')
    for(const [i,op] of ['prepare','return','prepare','resolve','test'].entries()){
      const item=i<2?first:second
      record.run(item.id,op,op==='resolve'?'01':null,mark(item))
    }
    const app={isPackaged:true,getPath:()=>profile}
    const read=stale=>driftState({app},{profile,database,review,stale})
    const original=ownershipState({app},{profile,database,review,stage:'active',developer:'提议'})
    const before=read(false)
    assert.deepEqual(before.attempts,original.attempts)
    // 只在本次虚构写端安排终端状态，原 01 和测试均不改，正式回执保持空值。
    const stale={...second,stage:'stale'}
    db.prepare("UPDATE review_versions SET stage='stale',record=?,seal=? WHERE version=2").run(JSON.stringify(stale),mark([binding,stale]))
    db.exec("UPDATE queue_items SET state='unknown',workState='unknown',queueHold=1,reason='启动结果未知，保留占用，禁止重新投递。' WHERE id='复核';"+
      "UPDATE queue_attempts SET state='unknown' WHERE id='复核'; INSERT INTO queue_events VALUES(1,'结果待核实','复核','复核');")
    return {before,read,db}
  }catch(error){db.close();throw error}
}

test('原归属观察器与待核实签收保留相同预留、原二版与两份开发回执，重复查询不改原件',t=>{
  const {before,read,db}=scenario(t)
  try{
    const after=read(true)
    assert.equal(before.unknown,0)
    assert.equal(after.unknown,1)
    for(const key of ['attempts','held','version','meter'])assert.deepEqual(after[key],before[key])
    assert.notEqual(after.current,before.current)
    assert.deepEqual(after.meter,{尝试:3,额度:3,已用:2,预留:1,占用:1,模拟事件:0})
    assert.deepEqual(read(true),after)
    assert.throws(()=>read(false),/DRIFT_STAGE/)
  }finally{db.close()}
})

test('空值不能补成交付，错误结账、重复尝试、替换归属或改写用户意见一律拒绝',t=>{
  for(const sql of [
      "UPDATE review_versions SET receiptId='假回执' WHERE version=2",
      "UPDATE queue_calls SET state='ended' WHERE attemptId='复核'",
      "UPDATE queue_attempts SET startedAt='假启动' WHERE id='复核'",
      "UPDATE queue_events SET attemptId='其他号'",
      "INSERT INTO queue_events VALUES(2,'结果待核实','复核','复核')",
      "INSERT INTO queue_events VALUES(2,'模拟完成','复核','复核')",
      "UPDATE queue_budgets SET ceiling=4",
      "UPDATE plan_sample_attempts SET threadId='其他号' WHERE attemptId='复核'",
      "UPDATE review_events SET item='02' WHERE op='resolve'",
      "INSERT INTO review_events VALUES('次','handoff',NULL,'非法')",
      "INSERT INTO review_events VALUES('次','accept',NULL,'非法')"
  ]){
    // 每个破坏样例使用新建的虚构库，先确认只读查询可用，避免把缺少基础证据当作反例通过。
    const {read,db}=scenario(t)
    try{
      assert.equal(read(true).unknown,1)
      db.exec(sql)
      assert.throws(()=>read(true),/DRIFT_/)
    }finally{db.close()}
  }
})
