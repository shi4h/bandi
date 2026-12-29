import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {refusalLedger} from './w20-desk-refusal-state.mjs'

/** 只在内存建最小审批与队列表。首个命令恒为被拒，测试数据刻意不提供原文、密钥或磁盘连接。 */
function memory(){
  const db=new DatabaseSync(':memory:')
  db.exec(`
    PRAGMA application_id=0x42445233;
    PRAGMA user_version=1;
    CREATE TABLE auth_evidence(seq,id,scope,taskId,step,attemptId,version,basis,createdAt,expiresAt,decidedAt,
      consumedAt,finishedAt,reason,receiptId,proved,originalReceipt,originalId,state,spec,result);
    INSERT INTO auth_evidence VALUES
      (1,'原','甲','单','开发','次',1,'写入','2026-01-01T00:00:00Z','2026-01-01T00:10:00Z','2026-01-01T00:00:01Z',
       '2026-01-01T00:00:01Z','2026-01-01T00:00:02Z','','写回',1,NULL,NULL,'succeeded',
       '{"kind":"write","before":"前","after":"后"}','{"version":"后版"}'),
      (2,'旧','甲','单','开发','次',1,'原测','2026-01-01T00:00:03Z','2026-01-01T00:10:03Z','2026-01-01T00:00:04Z',
       NULL,'2026-01-01T00:00:04Z','不同意',NULL,0,NULL,'原','denied',
       '{"kind":"command","before":"后","after":"后","version":"后版","stamp":"命令"}',NULL);
    CREATE TABLE auth_decisions(action,choice,at,reason);
    INSERT INTO auth_decisions VALUES('原','allow','2026-01-01T00:00:01Z',''),('旧','propose','2026-01-01T00:00:03Z',''),
      ('旧','deny','2026-01-01T00:00:04Z','不同意');
    CREATE TABLE queue_live(id,scope,taskId,step,attemptId,lane,state,workState,approvalId,expired);
    INSERT INTO queue_live VALUES('原项','甲','单','开发','次','组','stopped','paused',NULL,0),
      ('下游','甲','单','复核',NULL,'后组','paused','paused',NULL,0);
    CREATE TABLE queue_attempts(id,itemId,state,startedAt,endedAt,threadId,turnId);
    INSERT INTO queue_attempts VALUES('次','原项','stopped','已起','已停','线','轮');
    CREATE TABLE queue_calls(scope,taskId,attemptId,sessionId,state,reservedAt);
    INSERT INTO queue_calls VALUES('甲','单','次','组','ended','已留');
    CREATE TABLE queue_events(label);
    CREATE TABLE plan_sample_attempts(scope,taskId,step,version,attemptId,threadId,turnId);
    INSERT INTO plan_sample_attempts VALUES('甲','单','开发',1,'次','线','轮');
    CREATE VIEW auth_actions AS SELECT * FROM auth_evidence;
    CREATE VIEW org_work AS SELECT * FROM queue_live;
    CREATE VIEW queue_items AS SELECT * FROM queue_live;
  `)
  // 只统计条数的事实仍有各自独立表，允许针对性多插一条验证拒收。
  for(const table of ['review_versions','organization_answers','attempts','chat_history','personal_memory','task_runs'])
    db.exec('CREATE TABLE '+table+'(n)')
  for(const table of ['auth_results','review_tasks','lead_tasks','plan_versions'])
    db.exec('CREATE TABLE '+table+'(n);INSERT INTO '+table+' VALUES(1)')
  return db
}

/** 依据本次选择仅新增一个待批请求。明确批准前不写新决定、领取或回执，不替换已拒绝的旧请求。 */
function addNext(db,next,pending){
  const spec=JSON.stringify({kind:next,before:'后',after:next==='undo'?'前':'后',version:'后版',stamp:next==='undo'?'撤销':'命令'})
  db.prepare(`INSERT INTO auth_evidence VALUES(3,'新','甲','单','开发','次',1,'再核',
    '2026-01-01T00:00:04Z','2026-01-01T00:10:04Z',NULL,NULL,NULL,'',NULL,0,NULL,'原','pending',?,NULL)`).run(spec)
  if(pending){
    db.exec(`UPDATE queue_live SET state='running',workState='running',approvalId='新' WHERE id='原项';
      UPDATE queue_live SET state='queued',workState='waiting' WHERE id='下游';
      UPDATE queue_attempts SET state='running',endedAt=NULL;
      UPDATE queue_calls SET state='started';`)
    return
  }
  // 批准后原尝试仍只有一笔计量，命令有退出码而反向操作只有文件回执。
  db.exec(`INSERT INTO auth_decisions VALUES('新','allow','2026-01-01T00:00:06Z','');
    INSERT INTO auth_results VALUES(2);
    UPDATE auth_evidence SET state='succeeded',proved=1,originalReceipt='写回',receiptId='另回',
      decidedAt='2026-01-01T00:00:06Z',consumedAt='2026-01-01T00:00:07Z',finishedAt='2026-01-01T00:00:08Z' WHERE id='新';`)
  if(next==='command')db.exec(`UPDATE auth_evidence SET result='{"exitCode":0}' WHERE id='新';
    UPDATE queue_live SET state='done',workState='done' WHERE id='原项';
    UPDATE queue_live SET state='queued',workState='waiting' WHERE id='下游';
    UPDATE queue_attempts SET state='done';`)
}

/** 在隔离上下文运行原查询本体，仅提供这个内存库，并禁止观察器修改样本和访问其他文件。 */
function sample(next,pending=false,patch=''){
  const db=memory(),profile='仅内存',database=join(profile,'bandi-p3-review.sqlite')
  if(next)addNext(db,next,pending)
  db.exec(patch)
  const modules={'node:path':{join},'node:crypto':{createHash},
    'node:fs':{lstatSync:()=>({isFile:()=>true,nlink:1}),realpathSync:{native:value=>value}},
    'node:sqlite':{DatabaseSync:function(file,flags){
      assert.ok(file===database&&flags.readOnly===true)
      db.exec('PRAGMA query_only=1')
      return db
    }}}
  const read=runInNewContext('('+refusalLedger.toString()+')',{process:{getBuiltinModule:key=>modules[key]}})
  const data=read({app:{isPackaged:true,getPath:()=>profile}},{database,profile,origin:{attempt:'次',first:'原',command:'旧',follow:'新'},
    key:{scopeId:'甲',taskId:'单',version:1,stepId:'开发'},proof:{next,pending,reason:'不同意'}})
  return structuredClone(data)
}

test('拒测另批的唯一回执不能由原拒绝或重任凭证取代',()=>{
  assert.equal(sample('').state,'stopped')
  for(const next of ['undo','command']){
    const first=sample(next,true),last=sample(next)
    assert.equal(first.state,'running')
    assert.equal(last.state,next==='undo'?'stopped':'done')
    assert.equal(first.mark,last.mark)
    assert.equal(first.link,last.link)
    // 变动单一时间、决定或身份均不得认定新申请取得原审批权限。
    for(const patch of ["UPDATE auth_evidence SET originalId='旧' WHERE id='新'",
      "UPDATE auth_evidence SET consumedAt='提前领取' WHERE id='新'",
      "UPDATE auth_evidence SET createdAt='改签' WHERE id='新'",
      "INSERT INTO auth_decisions VALUES('新','propose','时间','')"])
      assert.throws(()=>sample(next,true,patch))
    for(const patch of ["UPDATE auth_evidence SET originalReceipt='错挂' WHERE id='新'",
      "UPDATE auth_evidence SET spec='{}' WHERE id='新'","UPDATE queue_calls SET state='started'",
      "UPDATE auth_evidence SET reason='改写' WHERE id='旧'","INSERT INTO review_versions VALUES(2)"])
      assert.throws(()=>sample(next,false,patch))
  }
})
