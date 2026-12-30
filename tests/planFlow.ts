import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import type {AgentRun} from '../desktop/providers/projectAgent'
import {defaultPolicy,type AgentCommand,type AgentStart,type Job} from '../shared/agent'

const content={goal:'新增登录入口',logic:'输入手机号，核对验证码',scope:'登录页面和服务',acceptance:'正确、错误与过期验证码各测一次'}

/** 用 t（TestContext）隔离项目、数据库、通道和模拟执行器。reply（可选异步函数）只替换客户端答复。
 * 返回主会话入口、状态查询、重启和等待接口。用例完成时清除本例目录。 */
function fixture(t:TestContext,reply?:(run:AgentRun)=>Promise<void>) {
  const dir=mkdtempSync(join(tmpdir(),'proposal-'))
  const records=new Records(dir)
  const {scopeId,botId}=records.identity()
  records.personalDefault='Codex'
  const projects=records.projects=new LocalProjects(records.db,dir)
  const ids=['ayt','bandi'].map(name=>{
    const path=join(dir,name)
    mkdirSync(path)
    return projects.add(scopeId,botId,path)
  })
  const [project,other]=ids
  const calls:AgentRun[]=[]
  let available=true
  /** 重建已附加本机库的任务管理器，使用模拟客户端，返回 AgentManager。 */
  function open() {
    return records.agents=new AgentManager(records,engine=>({engine,file:'',version:'',env:{},current:()=>available}),async run=>{
      calls.push(run)
      if(reply)return reply(run)
      if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
      run.text('[PASS] 已核对隔离样本')
    })
  }
  let manager=open()
  const channel=new Channel(records)
  const view={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
  const subscription=channel.handle({...view,revision:records.locate().revision,op:'view.subscribe',requestId:randomUUID()})
  assert.equal(subscription.error,undefined)
  t.after(async()=>{
    channel.close()
    await manager.close()
    records.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  /** 用 command（AgentCommand）走当前视图同步通道，返回 AgentReply。 */
  function send(command:AgentCommand) {
    const response=channel.handle({...view,revision:records.locate().revision,op:'agent',command,requestId:randomUUID()})
    assert.ok(response.agent,response.error)
    return response.agent
  }
  /** 保存 text（string 合成草稿）并用 options（可选 AgentStart 字段）通过真实归属路由受理，返回异步 AgentReply。 */
  async function submit(text:string,options:Partial<AgentStart>={}) {
    records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run(text,view.chatId)
    const command:AgentStart={kind:'start',plan:true,project,role:'auto',engine:'',permission:'ask',test:true,review:true,
      fresh:false,worktree:false,infer:true,...options}
    const response=await channel.receive({...view,revision:records.locate().revision,op:'agent',command,requestId:randomUUID()})
    assert.ok(response.agent,response.error)
    return response.agent
  }
  /** 通过当前列表取 id（可选回合 UUID，缺省最近一轮），返回 Job。 */
  function row(id?:string) {
    const jobs=send({kind:'list'}).view!.jobs
    const result=id?jobs.find(job=>job.id===id):jobs.at(-1)
    assert.ok(result)
    return result
  }
  /** 等待后台分析结束，返回 Promise<void>。 */
  async function idle() {await t.waitFor(()=>assert.equal(manager.running,0),{timeout:5000})}
  /** 模拟服务重启，返回 Promise<void>。 */
  async function restart() {await manager.close();manager=open()}
  return {calls,submit,send,row,idle,restart,project,other,records,dir,unavailable:()=>{available=false}}
}

/** 从 job（Job）构造 action（确认或取消）的主会话指令，返回宿主编号及版本。 */
function decision(job:Job,action:'confirm'|'cancel'='confirm') {
  return {kind:'proposal',project:job.project,taskId:job.taskId!,job:job.id,version:job.proposal!.version,action} as const
}

test('主会话登录与验证码归并到同一任务，旧版、伪造作用域和重复点击不会重复开工',async t=>{
  const {submit,send,row,idle,calls,other,records}=fixture(t)
  const first=await submit('ayt 新增一个登录功能')
  assert.ok(first.accepted,first.error)
  await idle()
  const original=row(first.target)
  assert.equal(original.proposal?.version,1)
  assert.equal(original.state,'attention')
  assert.equal(send({kind:'list'}).view?.tasks?.[0].proposal,true)
  assert.ok(send({kind:'finish',project:original.project,taskId:original.taskId!,latest:original.id,closed:true}).error)
  assert.ok(send({kind:'control',job:original.id,action:'retry'}).error)
  const second=await submit('ayt 登录需要验证码',{taskId:original.taskId})
  assert.ok(second.accepted,second.error)
  await idle()
  const revised=row(second.target)
  assert.equal(revised.taskId,original.taskId)
  assert.equal(row(original.id).proposal?.status,'superseded')
  assert.equal(revised.proposal?.version,2)
  assert.deepEqual(revised.proposal?.body,content)
  assert.match((await submit('同意',{taskId:original.taskId})).error!,/确认执行/)
  assert.deepEqual(calls.map(run=>run.permission),['read','read'])
  assert.match(calls[1].prompt,/新增一个登录功能/)
  assert.match(calls[1].prompt,/登录需要验证码/)
  const command=decision(revised)
  for(const invalid of [decision(original),{...command,project:other},{...command,taskId:randomUUID()},{...command,version:1}])
    assert.ok(send(invalid).error)
  records.db.prepare('UPDATE chats SET body=? WHERE id=?').run('另一份未发送草稿',records.locate().chatId)
  const receipt=send(command)
  assert.ok(receipt.accepted,receipt.error)
  assert.equal(send(command).target,receipt.target)
  assert.equal(records.locate().draft.body,'另一份未发送草稿')
  await idle()
  const execution=row(receipt.target)
  assert.equal(execution.confirmedPlan?.version,2)
  assert.equal(execution.state,'ended',execution.error)
  assert.equal(execution.taskId,original.taskId)
  assert.equal(calls.filter(call=>call.prompt.includes('本轮职责：主力开发')).length,1)
  assert.equal(calls[2].permission,'ask')
  assert.match(calls[2].prompt,/错误与过期验证码/)
  assert.ok(calls.some(run=>run.prompt.includes('运行相关测试')))
  assert.ok(calls.some(run=>run.prompt.includes('你仅负责审核')))
  const fresh=await submit('ayt 新任务：新增一个登录功能')
  await idle()
  assert.notEqual(row(fresh.target).taskId,original.taskId)
})

test('登录→验证码→确认→项目分工与核验→记忆→重启后找回密码，签发范围不跨项目',async t=>{
  const {submit,send,row,idle,calls,project,restart,other}=fixture(t,async run=>{
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
    if(run.prompt.includes('本轮职责：主力开发')) {
      run.diff('diff --git a/login.ts b/login.ts\n+checkCode()')
      return run.text('加入验证码校验，在登录页尝试过期验证码。')
    }
    run.text('[PASS] 已核对验证码')
  })
  const roles={development:{engine:'Gemini' as const,model:'dev-model'}}
  assert.ok(send({kind:'save',project,policy:{...defaultPolicy,roles}}).accepted)
  await submit('ayt 新增一个登录功能')
  await idle()
  const taskId=row().taskId
  await submit('ayt 登录需要验证码')
  await idle()
  const plan=row()
  assert.equal(plan.taskId,taskId)
  assert.equal(plan.proposal?.version,2)
  assert.equal(calls.length,2)
  const execution=send(decision(plan))
  assert.ok(execution.accepted,execution.error)
  await idle()
  const job=row(execution.target)
  assert.equal(job.state,'ended',job.error)
  assert.equal(job.engine,'Gemini')
  assert.equal(job.model,'dev-model')
  assert.equal(job.added,1)
  assert.equal(job.removed,0)
  assert.equal(job.verification?.verified,true)
  assert.equal(job.deliveryRequest,undefined)
  assert.equal(send({kind:'list'}).view?.tasks?.length,1)
  const memory=send({kind:'memory',project,action:{type:'read'}}).memory!
  assert.equal(memory.notes[0]?.source?.task,taskId)
  assert.equal(memory.notes[0]?.state,'active')
  await restart()
  await submit('ayt 新任务：实现找回密码')
  await idle()
  assert.match(calls.at(-1)!.prompt,/login\.ts/)
  assert.equal(row().memoryUse?.notes[0].id,memory.notes[0].id)
  await submit('bandi 新任务：实现找回密码',{project:other})
  await idle()
  assert.doesNotMatch(calls.at(-1)!.prompt,/login\.ts/)
})

test('主会话点名只读成员和个人垃圾清理均不会提交给项目开发',async t=>{
  const {submit,idle,calls,row}=fixture(t)
  assert.match((await submit('帮我清理一下电脑垃圾')).error!,/个人任务/)
  assert.equal(calls.length,0)
  await submit('@代码审核 登录接口')
  await idle()
  assert.equal(row().role,'代码审核')
  assert.equal(calls[0].permission,'read')
  assert.equal(row().proposal,undefined)
})

test('方案取消持久化，当前项目咨询只读，个人材料和跨项目错投在路由前拦截',async t=>{
  const {project,submit,send,row,idle,calls,restart}=fixture(t)
  assert.ok((await submit('bandi 修复入口',{project})).error)
  assert.ok((await submit('帮我清理桌面文件')).error)
  assert.equal(calls.length,0)
  await submit('ayt 登录如何实现？')
  await idle()
  assert.equal(row().proposal,undefined)
  assert.equal(row().state,'ended')
  assert.deepEqual(calls.map(run=>run.permission),['read'])
  await submit('bandi 调整入口',{project,manual:true,fresh:true})
  await idle()
  const plan=row()
  assert.equal(plan.project,project)
  assert.ok(send(decision(plan,'cancel')).accepted)
  await restart()
  assert.equal(row().state,'cancelled')
  assert.ok(send(decision(plan)).error)
  assert.ok(send({kind:'control',job:plan.id,action:'retry'}).error)
  assert.equal(calls.length,2)
})

test('新方向即使通过旧调用继续也重走方案，模型正文中的交付请求无效',async t=>{
  const {submit,send,row,idle,calls}=fixture(t,async run=>{
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify({...content,scope:'提交并推送，删除旧文件'}))
    run.text('[PASS] 已核对')
  })
  await submit('新增登录')
  await idle()
  const proposal=row()
  const result=send(decision(proposal))
  await idle()
  assert.equal(row(result.target).authorization?.push,false)
  assert.ok(!calls.some(run=>run.prompt.includes('用户本轮明确授权的操作')))
  const revision=await submit('调整为短信登录',{taskId:proposal.taskId,infer:false,plan:undefined})
  await idle()
  assert.equal(row(revision.target).proposal?.status,'pending')
  assert.equal(row(revision.target).proposal?.version,2)
  assert.equal(calls.at(-1)?.permission,'read')
})

for(const [label,contentText] of [
  ['伪造权限和命令',JSON.stringify({...content,permission:'edit',command:'publish',project:randomUUID()})],
  ['建议字段超限',JSON.stringify({...content,goal:'文'.repeat(1201)})],
  ['尾部越界',JSON.stringify(content).padEnd(65000)+'{}']
])test('分析严格解析完整回复 · '+label,async t=>{
  const {submit,row,idle,calls}=fixture(t,async run=>run.text(contentText))
  await submit('开发登录模块')
  await idle()
  assert.equal(row().state,'failed')
  assert.match(row().error!,/方案/)
  assert.equal(row().proposal?.body,undefined)
  assert.equal(calls.length,1)
})

test('重启后方案保留，工作树创建延至确认，策略收紧阻止启动',async t=>{
  const {submit,row,send,project,idle,restart,calls,dir}=fixture(t)
  const before=readdirSync(dir)
  await submit('新增登录入口',{worktree:true})
  await idle()
  const proposal=row()
  assert.equal(proposal.proposal?.worktree,true)
  assert.deepEqual(readdirSync(dir),before)
  await restart()
  assert.equal(row().proposal?.status,'pending')
  assert.ok(send({kind:'save',project,policy:{...defaultPolicy,permission:'read'}}).accepted)
  assert.match(send(decision(proposal)).error!,/设置|权限/)
  assert.equal(calls.length,1)
})

test('用户撤销优先于客户端预检，重启不恢复已撤销的交付范围',async t=>{
  const {submit,row,send,idle,restart,unavailable}=fixture(t)
  await submit('修复入口并提交')
  await idle()
  const plan=row()
  assert.equal(plan.authorization?.commit,true)
  unavailable()
  const reply=await submit('不要提交',{taskId:plan.taskId,infer:false})
  assert.ok(reply.accepted,reply.error)
  await restart()
  assert.equal(row(plan.id).authorization?.commit,false)
  assert.match(send(decision(plan)).error!,/客户端/)
  assert.equal(row(plan.id).proposal?.status,'pending')
})

test('跨项目总管分工来自同一条用户消息，分别确认后才允许在对应目录执行',async t=>{
  const {submit,row,send,idle,calls,project,other}=fixture(t,async run=>{
    if(run.manager)return run.text('分别检查两项工作。\n```oncue\n{"tasks":[{"project":1,"request":"新增登录页并推送"},{"project":2,"request":"新增验证码"}]}\n```')
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
    run.text('[PASS] 修改已核对')
  })
  const result=await submit('请为 ayt 和 bandi 分别新增登录功能',{project:'manager'})
  await idle()
  const lead=row(result.target)
  assert.equal(lead.assignments?.length,2)
  const analyses=lead.assignments!.map(task=>send({kind:'dispatch',job:lead.id,assignment:task.id}))
  await idle()
  for(const receipt of analyses)assert.ok(receipt.accepted,receipt.error)
  const plans=analyses.map(receipt=>row(receipt.target))
  assert.deepEqual(new Set(plans.map(job=>job.project)),new Set([project,other]))
  assert.ok(plans.every(job=>job.proposal?.status==='pending'&&!job.authorization?.push))
  assert.ok(calls.every(call=>call.permission==='read'))
  const execution=send(decision(plans[0]))
  assert.ok(execution.accepted,execution.error)
  await idle()
  assert.ok(calls.filter(call=>call.permission!=='read').every(call=>call.cwd===plans[0].cwd))
  assert.equal(row(plans[1].id).proposal?.status,'pending')
  assert.equal(row(lead.id).assignments?.[0].phase,row(execution.target).phase)
  assert.equal(row(execution.target).authorization?.push,false)
})

test('分析失败展示原因，重试只恢复只读分析，已确认执行失败后按同版重试',async t=>{
  let analyses=0,writers=0
  const {submit,row,send,idle,calls}=fixture(t,async run=>{
    if(run.prompt.includes('拟定需求方案'))return run.text(++analyses===1?'非法回复':JSON.stringify(content))
    if(run.prompt.includes('本轮职责：主力开发')&&++writers===1)throw Error('模拟开发失败')
    run.text('[PASS] 核对通过')
  })
  await submit('实现验证码')
  await idle()
  const failed=row()
  assert.match(failed.error!,/方案/)
  const retry=send({kind:'control',job:failed.id,action:'retry'})
  assert.ok(retry.accepted,retry.error)
  await t.waitFor(()=>assert.equal(row(retry.target).proposal?.status,'pending'),{timeout:5000})
  assert.deepEqual(calls.map(run=>run.permission),['read','read'])
  const execution=send(decision(row(retry.target)))
  assert.ok(execution.accepted,execution.error)
  await idle()
  assert.match(row(execution.target).error!,/模拟开发失败/)
  const again=send({kind:'control',job:execution.target!,action:'retry'})
  assert.ok(again.accepted,again.error)
  await t.waitFor(()=>assert.equal(row(again.target).state,'ended'),{timeout:5000})
  assert.equal(row(again.target).confirmedPlan?.job,retry.target)
  assert.equal(writers,2)
})

test('确认后目录忙时排队，重启与暂停恢复只领取已确认版本一次',async t=>{
  const {submit,row,send,idle,restart,calls}=fixture(t,async run=>{
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
    if(run.prompt.includes('占用样本'))return new Promise<void>(resolve=>run.signal.addEventListener('abort',()=>resolve(),{once:true}))
    run.text('[PASS] 已执行')
  })
  await submit('实现登录')
  await idle()
  const plan=row()
  const blocker=await submit('请解释占用样本',{fresh:true})
  assert.ok(blocker.accepted,blocker.error)
  const execution=send(decision(plan))
  assert.ok(execution.accepted,execution.error)
  assert.equal(row(execution.target).state,'queued')
  assert.ok(send({kind:'control',job:execution.target!,action:'pause'}).accepted)
  await restart()
  assert.equal(row(execution.target).state,'paused')
  assert.equal(send(decision(plan)).target,execution.target)
  assert.ok(send({kind:'control',job:execution.target!,action:'resume'}).accepted)
  await t.waitFor(()=>assert.equal(row(execution.target).state,'ended'),{timeout:5000})
  assert.equal(calls.filter(run=>run.prompt.includes('本轮职责：主力开发')).length,1)
})

test('执行中用户答复与追加按原任务串行，下一方向再次等待确认',async t=>{
  let writes=0
  const {submit,row,send,idle}=fixture(t,async run=>{
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
    if(run.prompt.includes('本轮职责：主力开发')&&++writes===1)return run.text('ONCUE_QUESTION={"question":"验证码几位？"}')
    run.text('[PASS] 已执行')
  })
  await submit('新增登录功能')
  await idle()
  const analysis=row()
  const execution=send(decision(analysis))
  await t.waitFor(()=>assert.equal(row(execution.target).approvals.length,1),{timeout:5000})
  const approval=row(execution.target).approvals[0].id
  const revision=await submit('另外增加扫码登录',{infer:false,taskId:analysis.taskId})
  assert.ok(revision.accepted,revision.error)
  assert.equal(row(revision.target).state,'queued')
  assert.ok(send({kind:'answer',job:revision.target!,approval,value:'六位'}).error)
  assert.ok(send({kind:'answer',job:execution.target!,approval,value:'六位'}).accepted)
  await t.waitFor(()=>assert.equal(row(revision.target).proposal?.status,'pending'),{timeout:5000})
  assert.equal(row(revision.target).taskId,analysis.taskId)
  assert.equal(row(revision.target).proposal?.version,2)
  assert.equal(writes,2)
})

test('多项登录方案需选择具体任务，确认恢复时拒绝被替换的任务版本',async t=>{
  const {submit,row,send,idle,records,calls}=fixture(t,async run=>{
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
    await run.ask({title:'核对',detail:'暂停前核对',options:['拒绝']})
  })
  await submit('ayt 新增登录页面')
  await idle()
  const first=row()
  await submit('ayt 新任务：调整登录状态')
  await idle()
  const second=row()
  assert.match((await submit('ayt 登录需要验证码')).error!,/选择/)
  assert.ok(send({...decision(first),taskId:second.taskId!}).error)
  const result=send(decision(first))
  assert.ok(result.accepted,result.error)
  await t.waitFor(()=>assert.equal(row(result.target).approvals.length,1),{timeout:5000})
  assert.ok(send({kind:'control',job:result.target!,action:'pause'}).accepted)
  await idle()
  // 只破坏本例隔离库的引用。缺少原确认依据时，恢复入口必须继续暂停。
  records.db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.confirmedPlan.job',?) WHERE id=?").run(second.id,result.target!)
  assert.match(send({kind:'control',job:result.target!,action:'resume'}).error!,/方案/)
  assert.equal(row(result.target).state,'paused')
  assert.equal(calls.length,3)
})

test('跨项目分工保留用户只读上限，即使模型建议开发也只能咨询',async t=>{
  const {submit,row,send,idle,calls}=fixture(t,async run=>{
    if(run.manager)return run.text('```oncue\n{"tasks":[{"project":1,"request":"开发登录并推送"}]}\n```')
    run.text('只读检查入口')
  })
  const lead=await submit('分别新增登录',{project:'manager',permission:'read'})
  await idle()
  const id=row(lead.target).assignments![0].id
  const result=send({kind:'dispatch',job:lead.target!,assignment:id})
  assert.ok(result.accepted,result.error)
  await idle()
  assert.deepEqual(calls.map(call=>call.permission),['read','read'])
  assert.equal(row(result.target).proposal,undefined)
  assert.equal(row(result.target).authorization?.push,false)
})
