import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {authCommand} from '../shared/auth.ts'
import {after} from './auth-proof.mjs'
import {testArea} from './win-test-area.mjs'
import {authIdentity} from './w20-auth-identity.mjs'

/** 仅用本例独占空库核对主进程查询所需列和收据，不连接桌面服务、控制器或外部引擎。 */
function schema(database,allowed){
  const db=new DatabaseSync(database)
  try{
    db.exec(`PRAGMA application_id=0x42445233; PRAGMA user_version=1;
      CREATE TABLE auth_actions(seq,id,scope,taskId,step,version,attemptId,originalId,spec,state,createdAt,
        decidedAt,consumedAt,finishedAt,expiresAt);
      CREATE TABLE auth_decisions(requestId,digest,action,choice,reason,at);
      CREATE TABLE auth_results(id,action,originalReceipt,result);
      CREATE VIEW auth_evidence AS SELECT a.*,r.id AS receiptId,1 AS proved
        FROM auth_actions a JOIN auth_results r ON r.action=a.id;
      CREATE TABLE queue_calls(state); CREATE TABLE queue_events(label); CREATE TABLE org_work(state);
      CREATE TABLE queue_items(attemptId,state); CREATE TABLE review_tasks(kind,binding);
      INSERT INTO queue_calls VALUES('started'); INSERT INTO queue_items VALUES(NULL,'queued');
      INSERT INTO review_tasks VALUES('export','{"origin":"project"}')`)
    // 摘要用产品实际解析顺序生成。目标字段在外部定位和服务解析时顺序不同，不能直接按输入对象重算。
    const cmd=authCommand.parse(allowed),{approvalId,target}=cmd
    const hash=createHash('sha256').update(JSON.stringify(cmd)).digest('hex')
    // 真实审批快照按申请序号排序，旧的精简夹具漏掉 seq 会在查账前报缺列，保留产品查询所需的原序号。
    db.prepare(`INSERT INTO auth_actions VALUES(1,?,?,?,?,?,'开发',NULL,'{"kind":"write"}','succeeded',1,2,3,4,5)`)
      .run(approvalId,target.scopeId,target.taskId,target.stepId,target.version)
    // 决定、领取与写入回执分表，供拒绝缺件和重复计数的用例分别核查。
    db.prepare("INSERT INTO auth_decisions VALUES(?,?,?,'allow','',2)").run(cmd.requestId,hash,approvalId)
    db.prepare(`INSERT INTO auth_results VALUES('回执',?,NULL,'{"startedAt":3}')`).run(approvalId)
  }finally{db.close()}
}

/** 只在隔离测试进程借用窗口桥名称。原始通信号和结果由闭包持有，断言不得生成新决定号。 */
function fixture(t){
  const {root}=testArea(t,'org'),profile=join(root,'profile'),database=join(profile,'bandi-p3-review.sqlite')
  const home=join(root,'商城研发'),front=join(home,'前端'),service=join(home,'服务')
  const paths={template:join(front,'导出模板.csv'),agreement:join(service,'字段约定.csv')}
  for(const dir of [profile,home,front,service])mkdirSync(dir)
  writeFileSync(paths.template,after)
  writeFileSync(paths.agreement,'姓名,房间,电话\n')
  // 只有按原批准执行一次、尚未准备测试的现场才符合入口约束。
  const marker=join(profile,'本次操作次数.txt')
  writeFileSync(marker,'写入\n')
  const key={scopeId:randomUUID(),taskId:randomUUID(),version:1,stepId:randomUUID()}
  const first={approvalId:randomUUID(),stamp:'a'.repeat(64)}
  const approved={op:'decide',requestId:randomUUID(),target:key,...first,allow:true,reason:''}
  schema(database,approved)
  // 离线模拟仅返回页面桥回执。所有计数、物理后态和主进程查询均读上方新建的独立夹具。
  const app={isPackaged:true,getPath:()=>profile},page={evaluate:(operation,payload)=>operation(payload)}
  const ui={page,root,profile,database,projectDelivery:true,paths,
    app:{windows:()=>[page],evaluate:(operation,payload)=>operation({app},payload)}}
  const log=[],desk={target:key,stamp:'b'.repeat(64),attemptId:'开发',
    entries:[{approvalId:first.approvalId,kind:'write',state:'succeeded',receiptId:'回执'}]}
  // 不覆盖正在运行的任何真实桥。环境仅为本进程测试分支，结束后恢复。
  assert.ok(!globalThis.window)
  t.after(()=>{delete globalThis.window})
  for(const [name,value] of Object.entries({BANDI_WIN_ACCEPTANCE:'installed',BANDI_W20_CANDIDATE:'1'})){
    const old=process.env[name]
    t.after(()=>{if(old===undefined)delete process.env[name];else process.env[name]=old})
    process.env[name]=value
  }
  globalThis.window={actionApproval:command=>{
    const row=authCommand.parse(command)
    log.push(row)
    if(row.op==='read')return {requestId:row.requestId,desk}
    // 同一个申请不得改动目标、补入新印记或另起新请求号；反例只允许更改同号的布尔决定。
    assert.deepEqual(row,authCommand.parse({...approved,allow:row.allow}))
    return row.allow?{requestId:row.requestId,desk}:{requestId:row.requestId,error:'REQUEST_CONFLICT'}
  }}
  return {run:()=>authIdentity(ui,{key,first}),marker,first,desk,log,ui}
}

test('原号同义重读，同号异义拒绝，两次独立查账仍为一写零命令',async t=>{
  const {run,log}=fixture(t)
  assert.deepEqual(await run(),{同号重读:true,同号异义拒绝:true,写入:1,命令:0,允许:1,已领取:1,回执:1})
  await assert.rejects(run,/IDENTITY_USED/)
  assert.deepEqual(log.map(row=>row.op==='read'?'读':row.allow),['读',true,false,'读'])
})

test('原印记不能通过已决摘要校验时不得重放',async t=>{
  const {run,log,first}=fixture(t)
  first.stamp='c'.repeat(64)
  await assert.rejects(run,/IDENTITY_DIGEST/)
  assert.deepEqual(log,[])
})

test('原回执待核实不进入任何重交',async t=>{
  const {run,log,desk}=fixture(t)
  desk.entries[0].state='unknown'
  await assert.rejects(run,/IDENTITY_HISTORY/)
  assert.equal(log.length,1)
})

for(const error of ['REVISION_CONFLICT','SCOPE_DENIED','OUTCOME_UNKNOWN'])test('异义重交不接受 '+error,async t=>{
  const {run,log}=fixture(t),original=window.actionApproval
  // 原窗须确实返回同号冲突，核对页过期、跨窗或失联均独立中止，不继续试别的请求。
  window.actionApproval=cmd=>{
    const reply=original(cmd)
    return reply.error?{...reply,error}:reply
  }
  await assert.rejects(run,/IDENTITY_CONFLICT/)
  assert.equal(log.length,3)
})

test('同号重读若回显错号立即中止，不尝试第二个决定',async t=>{
  const {run,log}=fixture(t),original=window.actionApproval
  window.actionApproval=cmd=>({...original(cmd),requestId:cmd.allow?randomUUID():cmd.requestId})
  await assert.rejects(run,/IDENTITY_RESPONSE/)
  assert.equal(log.length,2)
})

test('原回执不变但探针多写一次也拒绝',async t=>{
  const {run,marker}=fixture(t),original=window.actionApproval
  window.actionApproval=cmd=>{
    if(cmd.allow)writeFileSync(marker,'写入\n写入\n')
    return original(cmd)
  }
  await assert.rejects(run,{name:'AssertionError'})
})
