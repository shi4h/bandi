import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {checkLedger,undoLedger} from './w20-desk-undo-state.mjs'

/** 纯内存创建的最小故障快照。用原观察器的真实 SQL 检查两条独立申请的归属，不启动应用或打开任何磁盘库。 */
function sample(){
  const db=new DatabaseSync(':memory:')
  db.exec(`
    PRAGMA application_id=0x42445233;
    PRAGMA user_version=1;
    CREATE TABLE auth_evidence(seq,id,originalId,scope,taskId,step,attemptId,version,basis,createdAt,expiresAt,decidedAt,
      consumedAt,finishedAt,reason,receiptId,originalReceipt,proved,state,spec,result);
    INSERT INTO auth_evidence VALUES(1,'原',NULL,'甲','任务','开发','本次',1,'依据','2026-01-01T00:00:00.000Z',
      '2099-01-01T00:10:00.000Z','允许时间','领取时间','2026-01-01T00:00:01.000Z','','原回执',NULL,1,'succeeded',
      '{"kind":"write","before":"前","after":"后"}','{"version":"新版"}'),
      (2,'反','原','甲','任务','开发','本次',1,'反向依据','2026-01-01T00:00:02.000Z','2099-01-01T00:10:02.000Z',
      NULL,NULL,'2026-01-01T00:00:02.121Z','步骤或授权已变化，请重新核对。',NULL,NULL,0,'expired',
      '{"kind":"undo","version":"新版","before":"后","after":"前"}',NULL);
    CREATE TABLE queue_live(id,lane,scope,taskId,step,attemptId,state,workState,queueHold,approvalId,expired);
    INSERT INTO queue_live VALUES('原项','甲组','甲','任务','开发','本次','unknown','unknown',1,'反',1),
      ('后项','乙组','甲','任务','复核',NULL,'paused','paused',1,NULL,0);
    CREATE TABLE queue_attempts(id,itemId,state,startedAt,endedAt,threadId,turnId);
    INSERT INTO queue_attempts VALUES('本次','原项','unknown','开始时间',NULL,'线程','回合');
    CREATE TABLE queue_calls(attemptId,scope,taskId,sessionId,state,reservedAt);
    INSERT INTO queue_calls VALUES('本次','甲','任务','甲组','started','预留时间');
    CREATE TABLE plan_sample_attempts(attemptId,scope,taskId,step,version,threadId,turnId);
    INSERT INTO plan_sample_attempts VALUES('本次','甲','任务','开发',1,'线程','回合');
    CREATE TABLE auth_decisions(action,choice,at);
    INSERT INTO auth_decisions VALUES('原','allow','允许时间'),('反','propose','2026-01-01T00:00:02.000Z');
    CREATE TABLE queue_events(itemId,attemptId,label,at);
    INSERT INTO queue_events VALUES('原项','本次','提议通道失联','2026-01-01T00:00:02.122Z');
    CREATE VIEW auth_actions AS SELECT * FROM auth_evidence;
    CREATE VIEW queue_items AS SELECT * FROM queue_live;
    CREATE VIEW org_work AS SELECT * FROM queue_live;
  `)
  // 空表仅核对额外执行次数。明示一份原计划、一份交付角色和一份实际写入回执。
  for(const name of ['auth_results','plan_versions','lead_tasks','review_tasks'])
    db.exec('CREATE TABLE '+name+'(i); INSERT INTO '+name+' VALUES(1)')
  for(const name of ['review_versions','organization_answers','attempts','chat_history','personal_memory','task_runs'])
    db.exec('CREATE TABLE '+name+'(i)')
  return db
}

/** 模拟主进程回调的只读上下文，不给文件系统或真实连接对象。观察器请求非只读或其他路径时测试立即报错。 */
function observe(patch=''){
  const db=sample(),profile='仅内存',database=join(profile,'bandi-p3-review.sqlite')
  db.exec(patch)
  const modules={'node:path':{join},'node:crypto':{createHash},
    'node:fs':{lstatSync:()=>({isFile:()=>true,nlink:1}),realpathSync:{native:value=>value}},
    'node:sqlite':{DatabaseSync:function(file,flags){
      assert.ok(file===database&&flags.readOnly===true)
      db.exec('PRAGMA query_only=1')
      return db
    }}}
  // 只执行当前项目的观察器函数文本，SQL 与样本均不从外部输入，进程无权访问其他资源。
  const read=runInNewContext('('+undoLedger.toString()+')',{process:{getBuiltinModule:key=>modules[key]}})
  const data=read({app:{isPackaged:true,getPath:()=>profile}},{database,profile,attempt:'本次',approvalId:'原',
    key:{scopeId:'甲',taskId:'任务',version:1,stepId:'开发'}})
  return structuredClone(data)
}

test('实际观察查询只承认原提议在预览阶段失联且未作反向决定',()=>{
  const row=observe()
  checkLedger(row,'expired')
  for(const patch of ["UPDATE auth_evidence SET originalId='错' WHERE id='反'",
    "UPDATE auth_evidence SET spec='{}' WHERE id='反'","UPDATE queue_events SET at='2026-01-01T00:00:03.100Z'",
    "UPDATE plan_sample_attempts SET threadId='错'","INSERT INTO attempts VALUES(1)",
    "UPDATE queue_live SET attemptId='其他' WHERE step='复核'","UPDATE queue_calls SET state='ended'"])
    assert.throws(()=>checkLedger(observe(patch),'expired'))
})

test('原操作相同时区分尚未授权、明确拒绝、关联回执及错挂回执',()=>{
  // 仅替换内存样本中反向动作的事实，原执行者、回合和写入完全相同。仍在等待时原复核不能启动。
  const active=`
    DELETE FROM queue_events;
    UPDATE auth_evidence SET state='pending',reason='',finishedAt=NULL WHERE id='反';
    UPDATE queue_attempts SET state='running';
    UPDATE queue_live SET queueHold=0,expired=0,state='running',workState='running' WHERE step='开发';
    UPDATE queue_live SET queueHold=0,state='queued',workState='waiting' WHERE step='复核';`
  const first=observe(active)
  checkLedger(first,'pending')
  // 原尝试停下后不论是否撤销都释放名额，仍保留这次调用。拒绝和独立领取回执不可混用。
  const stopped=active+`
    UPDATE queue_attempts SET state='stopped',endedAt='停止时间';
    UPDATE queue_calls SET state='ended';
    UPDATE queue_live SET queueHold=1,approvalId=NULL,state='stopped',workState='paused' WHERE step='开发';
    UPDATE queue_live SET queueHold=1,state='paused',workState='paused' WHERE step='复核';
    UPDATE auth_evidence SET decidedAt='决定时间',finishedAt='结束时间' WHERE id='反';`
  const declined=observe(stopped+`
    UPDATE auth_evidence SET state='denied' WHERE id='反';
    INSERT INTO auth_decisions VALUES('反','deny','决定时间');`)
  assert.equal(checkLedger(declined,'denied'),first.reverse)
  // 关联错误时，即使表头和数目吻合，也没有资格证明撤销了这次写入。
  const approved=stopped+`
    UPDATE auth_evidence SET state='succeeded',consumedAt='领取时间',proved=1,originalReceipt='原回执',receiptId='反回执' WHERE id='反';
    INSERT INTO auth_results VALUES(2);
    INSERT INTO auth_decisions VALUES('反','allow','决定时间');`
  assert.equal(checkLedger(observe(approved),'succeeded'),first.reverse)
  assert.throws(()=>checkLedger(observe(approved+"UPDATE auth_evidence SET originalReceipt='错' WHERE id='反'"),'succeeded'))
})
