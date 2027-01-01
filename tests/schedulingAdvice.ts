import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AgentManager} from '../desktop/agentManager'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import {SchedulingAdvice} from '../desktop/schedulingAdvice'
import {defaultPolicy,type AgentCommand,type AgentPolicy} from '../shared/agent'

/** 为 t（TestContext）挂载临时 SQLite 和两个同名项目。仅模拟客户端回答，
 * 返回实际调度入口、建议查询与本机记录，结束时关闭宿主并移除本例目录。 */
function fixture(t:TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'oncue-advice-'))
  const records=new Records(dir)
  const {scopeId,botId}=records.identity()
  records.personalDefault='Codex'
  const projects=records.projects=new LocalProjects(records.db,dir)
  const [project,other]=['one','two'].map(name=>{
    const path=join(dir,name,'demo')
    mkdirSync(path,{recursive:true})
    return projects.add(scopeId,botId,path)
  })
  let outcome='pass'
  const manager=new AgentManager(records,engine=>({engine,file:'',version:'',env:{},current:()=>true}),async run=>{
    if(run.prompt.includes('ONCUE_ROLE='))return run.text('ONCUE_ROLE=development')
    if(run.prompt.includes('根据改动选择并运行相关测试')) {
      if(outcome==='unknown')return run.text('[UNKNOWN] 范围待确认')
      if(outcome==='test')return run.text('[FAIL] 未通过')
    }
    if(run.prompt.includes('你仅负责审核')&&outcome==='review')return run.text('[FAIL] 未通过')
    run.text('[PASS] 本地样本已核对')
  },new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192})))
  t.after(async()=>{await manager.close();records.db.close();rmSync(dir,{recursive:true,force:true})})
  const advice=new SchedulingAdvice(records.db,scopeId)
  const policy:AgentPolicy={...defaultPolicy,fixes:0}
  /** 以 cmd（AgentCommand）调用实际宿主，返回 AgentReply。 */
  function send(cmd:AgentCommand) {
    return manager.handle(records.locate(),cmd,randomUUID())
  }
  for(const id of [project,other])assert.ok(send({kind:'save',project:id,policy}).accepted)
  /** 以 result（通过、失败环节或未知）执行独立回合，target（可选项目编号 string）默认首个项目。
   * repair（boolean）开启单项修复路由。返回持久化回合编号 Promise<string>。 */
  async function start(result:'pass'|'review'|'test'|'unknown',target=project,repair=false) {
    outcome=result
    const task=repair?'修复登录验证码加载失败':'调整登录入口'
    records.db.prepare('UPDATE chats SET body=? WHERE id=?').run(task,records.locate().chatId)
    const reply=send({kind:'start',project:target,role:'auto',engine:'',permission:'ask',fresh:true,worktree:false,
      plan:repair||undefined,test:true,review:true})
    assert.ok(reply.target,reply.error)
    await t.waitFor(()=>assert.equal(manager.running,0))
    const job=send({kind:'list',project:target}).view!.jobs.find(job=>job.id===reply.target)!
    assert.equal(job.state,result==='pass'?'ended':'attention',job.error)
    return reply.target
  }
  return {records,scopeId,project,other,advice,start,policy,send}
}

test('调度建议按实际主责和核验聚合，冷启动、待核实和不同任务类型分别处理',async t=>{
  const {records,project,policy,advice,start}=fixture(t)
  assert.deepEqual(advice.read(project,policy,records),[])
  await start('pass')
  await start('review')
  await start('unknown')
  assert.deepEqual(advice.read(project,policy,records),[])
  await start('review')
  const [hint]=advice.read(project,policy,records)
  assert.deepEqual({...hint,reason:''},{kind:'development',role:'development',engine:'Codex',model:'',passed:1,failed:2,check:'review',reason:''})
  assert.match(hint.reason,/审核未通过 2 次/)
  for(const result of ['test','test','pass'] as const)await start(result,project,true)
  assert.deepEqual(advice.read(project,policy,records).map(item=>[item.kind,item.check]),[['repair','test'],['development','review']])
})

test('调度建议仅使用当前有效分工，项目优先，手选与缺失、截断或失败的调用不冒充当前证据',async t=>{
  const {records,project,policy,advice,start}=fixture(t)
  const id=await start('pass')
  await start('pass')
  await start('test')
  assert.equal(advice.read(project,policy,records)[0].check,undefined)
  assert.deepEqual(advice.read(project,policy,{personalDefault:'Gemini'}),[])
  const local:AgentPolicy={...policy,roles:{development:{engine:'Codex',model:'other'}}}
  assert.deepEqual(advice.read(project,local,records),[])
  records.personalRoles={development:{engine:'Codex',model:'other'},review:{engine:'',model:''}}
  const before=structuredClone(records.personalRoles)
  assert.deepEqual(advice.read(project,policy,records),[])
  local.roles!.development={engine:'Codex',model:''}
  assert.equal(advice.read(project,local,records).length,1)
  assert.deepEqual(records.personalRoles,before)
  local.roles!.test={engine:'Codex',model:'other'}
  assert.deepEqual(advice.read(project,local,records),[])
  delete local.roles!.test
  const db=records.db
  const trace=db.prepare("SELECT id,body FROM local_projects.agent_traces WHERE job=? AND json_extract(body,'$.role')='测试验证'").get(id)!
  for(const override of [{truncated:true},{failed:true},{finished:undefined},{engine:'Gemini'}]) {
    db.prepare('UPDATE local_projects.agent_traces SET body=? WHERE job=? AND id=?')
      .run(JSON.stringify({...JSON.parse(String(trace.body)),...override}),id,trace.id)
    assert.deepEqual(advice.read(project,local,records),[])
  }
  db.prepare('DELETE FROM local_projects.agent_traces WHERE job=?').run(id)
  assert.deepEqual(advice.read(project,local,records),[])
})

test('同名项目和不同空间独立，清除仅推进本项目水位，重建服务后新回合重新累计',async t=>{
  const {records,scopeId,project,other,policy,advice,start}=fixture(t)
  for(const target of [project,other])for(const result of ['pass','pass','pass'] as const)await start(result,target)
  const second=advice.read(other,policy,records)
  assert.equal(second[0].passed,3)
  assert.equal(advice.read(project,policy,records)[0].passed,3)
  const foreign=new SchedulingAdvice(records.db,randomUUID())
  assert.deepEqual(foreign.read(project,policy,records),[])
  foreign.clear(project)
  assert.equal(advice.read(project,policy,records).length,1)
  const jobs=records.db.prepare('SELECT id,body FROM local_projects.jobs ORDER BY seq').all()
  advice.clear(project)
  advice.clear(project)
  const reopened=new SchedulingAdvice(records.db,scopeId)
  assert.deepEqual(reopened.read(project,policy,records),[])
  assert.deepEqual(reopened.read(other,policy,records),second)
  assert.deepEqual(records.db.prepare('SELECT id,body FROM local_projects.jobs ORDER BY seq').all(),jobs)
  for(const result of ['test','pass','test'] as const)await start(result)
  const [hint]=reopened.read(project,policy,records)
  assert.deepEqual([hint.passed,hint.failed,hint.check],[1,2,'test'])
})

test('V12 P10 宿主按任务类型取证，调度建议清除、模型与策略设置隔离',async t=>{
  const {project,send,policy,start}=fixture(t)
  for(const result of ['test','test','pass'] as const)await start(result,project,true)
  const query={kind:'advice',project,action:'list'} as const
  assert.equal(send(query).advice?.[0].check,'test')
  const id=await start('pass',project,true)
  const job=send({kind:'list',project}).view!.jobs.find(item=>item.id===id)
  assert.equal(job?.advice?.check,'test')
  assert.ok(send({...query,action:'clear'}).accepted)
  assert.deepEqual(send(query).advice,[])
  assert.deepEqual(send({kind:'list',project}).view!.policy,policy)
  assert.ok(send({...query,project:randomUUID()}).error)
})
