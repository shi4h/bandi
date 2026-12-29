import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {ownershipState} from './w20-ownership-state.mjs'
import {snapshots} from './w20-ownership.mjs'
import {testArea} from './win-test-area.mjs'

const target={scopeId:'库',taskId:'任务',version:1}
const source={target,origin:'project',kind:'export',developer:'开发步',reviewer:'复核步',
  developerPost:'开发岗',reviewerPost:'复核岗'}
const review={scopeId:target.scopeId,taskId:target.taskId,planVersion:1,version:2,attemptId:'复核',
  developerId:source.developerPost,reviewerId:source.reviewerPost,sourceStamp:'二版',testStamp:'二版',testId:'结果'}
const links={turn:'虚构回合',session:'虚构会话',installation:'虚构安装'}
const mark=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** 仅新建本例占位表和已确认分工。只包含只读 SQL 所需的列，没有共享入口、配置、真实目录或第三方服务。 */
function schema(db){
  db.exec(`PRAGMA application_id=0x42445233;PRAGMA user_version=1;
    CREATE TABLE org_posts(scope,id,active);
    CREATE TABLE org_work(scope,id,active,postId);
    CREATE TABLE review_tasks(scope,taskId,planVersion,developer,reviewer,kind,binding,stamp);
    CREATE TABLE lead_tasks(scope,taskId,version);
    CREATE TABLE review_versions(scope,taskId,planVersion,seq,id,version,stage,record,seal,testId,attemptId,receiptId);
    CREATE TABLE review_events(edition,op);
    CREATE TABLE attempts(id);
    CREATE TABLE auth_actions(id);
    CREATE TABLE queue_attempts(id,itemId,threadId,turnId,startedAt,endedAt,state);
    CREATE TABLE queue_items(id,scope,taskId,attemptId,state,lane,step,source);
    CREATE TABLE queue_calls(attemptId,scope,taskId,sessionId,state,reservedAt);
    CREATE TABLE plan_sample_attempts(scope,taskId,step,attemptId,threadId,turnId,version);
    INSERT INTO lead_tasks VALUES('库','任务',1);
    INSERT INTO org_posts VALUES('库','开发岗',1),('库','复核岗',1);
    INSERT INTO org_work VALUES('库','开发步',1,'开发岗'),('库','复核步',1,'复核岗');`)
  db.prepare("INSERT INTO review_tasks VALUES('库','任务',1,'开发步','复核步','export',?,?)")
    .run(JSON.stringify(source),mark(source))
}

/** 按原调用顺序一次插入一笔本机占用，开发首帧已启动而复核首帧仍预留。测试不把这两个阶段合并。 */
function reserve(db,id,state,charge){
  const active=state==='running',step=id==='复核'?'复核步':'开发步'
  const engine=step==='复核步'?'Antigravity':'Codex',thread=id+'线程',turn=id+'回合'
  const start=state==='claimed'?null:'开始',end=active||!start?null:'结束'
  db.prepare('INSERT INTO queue_attempts VALUES(?,?,?,?,?,?,?)').run(id,id,thread,turn,start,end,state)
  // 逐笔留有完整本机登记，后测只打断其中一处关联，验证不能仅按尝试计数推断归属。
  db.prepare("INSERT INTO queue_items VALUES(?,'库','任务',?,?,?,?,?)").run(id,id,state,thread,step,JSON.stringify({engine}))
  db.prepare("INSERT INTO queue_calls VALUES(?,'库','任务',?,?,'预留')").run(id,thread,charge)
  db.prepare("INSERT INTO plan_sample_attempts VALUES('库','任务',?,?,?,?,1)").run(step,id,thread,turn)
}

/** 模拟一次结算，仅改变既有三张表的本地状态。冷启不得再次调用本函数或创建新尝试。 */
function finish(db,id){
  db.prepare("UPDATE queue_attempts SET state='done',startedAt='开始',endedAt='结束' WHERE id=?").run(id)
  db.prepare("UPDATE queue_calls SET state='ended' WHERE attemptId=?").run(id)
  db.prepare("UPDATE queue_items SET state='done' WHERE attemptId=?").run(id)
}

/** 以原封存方式填充二版记录。测试专门用两个不同标识区分队列补测与检查结果，重封假回执也必须被识别。 */
function edition(db,stage,overrides={}){
  const record={id:'第二版',version:2,stage,stamp:'二版',testStamp:'二版',testAttempt:'补测',
    test:{attemptId:'结果',source:'memory'}}
  if(stage!=='ready'){
    record.attemptId='复核'
    record.session={passed:true,receiptId:'回执',sessionId:'复核线程',
      native:{attemptId:'复核',status:'candidate',columns:true,empty:true,links}}
  }
  // 覆盖项只用于独立反例，不能让预期核对参数随占位库一起变化。
  Object.assign(record,overrides)
  db.prepare(`UPDATE review_versions SET stage=?,record=?,seal=?,testId=?,attemptId=?,receiptId=? WHERE seq=2`)
    .run(stage,JSON.stringify(record),mark([source,record]),record.test.attemptId,
      record.attemptId??null,record.session?.receiptId??null)
}

/** 每次只在本例独占根创建虚构库，读取时另开正式只读连接。结束先关闭写端再由 testArea 校验物理根。 */
function scenario(t,exercise){
  const profile=join(testArea(t,'org').root,'profile'),database=join(profile,'bandi-p3-review.sqlite')
  mkdirSync(profile)
  const db=new DatabaseSync(database),app={isPackaged:true,getPath:()=>profile}
  const read=(stage,extra={})=>ownershipState({app},{database,profile,stage,developer:'提议',review,links,...extra})
  try{
    schema(db)
    reserve(db,'提议','running','started')
    const proposal=read('proposal')
    finish(db,'提议')
    // 仅新建本批的两次审批及两个版本，复核仍在原预留期，不能凭已出现原生正文写入候选。
    db.exec(`INSERT INTO auth_actions VALUES('写入'),('命令');
      INSERT INTO review_versions(scope,taskId,planVersion,seq,id,version,stage)
      VALUES('库','任务',1,1,'第一版',1,'returned'),('库','任务',1,2,'第二版',2,'ready')`)
    reserve(db,'补测','done','ended')
    reserve(db,'复核','claimed','held')
    edition(db,'ready')
    exercise({db,proposal,read})
  }finally{db.close()}
}

test('开发已开始、复核已预留、原交接后同版已验收，冷启不增加任何投递',t=>scenario(t,({db,proposal,read})=>{
  const compare=snapshots()
  compare('proposal',proposal)
  compare('active',read('active'))
  finish(db,'复核')
  edition(db,'reviewed')
  // 仅有同号回执还不足以证明收到，必须且只能出现一笔正式交接事件。
  assert.throws(()=>read('reviewed'),/OWNER_RECEIPT/)
  db.exec("INSERT INTO review_events VALUES('第二版','handoff')")
  compare('reviewed',read('reviewed'))
  edition(db,'accepted')
  compare('accepted',read('accepted'))
  // 冷启若错号、重复交接或额外开启问答，即使其余快照完全一致也不能据此通过。
  assert.throws(()=>read('accepted',{links:{...links,turn:'另一回合'}}),/OWNER_RECEIPT/)
  db.exec("INSERT INTO review_events VALUES('第二版','handoff')")
  assert.throws(()=>read('accepted'),/OWNER_RECEIPT/)
  db.exec("INSERT INTO attempts VALUES('额外问答')")
  assert.throws(()=>read('accepted'),/OWNER_CALLS/)
}))

test('补测队列号、检查结果号、复核尝试号、原件封存不可互换',t=>scenario(t,({db,read})=>{
  assert.throws(()=>read('active',{review:{...review,testId:'补测'}}),/OWNER_INPUT/)
  assert.throws(()=>read('active',{review:{...review,attemptId:'提议'}}),/OWNER_REVIEWER/)
  edition(db,'ready',{testAttempt:'结果'})
  assert.throws(()=>read('active'),/OWNER_RECHECK/)
  // 伪造已接收或改动封存也应单独失败，先还原检查编号以免其他条件替此处阻断。
  edition(db,'ready',{attemptId:'复核'})
  assert.throws(()=>read('active'),/OWNER_PREMATURE/)
  db.exec("UPDATE review_versions SET seal='已换件' WHERE seq=2")
  assert.throws(()=>read('active'),/OWNER_SEAL/)
}))

test('未观察到原预留、非原库、换会话、撤销任职均无归属证据',t=>scenario(t,({db,read})=>{
  assert.throws(()=>read('active',{database:'其他库'}),/OWNER_SCOPE/)
  finish(db,'复核')
  assert.throws(()=>read('active'),/OWNER_PHASE/)
  // 终态可见时同样需要本批的角色和会话，不能以已归档的结论取代核对。
  db.exec("UPDATE queue_calls SET sessionId='其他会话' WHERE attemptId='复核'")
  assert.throws(()=>read('reviewed'),/OWNER_CALLS/)
  db.exec("UPDATE org_posts SET active=0 WHERE id='复核岗'")
  assert.throws(()=>read('reviewed'),/OWNER_TASK/)
}))

/** 只为本例补齐精简夹具的原决定和计量列，模拟本批唯一验收场景。正式核验绝不建表或写回。 */
function signed(db){
  finish(db,'复核')
  edition(db,'accepted')
  db.exec("CREATE TABLE org_scopes(id,kind);INSERT INTO org_scopes VALUES('库','project'),('个人','personal')")
  for(const key of ['requestId','digest','item','at','prior','result'])db.exec('ALTER TABLE review_events ADD COLUMN '+key)
  db.exec("ALTER TABLE queue_calls ADD COLUMN paths DEFAULT '[]';ALTER TABLE queue_calls ADD COLUMN revision DEFAULT 1")
  // 两个独立事件中，验收结果必须指向当前二版。交接和验收不能互相代替。
  const stored=JSON.parse(db.prepare('SELECT record FROM review_versions WHERE seq=2').get().record)
  Object.assign(stored.session,{inputStamp:mark('本轮虚构输入'),at:'2026-01-01T00:00:00.000Z'})
  edition(db,'accepted',stored)
  db.exec("INSERT INTO review_events(edition,op) VALUES('第二版','handoff')")
  db.prepare("INSERT INTO review_events(edition,op,result) VALUES('第二版','accept',?)").run(mark(stored))
  return stored
}

test('已签收二版才允许本地回查，计量和原尝试的细项改动均反映在印记中',t=>scenario(t,({db,read})=>{
  const stored=signed(db),query=()=>read('accepted',{readback:true}).baseline
  const before=query(),{sessionId,receiptId,inputStamp,at}=stored.session
  assert.deepEqual(before,{otherScope:'个人',ledger:before.ledger,
    seal:mark(['第二版',2,'accepted','二版',sessionId,receiptId,inputStamp,at,true,'Antigravity'])})
  assert.match(before.ledger,/^[a-f0-9]{64}$/)
  assert.deepEqual(query(),before)
  // 单看状态和尝试总数不够。只改一次时间、额度修订或事件也不能算原账不变。
  db.exec("UPDATE queue_attempts SET endedAt='另一时刻' WHERE id='复核'")
  const later=query()
  assert.notEqual(later.ledger,before.ledger)
  db.exec("UPDATE queue_calls SET revision=2 WHERE attemptId='复核'")
  const changed=query()
  assert.notEqual(changed.ledger,later.ledger)
  db.exec("UPDATE review_events SET at='新值' WHERE op='handoff'")
  assert.notEqual(query().ledger,changed.ledger)
}))

test('未验收、错版验收、重复验收或找不到唯一个人空间时不启动复查',t=>scenario(t,({db,read})=>{
  const query=()=>read('accepted',{readback:true})
  signed(db)
  assert.throws(()=>read('reviewed',{readback:true}),/OWNER_SCOPE/)
  db.exec("INSERT INTO org_scopes VALUES('其他','personal')")
  assert.throws(query,/OWNER_SCOPE/)
  // 每项反例恢复自己的改动，保证失败确由本次差异引起。
  db.exec("DELETE FROM org_scopes WHERE id='其他';INSERT INTO review_events SELECT * FROM review_events WHERE op='accept'")
  assert.throws(query,/OWNER_DECISION/)
  db.exec("DELETE FROM review_events WHERE rowid=3;UPDATE review_events SET edition='第一版' WHERE op='accept'")
  assert.throws(query,/OWNER_DECISION/)
  db.exec("UPDATE review_events SET edition='第二版',result='错误' WHERE op='accept'")
  assert.throws(query,/OWNER_DECISION/)
  db.exec("DELETE FROM review_events WHERE op='accept'")
  assert.throws(query,/OWNER_DECISION/)
}))
