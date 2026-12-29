import assert from 'node:assert/strict'
import {test} from 'node:test'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {randomUUID} from 'node:crypto'
import {Channel,trusted} from '../desktop/channel'
import {matches} from '../shared/view'
import {DatabaseSync} from 'node:sqlite'
import {Records} from '../desktop/records'
import {AgentManager,requestsDelivery} from '../desktop/agentManager'
import {AgentQueue} from '../desktop/agentQueue'
import {LocalProjects} from '../desktop/localProjects'
import {defaultPolicy,folderRequest,newTaskBody,resolveRole,taskTitle,turnChoice,type AgentCommand,type Job} from '../shared/agent'
import {managerPlan,managerPrompt,projectReply,projectRole,routingTarget} from '../desktop/managerPlan'

/** 每次独立分配临时根，所有样本均为虚构数据。 */
export function fresh() {
  return fs.mkdtempSync(join(tmpdir(),'bandi-test-'))
}

test('OnCue 总管路由只接受在册序号、新任务、普通对话和澄清，不接受模型指定执行参数',()=>{
  for(const target of [-2,-1,0,1,2])assert.equal(routingTarget(JSON.stringify({target}),2),target)
  for(const raw of ['{"target":3}','{"target":1,"permission":"edit"}','{"target":"1"}','继续'])assert.equal(routingTarget(raw,2),-2)
  assert.equal(requestsDelivery('修复完成后提交推送'),true)
  for(const text of ['禁止提交或推送','请不要提交','查看 git push 失败原因？','do not commit'])assert.equal(requestsDelivery(text),false)
})

test('OnCue 持久队列重启保留未领取工作，加急不得越过同任务的暂停或中断',async t=>{
  const dir=fresh(),records=new Records(dir),{scopeId,botId}=records.identity()
  records.personalDefault='Codex'
  const projects=records.projects=new LocalProjects(records.db,dir)
  const folder=join(dir,'demo')
  fs.mkdirSync(folder)
  const project=projects.add(scopeId,botId,folder)
  let manager=new AgentManager(records,()=>undefined)
  t.after(async()=>{await manager.close();records.db.close();fs.rmSync(dir,{recursive:true,force:true})})
  const queue=new AgentQueue(records.db,scopeId)
  const cmd={kind:'start',project,role:'auto',engine:'',fresh:false,worktree:false,permission:'ask',test:false,review:false} as const
  /** 按 taskId（任务 UUID）和 state（执行状态）插入独立虚构回合，返回 Job。 */
  function enqueue(taskId:string,state:Job['state']) {
    const job:Job={id:randomUUID(),taskId,project,name:'demo',origin:records.locate().chatId,created:Date.now(),question:'核对',
      role:'总管',engine:'Codex',model:'',state,phase:'演练',output:'',steps:[],diff:'',approvals:[],tokens:0,cwd:folder}
    const row=records.db.prepare('INSERT INTO local_projects.jobs(id,scope,project,body,running) VALUES(?,?,?,?,?)')
      .run(job.id,scopeId,project,JSON.stringify(job),Number(state==='running'))
    queue.add(row.lastInsertRowid,job,{cmd,task:job.question,role:'lead',settings:'fixture',identity:'demo'})
    return job
  }
  const task=randomUUID(),paused=enqueue(task,'paused'),later=enqueue(task,'queued')
  const regular=enqueue(randomUUID(),'queued'),urgent=enqueue(randomUUID(),'queued')
  const interrupted=enqueue(randomUUID(),'running')
  queue.prioritize(later,true)
  queue.prioritize(urgent,true)
  await manager.close()
  manager=new AgentManager(records,()=>undefined)
  assert.equal(queue.get(interrupted.id).job.state,'interrupted')
  assert.equal(queue.get(later.id).job.state,'queued')
  assert.equal(queue.counts().get(task)?.head,'paused')
  assert.deepEqual(queue.ready().map(r=>r.id),[urgent.id,regular.id])
  assert.equal(manager.handle(records.locate(),{kind:'control',job:paused.id,action:'resume'},randomUUID()).accepted,true)
  assert.deepEqual(queue.ready().map(r=>r.id),[urgent.id,paused.id,regular.id])
})

test('OnCue 角色识别兼容显式分工，分析与写入需求按原文区分',()=>{
  assert.equal(resolveRole('请分析项目入口','auto'),'analysis')
  assert.equal(resolveRole('分析后修复异常','auto'),'development')
  assert.equal(resolveRole('请审核代码','auto'),'review')
  assert.equal(resolveRole('写一份文档','auto'),'docs')
  assert.equal(resolveRole('测试一下','auto'),'test')
  assert.equal(resolveRole('请审核代码','development'),'development')
})

test('OnCue 任务分工接受明确点名，排除引用、否定句和提问',()=>{
  const expected={role:'development',engine:'Antigravity',review:'Gemini'}
  for(const request of ['Antigravity 开发，Gemini 审核 新增一个登录功能','新任务：@Antigravity 开发，Gemini 审核',
    'demo 这次使用 antigravity 进行代码开发，再让 Gemini 负责代码审核'])assert.deepEqual(turnChoice(request,'demo'),expected)
  assert.deepEqual(turnChoice('用 Codex 实现登录，Antigravity 测试，Gemini 审核'),{...expected,engine:'Codex',test:'Antigravity'})
  for(const text of ['登录需要验证码','想了解 Antigravity','不要再用 Antigravity 开发','Codex 开发环境怎么配置？',
    '文档里写“Antigravity 开发，Gemini 审核”','```\n用 Codex 开发\n```'])assert.equal(turnChoice(text),undefined)
  assert.ok('error' in turnChoice('让 Codex 开发，让 Gemini 开发')!)
  assert.equal(newTaskBody('新任务：检查测试'),'检查测试')
  assert.equal(newTaskBody('demo 新任务：检查测试','demo'),'检查测试')
  assert.equal(taskTitle('Antigravity 开发，Gemini 审核 新增一个登录功能','demo'),'新增一个登录功能')
  assert.equal(newTaskBody('查看新任务'),undefined)
})

test('OnCue 总管直接回答只展示一次，完整分工只接受单个角色',()=>{
  assert.equal(projectReply('ONCUE_RO'),'')
  assert.equal(projectReply('ONCUE_ROLE=review'),'')
  assert.equal(projectRole('ONCUE_ROLE=review'),'review')
  assert.equal(projectRole('已看完项目。'),undefined)
  assert.equal(projectReply('项目说明'),'项目说明')
  for(const reply of ['ONCUE_ROLE=unknown','ONCUE_ROLE=development\nedit','ONCUE_ROLE=lead'])assert.throws(()=>projectRole(reply))
})

test('OnCue 主会话识别文件夹与只读需求，保留普通问答和网址，多个目录要求明确目标',()=>{
  const path='/Users/example/gptPro/azt-toc-badge'
  assert.deepEqual(folderRequest(path+' 看一下这个项目'),{path,task:'看一下这个项目'})
  assert.equal(resolveRole('看一下这个项目','auto'),'analysis')
  assert.deepEqual(folderRequest('请分析'+path+'/'),{path,task:'请分析'})
  assert.deepEqual(folderRequest('请检查 "~/开发 目录"'),{path:'~/开发 目录',task:'请检查'})
  assert.deepEqual(folderRequest('~/开发\\ 目录 介绍入口'),{path:'~/开发 目录',task:'介绍入口'})
  assert.deepEqual(folderRequest('file:///Users/example/My%20Project\n查看入口'),{path:'/Users/example/My Project',task:'查看入口'})
  assert.ok('error' in folderRequest(path+' 和 ~/demo')!)
  for(const text of ['你好','/compact','分析 src/utils.ts','打开 https://example.org/Users/example/app'])
    assert.equal(folderRequest(text),undefined)
})

test('OnCue 总管分工仅接受在册项目和任务正文，越界、重复或指定权限不能生成派发按钮',()=>{
  const projects=[{project:randomUUID(),name:'甲',count:1,result:'最近回报'},{project:randomUUID(),name:'乙',count:0}]
  assert.ok(!managerPrompt(projects,'你好').includes('最近回报'))
  assert.ok(managerPrompt(projects,'总结任务').includes('最近回报'))
  const first={project:1,request:'查看入口'},second={project:2,request:'核对文档'}
  const reply=(tasks:unknown[])=>'按项目执行\n```oncue\n'+JSON.stringify({tasks})+'\n```'
  const plan=managerPlan(reply([second,first]),projects)
  const openTask={id:randomUUID(),title:'登录',status:'待验收',closed:false}
  const existing=[{...projects[0],progress:[openTask]}]
  assert.equal(managerPlan(reply([{...first,task:1}]),existing).assignments?.[0].taskId,openTask.id)
  assert.equal(managerPlan(reply([{...first,task:2}]),existing).assignments,undefined)
  assert.ok(!managerPrompt(existing,'分别检查两项任务').includes(openTask.id))
  assert.equal(plan.output,'按项目执行')
  assert.deepEqual(plan.assignments?.map(row=>row.project),[projects[1].project,projects[0].project])
  assert.equal(new Set(plan.assignments?.map(row=>row.id)).size,2)
  for(const tasks of [[first,first],[first,{...second,project:3}],[{...first,permission:'edit'}],[]])
    assert.deepEqual(managerPlan(reply(tasks),projects),{output:reply(tasks)})
})

test('OnCue 绑定视图隔离项目，客户端缺失保留草稿，移除解除定时执行，重连撤销旧审批',async t=>{
  const root=fresh(),records=new Records(root),channel=new Channel(records)
  t.after(async()=>{
    await records.agents?.close()
    channel.close()
    records.db.close()
    fs.rmSync(root,{recursive:true,force:true})
  })
  records.personalDefault='Codex'
  const {scopeId,botId}=records.identity()
  const projects=records.projects=new LocalProjects(records.db,root)
  records.agents=new AgentManager(records,()=>undefined)
  const ids=['first','second'].map(name=>{
    const path=join(root,name)
    fs.mkdirSync(path)
    fs.writeFileSync(join(path,'README.md'),name)
    return projects.add(scopeId,botId,path)
  })
  const [project,other]=ids
  const view={scopeId,chatId:project,revision:0,viewId:randomUUID()}
  const send=(command:AgentCommand)=>channel.handle({...view,op:'agent',command,requestId:randomUUID()})
  assert.equal(send({kind:'list'}).error,'SCOPE_DENIED')
  channel.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  assert.equal(send({kind:'file',project,path:'README.md'}).agent?.file,'first')
  assert.ok(send({kind:'file',project,path:'../second/README.md'}).agent?.error)
  assert.ok(send({kind:'file',project,tree:randomUUID(),path:'README.md'}).agent?.error)
  assert.ok(send({kind:'file',project:other,path:'README.md'}).agent?.error)
  assert.equal(send({kind:'save',project,policy:{...defaultPolicy,interval:'daily',schedule:'检查',memory:'记忆'}}).agent?.accepted,true)
  assert.ok(send({kind:'list'}).agent?.view?.next)
  records.db.prepare('UPDATE chats SET body=? WHERE id=?').run('保留草稿',project)
  const command={kind:'start',project,role:'auto',permission:'ask',fresh:false,worktree:false,engine:'Codex',review:false,test:false} as const
  assert.equal(channel.handle({...view,op:'agent',requestId:randomUUID(),command:{...command,cwd:root}}).error,'INVALID_REQUEST')
  assert.ok(send(command).agent?.error)
  assert.equal(records.locate(view).draft.body,'保留草稿')
  assert.equal(send({kind:'list'}).agent?.view?.total,0)
  projects.remove(view)
  assert.equal(projects.add(scopeId,botId,join(root,'first')),project)
  const restored=send({kind:'list'}).agent?.view
  assert.equal(restored?.policy?.interval,'off')
  assert.equal(restored?.policy?.memory,'记忆')
  await records.agents.close()
  const id=randomUUID(),approval=randomUUID()
  records.db.prepare('INSERT INTO local_projects.jobs(id,scope,project,body,running) VALUES(?,?,?,?,1)')
    .run(id,scopeId,project,JSON.stringify({id,project,state:'running',approvals:[{id:approval}]}))
  records.agents=new AgentManager(records,()=>undefined)
  const job=send({kind:'list'}).agent?.view?.jobs[0]
  assert.equal(job?.state,'interrupted')
  assert.deepEqual(job?.approvals,[])
  assert.ok(send({kind:'answer',job:id,approval,value:'允许一次'}).agent?.error)
  assert.ok(send({...command,project:'manager'}).agent?.error)
  const main={...view,chatId:records.locate().chatId,viewId:randomUUID()}
  channel.handle({...main,op:'view.subscribe',requestId:randomUUID()})
  records.db.prepare("UPDATE chats SET engine='review' WHERE id=?").run(main.chatId)
  assert.equal(records.locate(main).target.engine,'Codex')
  const seq=records.db.prepare('SELECT seq FROM local_projects.jobs WHERE id=?').get(id)!.seq
  records.db.prepare('INSERT INTO local_projects.agent_tasks(id,scope,project,tree,title,latest,state) VALUES(?,?,?,?,?,?,?)')
    .run(id,scopeId,project,'','登录功能',seq,'ended')
  const finish={kind:'finish',project,taskId:id,latest:id,closed:true} as const
  const manage=(command:AgentCommand)=>channel.handle({...main,op:'agent',requestId:randomUUID(),command}).agent!
  assert.ok(manage({...finish,project:other}).error)
  assert.ok(manage({...finish,latest:randomUUID()}).error)
  assert.equal(manage({kind:'list'}).view?.tasks?.[0].status,'待验收')
  assert.equal(manage(finish).accepted,true)
  assert.equal(manage({kind:'list'}).view?.tasks?.[0].status,'已完成')
  assert.equal(manage({...finish,closed:false}).accepted,true)
  const path=join(root,'new-project')
  fs.mkdirSync(path)
  const body=path+' 看一下这个项目'
  records.db.prepare('UPDATE chats SET body=? WHERE id=?').run(body,main.chatId)
  const dispatch={...main,op:'agent',requestId:randomUUID(),command:{...command,project:'draft'}}
  assert.ok(channel.handle(dispatch).agent?.error)
  assert.equal(records.locate(main).draft.body,body)
  assert.equal(projects.list(scopeId,botId).length,2)
  assert.equal(channel.handle({...dispatch,command:{...dispatch.command,path}}).error,'INVALID_REQUEST')
})

test('BASE-01 两次打开只产生一份身份，未知尝试不重发，外部历史零枚举',t=>{
  const root=fresh()
  const history=join(root,'虚构外部历史')
  fs.mkdirSync(history)
  fs.writeFileSync(join(history,'样本'),'外部记录')
  // 先用阳性样本验证枚举与打开的观测点，随后不计入被测两次启动。
  const probes=[t.mock.method(fs,'readdirSync'),t.mock.method(fs,'openSync'),t.mock.method(fs,'opendirSync')]
  syncBuiltinESMExports()
  fs.readdirSync(history)
  fs.closeSync(fs.openSync(join(history,'样本'),'r'))
  fs.opendirSync(history).closeSync()
  // 观测限于应用层同步文件入口，SQLite 原生文件句柄由独立库路径限定。
  for(const probe of probes) {
    assert.equal(probe.mock.callCount(),1)
    probe.mock.resetCalls()
  }
  const first=new Records(root)
  const start=first.snapshot()
  // 不合法的归属不能产生记录，合法未知样本保留原调用次数。
  const insert=first.db.prepare("INSERT INTO attempts VALUES('test',?,?,'unknown',1)")
  assert.throws(()=>insert.run('乙',start.chatId),/FOREIGN KEY/)
  insert.run(start.scopeId,start.chatId)
  first.db.close()
  const second=new Records(root)
  assert.deepEqual({...second.snapshot(),tools:start.tools},{...start,pending:1})
  // 重启不重新播种个人空间、身份、能力或任职，也不能将未知尝试写为失败。
  for(const table of ['scopes','bots','posts','skills','attempts'])
    assert.equal(second.db.prepare('SELECT count(*) n FROM '+table).get()?.n,1)
  assert.deepEqual({...second.db.prepare('SELECT state,calls FROM attempts').get()},{state:'unknown',calls:1})
  assert.equal(second.snapshot({...start,chatId:start.chats[1].chatId}).pending,0)
  // 空范围、伪造聊天与撤职后重开均拒绝，不复制或泄露原聊天。
  for(const address of [{...start,scopeId:''},{...start,scopeId:'乙'},{...start,chatId:'乙'}])
    assert.throws(()=>second.snapshot(address),/SCOPE_DENIED/)
  second.db.exec('UPDATE posts SET active=0')
  second.db.close()
  const revoked=new Records(root)
  assert.throws(()=>revoked.snapshot(),/SCOPE_DENIED/)
  revoked.db.close()
  for(const probe of probes) assert.equal(probe.mock.callCount(),0)
})

for (const version of [1,2,3,4,5,6]) test('BASE-01 拒绝 P1 版本 '+version+'，原文件字节不变',()=>{
  const root=fresh(), path=join(root,'bandi-p1.sqlite')
  const sample=new DatabaseSync(path)
  // 只在独立临时目录模拟已带个人草稿的旧版标记，禁止对真实文件执行升级或重建。
  sample.exec(`PRAGMA application_id=0x42445031; PRAGMA user_version=${version};
    CREATE TABLE chats(body TEXT); INSERT INTO chats VALUES('虚构旧草稿')`)
  sample.close()
  const original=fs.readFileSync(path)
  assert.throws(()=>new Records(root),/DATABASE_CONFLICT/)
  assert.deepEqual(fs.readFileSync(path),original)
  assert.deepEqual(fs.readdirSync(root),['bandi-p1.sqlite'])
})

test('BASE-01 同名陌生文件拒绝初始化且原字节不变',()=>{
  const root=fresh(), path=join(root,'bandi-p1.sqlite')
  fs.writeFileSync(path,'虚构未知版本')
  assert.throws(()=>new Records(root))
  assert.equal(fs.readFileSync(path,'utf8'),'虚构未知版本')
})


test('BASE-02 窗口、主框架、页面与白名单必须全部匹配',()=>{
  const owner={},url='file:///test/index.html',frame={url}
  const event={sender:owner,senderFrame:frame}
  assert.ok(trusted(owner,event,frame,url))
  // 同源其他窗口、子框架、导航和销毁分别拒绝。
  assert.ok(!trusted({},event,frame,url))
  assert.ok(!trusted(owner,event,{url},url))
  assert.ok(!trusted(owner,event,frame,url+'?extra'))
  assert.ok(!trusted(owner,{...event,senderFrame:null},null,url))
  const store=new Records(fresh()), service=new Channel(store)
  for(const cmd of [{op:'read'},{op:'terminal'},{op:'shutdown'},{op:'workspace.open',requestId:randomUUID(),path:'test'}])
    assert.equal(service.handle(cmd).error,'INVALID_REQUEST')
  store.db.close()
})

test('BASE-02 重连补齐，重复订阅和过时解绑不改变尝试，迟到响应丢弃',()=>{
  const store=new Records(fresh()), service=new Channel(store)
  const state=service.handle({op:'workspace.open',requestId:randomUUID()}).snapshot!
  const first={op:'view.subscribe',requestId:randomUUID(),viewId:randomUUID(),scopeId:state.scopeId,chatId:state.chatId,revision:0}
  const old=service.handle(first)
  assert.equal(service.handle(first).snapshot?.chatId,old.snapshot?.chatId)
  // 非所属范围或将来的修订号不能获得快照。
  assert.equal(service.handle({...first,scopeId:randomUUID()}).error,'SCOPE_DENIED')
  assert.equal(service.handle({...first,revision:1}).error,'REVISION_CONFLICT')
  const next={...first,requestId:randomUUID(),viewId:randomUUID(),chatId:state.chats[1].chatId}
  assert.ok(matches(next,service.handle(next)))
  assert.ok(!matches(next,old))
  // 断线期间仅模拟本地修订与未知尝试。旧视图解绑不删除记录。
  store.db.prepare("INSERT INTO attempts VALUES('test',?,?,'unknown',1)").run(first.scopeId,first.chatId)
  store.db.exec('UPDATE chats SET revision=1')
  service.handle({...first,op:'view.detach'})
  const reconnect=new Channel(store)
  const back={...first,viewId:randomUUID()}
  assert.ok(!matches(back,old))
  assert.equal(reconnect.handle(back).snapshot?.revision,1)
  assert.equal(reconnect.handle(back).snapshot?.pending,1)
  assert.equal(store.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,1)
  store.db.close()
})


/** 构造主窗口订阅，所有下游意图必须匹配该范围、聊天和视图。 */
function context(root=fresh()) {
  const store=new Records(root), service=new Channel(store)
  const state=store.snapshot()
  const view={scopeId:state.scopeId,chatId:state.chatId,viewId:randomUUID(),revision:state.revision}
  service.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  return {root,store,service,view,state}
}

test('SRC-01 取消、同名替换、跨聊天、重复提交及失效移除',()=>{
  const {root,store,service,view,state}=context()
  const file=join(root,'同名.md')
  fs.writeFileSync(file,'首段\n\n核对段')
  const pick={...view,op:'source.pick',requestId:randomUUID()}
  assert.deepEqual(service.handle(pick,[]).previews,[])
  const [item]=service.handle({...pick,requestId:randomUUID()},[file]).previews!
  // 不接受来自页面的绝对路径和伪造位置。
  assert.equal(service.handle({...pick,paths:[file]}).error,'INVALID_REQUEST')
  const cmd={...view,op:'source.replace',items:[{id:item.id,location:'第 2 段'}],requestId:randomUUID()}
  assert.equal(service.handle({...cmd,items:[{id:item.id,location:'第 8 段'}]}).error,'SOURCE_CHANGED')
  assert.equal(service.handle(cmd).accepted,1)
  assert.equal(service.handle(cmd).accepted,1)
  assert.equal(service.handle({...cmd,items:[]}).error,'REQUEST_CONFLICT')
  // 替换后正文不可见，拒绝越权回查，只有移除可提交。
  fs.writeFileSync(file,'新内容')
  const check={...view,op:'source.preview',revision:1,id:item.id,requestId:randomUUID()}
  const result=service.handle(check)
  assert.match(result.previews![0].error!,/已变化/)
  assert.ok(!JSON.stringify(result).includes('新内容'))
  assert.equal(service.handle({...check,chatId:state.chats[1].chatId,revision:0}).error,'SCOPE_DENIED')
  assert.deepEqual(service.handle({...cmd,requestId:randomUUID(),revision:1,items:[]}).snapshot?.references,[])
  assert.equal(store.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  store.db.close()
})

test('CHAT-01 重启恢复、覆盖不改默认、空白与版本冲突均不产生尝试',()=>{
  const {root,store,view,service,state}=context()
  const check={...view,op:'chat.check',permission:1,skillRevision:1,requestId:randomUUID()}
  assert.equal(service.handle(check).reason,'请先输入问题')
  const save={...view,op:'draft.save',requestId:randomUUID(),body:'问题甲',engine:'Antigravity'}
  assert.equal(service.handle(save).accepted,1)
  // 旧请求返回原修订，改内容和抢占旧修订都失败。
  assert.equal(service.handle(save).accepted,1)
  assert.equal(service.handle({...save,body:'其他'}).error,'REQUEST_CONFLICT')
  assert.equal(service.handle({...save,requestId:randomUUID()}).error,'REVISION_CONFLICT')
  assert.equal(service.handle({...save,scopeId:randomUUID()}).error,'SCOPE_DENIED')
  store.db.close()
  const back=context(root)
  assert.deepEqual({...back.state.draft},{body:'问题甲',engine:'Antigravity'})
  assert.equal(back.state.defaultEngine,'Codex')
  // 权限与能力必须仍对应本次预览；不为未准入覆盖寻找可用替代。
  const lookup={...back.view,op:'view.subscribe',requestId:randomUUID(),lookup:save.requestId}
  assert.equal(back.service.handle(lookup).accepted,1)
  const foreign={...lookup,chatId:state.chats[1].chatId,revision:0,viewId:randomUUID()}
  assert.equal(back.service.handle(foreign).accepted,undefined)
  // 恢复原订阅不会重提交，也不会复用另一聊天的视图。
  back.service.handle(lookup)
  const again={...check,...back.view}
  assert.match(back.service.handle(again).reason!,/Antigravity 未通过/)
  assert.equal(back.service.handle({...again,permission:2}).error,'REVISION_CONFLICT')
  assert.equal(back.service.handle({...again,skillRevision:2}).error,'REVISION_CONFLICT')
  assert.equal(back.service.handle({...again,op:'chat.send'}).error,'INVALID_REQUEST')
  const other=back.store.snapshot({...view,chatId:state.chats[1].chatId})
  assert.equal(other.draft.body,'')
  assert.equal(other.draft.engine,'')
  assert.equal(back.store.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  back.store.db.close()
})

test('SRC-01 预览取消撤销临时标识，自动保存不再重读附件',t=>{
  const {store,service,view,root}=context()
  const path=join(root,'临时授权.txt')
  fs.writeFileSync(path,'指定内容')
  const pick={...view,op:'source.pick',requestId:randomUUID()}
  const [{id}]=service.handle(pick,[path]).previews!
  service.handle({...view,op:'source.cancel',requestId:randomUUID()})
  // 旧标识即使在相同视图内也不能继续读取或保存。
  assert.equal(service.handle({...view,op:'source.preview',id,requestId:randomUUID()}).error,'SCOPE_DENIED')
  const [fresh]=service.handle({...pick,requestId:randomUUID()},[path]).previews!
  const save={...view,op:'source.replace',requestId:randomUUID(),items:[{id:fresh.id,location:'整个文件'}]}
  assert.equal(service.handle(save).accepted,1)
  const read=t.mock.method(fs,'readSync')
  syncBuiltinESMExports()
  // 文字修改不触发磁盘读取；明确核对会检查所选文件。
  const change={...view,op:'draft.save',requestId:randomUUID(),revision:1,body:'仅修改文字',engine:''}
  assert.equal(service.handle(change).accepted,2)
  assert.equal(read.mock.callCount(),0)
  const verify={...view,op:'chat.check',requestId:randomUUID(),revision:2,permission:1,skillRevision:1}
  assert.match(service.handle(verify).reason!,/未通过/)
  assert.equal(read.mock.callCount(),1)
  store.db.close()
})

test('CHAT-02 核对不能夹带授权，重复与跨视图请求均不受理执行',()=>{
  const {store,service,view,state}=context()
  const body='两份记录对上线日期的说法一致吗？'
  const saved=service.handle({...view,op:'draft.save',body,engine:'',requestId:randomUUID()})
  const check={...view,op:'chat.check',requestId:randomUUID(),revision:saved.accepted,permission:1,skillRevision:1}
  // 只有服务可以选择目标和引用。伪造通过结果、路径、身份、正文均应在读取前拒绝。
  for(const extra of [{allowed:true},{evidence:{}},{paths:[]},{accountRef:'私人'},{body:'额外记忆'}])
    assert.equal(service.handle({...check,...extra}).error,'INVALID_REQUEST')
  const first=service.handle(check)
  assert.equal(first.review?.engine,'Codex')
  assert.equal(first.review?.checks.filter(c=>!c.passed).length,4)
  // 同号核对和切换视图都不留下尝试，也没有新的业务受理记录。
  assert.deepEqual(service.handle(check).review,first.review)
  service.handle({...view,op:'view.subscribe',requestId:randomUUID(),chatId:state.chats[1].chatId,viewId:randomUUID()})
  assert.equal(service.handle(check).error,'SCOPE_DENIED')
  assert.equal(store.locate(view).draft.body,body)
  assert.equal(store.db.prepare('SELECT count(*) n FROM receipts').get()?.n,1)
  assert.equal(store.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  store.db.close()
})
