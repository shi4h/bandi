import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import {defaultPolicy,type AgentCommand,type Job} from '../shared/agent'
import {planCriteria} from '../shared/planCriteria'
import {Proposal} from '../src/Proposal'

const body={goal:'验证码登录',logic:'核对一次性验证码',scope:'登录页面',acceptance:'正确码进入首页\n过期码留在登录页；错误码提示重试'}

/** 从主会话草稿到方案确认，只有执行客户端由合成回执代替。 */
function fixture(t:TestContext,failWriter=false) {
  const dir=mkdtempSync(join(tmpdir(),'oncue-plan-'))
  const records=new Records(dir)
  records.personalDefault='Codex'
  const {scopeId,botId}=records.identity()
  const projects=records.projects=new LocalProjects(records.db,dir)
  const path=join(dir,'demo')
  mkdirSync(path)
  const project=projects.add(scopeId,botId,path)
  const channel=new Channel(records)
  const binding={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
  const view=()=>({...binding,revision:records.locate().revision,requestId:randomUUID()})
  const prompts:string[]=[]
  const sample={cores:16,load:0,availableMiB:16384}
  const policy=new AdaptiveConcurrency(()=>sample)
  function open() {
    return records.agents=new AgentManager(records,engine=>({engine,file:'',env:{},version:'1',current:()=>true}),async run=>{
      if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(body))
      prompts.push(run.prompt)
      if(failWriter)throw Object.assign(Error('模拟开发失败'),{code:'TURN_FAILED'})
      run.text('[PASS] 已核对')
    },policy)
  }
  let manager=open()
  t.after(async()=>{
    channel.close()
    await manager.close()
    records.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  assert.ok(channel.handle({...view(),op:'view.subscribe'}).snapshot)
  function send(command:AgentCommand) {
    const reply=channel.handle({...view(),op:'agent',command})
    assert.ok(reply.agent,reply.error)
    return reply.agent
  }
  function row(id:string) {
    const job=send({kind:'list'}).view!.jobs.find(job=>job.id===id)
    assert.ok(job)
    return job
  }
  async function submit(text:string,taskId?:string,reference?:string) {
    assert.ok(channel.handle({...view(),op:'draft.save',body:text,engine:'Codex'}).snapshot)
    const result=send({kind:'start',project,taskId,reference,plan:true,role:'auto',engine:'',permission:'ask',
      fresh:false,worktree:false,review:true,test:true})
    assert.ok(result.accepted&&result.target,result.error)
    await t.waitFor(()=>assert.equal(manager.running,0))
    return row(result.target)
  }
  function decide(job:Job,action:'confirm'|'cancel'='confirm') {
    return send({kind:'proposal',action,project,taskId:job.taskId!,job:job.id,version:job.proposal!.version})
  }
  async function restart() {
    await manager.close()
    manager=open()
  }
  function referenceProject() {
    const folder=join(dir,'reference')
    mkdirSync(folder)
    writeFileSync(join(folder,'README.md'),'合成登录页面说明')
    return projects.add(scopeId,botId,folder)
  }
  function relink(projectId=project) {
    assert.equal(channel.handle({...view(),op:'project.remove',projectId}).error,undefined)
    const folder=projectId===project?path:join(dir,'reference')
    assert.equal(channel.handle({...view(),op:'project.add'},[folder]).openChatId,projectId)
  }
  return {submit,decide,row,restart,prompts,db:records.db,send,relink,referenceProject,sample}
}

test('D01 确认卡逐项展示，原版编号与条件在执行和重启后相同，重复确认只取回执',async t=>{
  const {submit,decide,row,restart,prompts}=fixture(t)
  const draft=await submit('新增验证码登录功能')
  const html=renderToStaticMarkup(createElement(Proposal,{job:draft,perform:async()=>true,revise:()=>{}}))
  assert.match(html,/验收条件/)
  const items=draft.proposal!.criteria!
  assert.deepEqual(items.map(item=>item.text),['正确码进入首页','过期码留在登录页','错误码提示重试'])
  assert.equal(new Set(items.map(item=>item.id)).size,3)
  for(const item of items)assert.ok(html.includes(item.text)&&html.includes(item.id))
  const receipt=decide(draft)
  assert.ok(receipt.accepted&&receipt.target,receipt.error)
  const id=receipt.target
  await t.waitFor(()=>assert.equal(row(id).state,'ended'))
  await restart()
  assert.equal(decide(draft).target,id)
  const plan=row(id).confirmedPlan!
  assert.equal(plan.job,draft.id)
  assert.equal(plan.version,1)
  assert.deepEqual(plan.criteria,items)
  assert.deepEqual(planCriteria(plan),items)
  assert.deepEqual(row(draft.id).proposal!.criteria,items)
  assert.equal(prompts.filter(prompt=>prompt.includes('本轮职责：主力开发')).length,1)
  for(const item of items)assert.ok(prompts[0].includes(item.id)&&prompts[0].includes(item.text))
})

for(const field of ['question','proposal.body.goal','proposal.body.scope','proposal.body.acceptance',
  'proposal.criteria[0].text','proposal.criteria[0].id'])test('D01 同版本确认前拒绝漂移 · '+field,async t=>{
  const {submit,decide,row,prompts,db}=fixture(t)
  const draft=await submit('新增验证码登录功能')
  // 只在临时库模拟同一版本部分记录被替换。旧按钮仍带原回合及版本。
  db.prepare('UPDATE local_projects.jobs SET body=json_set(body,?,?) WHERE id=?').run('$.'+field,'另一个目标',draft.id)
  assert.match(decide(draft).error!,/方案/)
  assert.equal(row(draft.id).proposal!.status,'pending')
  assert.equal(prompts.length,0)
})

for(const field of ['question','confirmedPlan.criteria[1].text','confirmedPlan.criteria[1].id'])
  test('D01 已确认版本重开后拒绝重试被替换的执行记录 · '+field,async t=>{
    const {submit,decide,row,send,restart,db,prompts}=fixture(t,true)
    const draft=await submit('新增验证码登录功能')
    const job=decide(draft).target!
    await t.waitFor(()=>assert.equal(row(job).state,'failed'))
    db.prepare('UPDATE local_projects.jobs SET body=json_set(body,?,?) WHERE id=?').run('$.'+field,'改为短信实发',job)
    await restart()
    assert.match(send({kind:'control',job,action:'retry'}).error!,/方案/)
    assert.equal(row(job).state,'failed')
    assert.equal(prompts.length,1)
  })

test('D01 解除后重新关联同目录，旧确认失效，修订再取消后旧按钮均不能开工',async t=>{
  const {submit,decide,row,relink,restart,prompts,send}=fixture(t)
  const draft=await submit('新增验证码登录功能')
  relink()
  await restart()
  assert.match(decide(draft).error!,/方案/)
  await assert.rejects(submit('修改登录页的过期提示',draft.taskId),/重新关联/)
  assert.ok(send({kind:'save',project:draft.project,policy:defaultPolicy}).accepted)
  const fresh=await submit('新增验证码登录功能')
  const revised=await submit('修改登录页的过期提示',fresh.taskId)
  assert.ok(decide(fresh).error)
  assert.equal(revised.proposal?.version,2)
  const oldIds=planCriteria(draft.proposal).map(item=>item.id)
  const ids=planCriteria(revised.proposal).map(item=>item.id)
  assert.equal(ids.length,3)
  assert.ok(ids.every(id=>!oldIds.includes(id)))
  assert.ok(decide(revised,'cancel').accepted)
  await restart()
  assert.equal(row(revised.id).proposal?.status,'cancelled')
  assert.ok(decide(draft).error)
  assert.ok(decide(revised).error)
  assert.equal(prompts.length,0)
})

test('D01 仅临时参考项目撤权再关联也须重新确认范围',async t=>{
  const {submit,decide,relink,referenceProject,prompts}=fixture(t)
  const reference=referenceProject()
  const draft=await submit('新增验证码登录功能',undefined,reference)
  assert.equal(draft.usedReference,true)
  relink(reference)
  assert.match(decide(draft).error!,/方案/)
  assert.equal(prompts.length,0)
})

test('D01 原卡和执行记录同时改写范围，重试仍按确认时的原版核验',async t=>{
  const {submit,decide,row,send,db,prompts}=fixture(t,true)
  const draft=await submit('新增验证码登录功能')
  const job=decide(draft).target!
  await t.waitFor(()=>assert.equal(row(job).state,'failed'))
  const replace=db.prepare('UPDATE local_projects.jobs SET body=json_set(body,?,?) WHERE id=?')
  replace.run('$.proposal.body.scope','整个项目',draft.id)
  replace.run('$.confirmedPlan.body.scope','整个项目',job)
  assert.match(send({kind:'control',job,action:'retry'}).error!,/方案/)
  assert.equal(prompts.length,1)
})

test('D01 已确认的点名引擎在重试时不能被执行规格替换',async t=>{
  const {submit,decide,row,send,db,prompts}=fixture(t,true)
  const draft=await submit('用 Codex 开发新增验证码登录功能')
  const job=decide(draft).target!
  await t.waitFor(()=>assert.equal(row(job).state,'failed'))
  db.prepare(`UPDATE local_projects.agent_runs SET spec=json_set(spec,'$.choice.engine','Antigravity')
    WHERE seq=(SELECT seq FROM local_projects.jobs WHERE id=?)`).run(job)
  assert.match(send({kind:'control',job,action:'retry'}).error!,/方案/)
  assert.equal(prompts.length,1)
})

test('D01 旧待确认卡按原有一段验收方法执行，重开仍可按原文取回',async t=>{
  const {submit,decide,row,restart,db}=fixture(t)
  const draft=await submit('新增验证码登录功能')
  // 按升级前的格式重建合成库内的方案和执行规格。
  db.prepare("UPDATE local_projects.jobs SET body=json_remove(body,'$.proposal.criteria') WHERE id=?").run(draft.id)
  db.prepare("UPDATE local_projects.agent_runs SET spec=json_remove(spec,'$.proposalFingerprint') WHERE task=?").run(draft.taskId!)
  await restart()
  const old=row(draft.id)
  const result=decide(old)
  assert.ok(result.accepted&&result.target,result.error)
  const job=result.target
  await t.waitFor(()=>assert.equal(row(job).state,'ended'))
  await restart()
  assert.deepEqual(planCriteria(row(job).confirmedPlan),[{id:'v1-1',text:body.acceptance}])
  assert.deepEqual(planCriteria(undefined),[])
})

test('D01 E05 压力下仅封存排队，恢复名额时条件缺失先暂停，重复确认不重发',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const {submit,decide,row,restart,db,sample,prompts,send}=fixture(t)
  const draft=await submit('新增验证码登录功能')
  sample.availableMiB=0
  t.mock.timers.tick(1000)
  const job=decide(draft).target!
  assert.equal(row(job).state,'queued')
  assert.deepEqual(planCriteria(row(job).confirmedPlan),draft.proposal!.criteria)
  db.prepare("UPDATE local_projects.jobs SET body=json_remove(body,'$.confirmedPlan.criteria') WHERE id=?").run(job)
  sample.availableMiB=16384
  await restart()
  t.mock.timers.tick(3000)
  await t.waitFor(()=>assert.equal(row(job).state,'paused'))
  assert.match(row(job).error!,/方案/)
  assert.match(send({kind:'control',job,action:'resume'}).error!,/方案/)
  assert.equal(decide(draft).target,job)
  assert.equal(prompts.length,0)
})
