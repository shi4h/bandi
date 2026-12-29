import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {projectBrief} from '../desktop/briefProjection'
import {recordMark} from '../desktop/briefRecords'
import {projectArea} from '../desktop/inboxPlan'
import {projectSources} from '../desktop/inboxProjects'
import {queueOutcome,queueSources} from '../desktop/inboxQueue'
import {initializeNativeDelivery,saveDelivery,type Edition} from '../desktop/nativeDeliveryRecords'
import {enableNativeQueue,initializeNativeQueue,nativeQueueChanges,NativeQueueIssue,
  type NativeQueueResult,type NativeQueueRun} from '../desktop/nativeQueue'
import {nativeChangeVerified} from '../desktop/nativeQueueChanges'
import {prepareWork} from '../desktop/nativeRunInput'
import {sealNativeLog} from '../desktop/nativeQueueRecovery'
import {initializeNativeRuns,RunLog} from '../desktop/nativeRunLog'
import {saveBindings} from '../desktop/orgFolders'
import {appoint,grantResources,initializeOrg,scopeOf} from '../desktop/orgRecords'
import {OrganizationService} from '../desktop/organization'
import {planContext} from '../desktop/planDesk'
import {withProgress} from '../desktop/planProgress'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan,recordChange} from '../desktop/planWork'
import {directory,scanDirectory} from '../desktop/projectIndex'
import {meterBlock,meterView,reserveCall,settleCall} from '../desktop/queueMeter'
import {atomic,enqueue,itemOf,items} from '../desktop/queueRecords'
import {taskCards} from '../desktop/leadTasks'
import {queueView} from '../desktop/queueView'
import {recoverQueue,schedule} from '../desktop/queueSchedule'
import {projectStepRules,selectedStepRules} from '../desktop/queueSource'
import {Records} from '../desktop/records'
import type {PlanCommand,PlanModel,PlanEdit} from '../shared/plan'
import type {PlanStep} from '../shared/planRules'
import {queueCommand,type NativeQueuePreview,type QueueCommand,type QueueRow} from '../shared/queue'

type Options={keys?:string[],child?:boolean,root?:string,rules?:string[]}
type Call={ctx:NativeQueueRun,finish:(result:NativeQueueResult)=>void}

/** 每个用例独立创建正式结构的空库。重开只针对本例临时目录，不读写个人库或既有组织库。 */
function open(root:string){
  return new Records(root,{nativeWork:true,chatIsolation:true,initialize(db,personal){
    initializeOrg(db,personal)
    initializeNativeDelivery(db)
    initializeNativeQueue(db)
    initializeNativeRuns(db)
  }})
}

/** 自虚构项目建立确认版及其工作号。资源只来自本例创建的目录，计划与入队沿用产品入口。 */
function publish(db:DatabaseSync,options:Options={}){
  const scope=randomUUID(),taskId=randomUUID(),resource=randomUUID()
  const index=options.root?scanDirectory(directory(options.root)):undefined
  const steps=atomic(db,()=>{
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(scope,'虚构项目'+scope.slice(0,5))
    const project=scopeOf(db,scope)
    if(index)saveBindings(db,scope,[{id:resource,alias:'虚构资料',index}])
    return (options.keys??['A']).map((key,i):PlanStep=>{
      const postId=appoint(db,project,{botName:'成员'+key,skills:['项目跟进'],engine:'Codex'},i===0)
      if(index)grantResources(db,scope,postId,[resource])
      // 使用同一组织规则表，第一条选用，后续选为忽略。原始确认时间和正文不得从测试执行器反填。
      const rules=(options.rules??[]).map((body,j)=>{
        const id=randomUUID()
        db.prepare('INSERT INTO org_rules(id,scope,postId,body) VALUES(?,?,?,?)').run(id,scope,postId,body)
        return {id,choice:j?'skip' as const:'apply' as const}
      })
      return {key,title:'步骤'+key,input:'整理虚构材料'+key,postId,skill:'项目跟进',override:'',
        resourceIds:index?[resource]:[],dependsOn:options.child&&i===1?['A']:[],requiresDelivery:false,independent:false,
        ...(rules.length?{rules}:{})}
    })
  })
  // 预览与提交不共用磁盘写锁；任职和工作映射均由服务按版本重新核对。
  const form={goal:'清点虚构材料',acceptance:'逐条说明',basis:'',feedback:'',proposer:{role:'user' as const,postId:'',leadRevision:0},
    deliveryId:steps[0].postId,deliverySkill:'项目跟进' as const,steps}
  const review=reviewPlan(planContext(db,scope),form)
  atomic(db,()=>publishPlan(db,scope,{taskId,draftId:randomUUID(),baseVersion:0,requestId:randomUUID(),review}))
  return {scope,taskId,form,review}
}

/** 离线运行器只暴露本次已领取的生命周期回调，由测试逐步控制次序。没有真实客户端、网络、账户和费用。 */
function fixture(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'craft-native-queue-'))
  const {db}=open(root),calls:Call[]=[],notifications:string[]=[]
  const settings={identity:'初选',suffix:'',write:false,fail:false}
  const queue=enableNativeQueue(db,{
    bind:()=>settings.identity,
    preview(item):NativeQueuePreview{
      if(settings.fail)throw new NativeQueueIssue('本例未选择客户端。')
      // 只读取受理后的当前计划，不将目录、签收、启动或投递资格伪造进用户请求。
      const body=[item.body,...nativeQueueChanges(db,item)].join('\n')
      return {recipient:'离线收件人',model:'离线模型',permission:settings.write?'ask':'read',input:body+settings.suffix}
    },
    notify:scope=>notifications.push(scope),
    run:ctx=>new Promise(resolve=>{calls.push({ctx,finish:resolve})})
  })
  // 失败路径也只清理本例临时数据。未回报项按失联退出，不能误留下运行管道影响下一例。
  t.after(async()=>{
    for(const call of calls)call.finish('unknown')
    await queue.close()
    db.close()
    rmSync(root,{recursive:true,force:true})
  })
  const service=new OrganizationService(db,false,true)
  /** 只走主会话现有队列协议。错误由服务决定，测试不得把任意异常当成预期拒绝。 */
  function send(command:QueueCommand,requestId:string=randomUUID()){
    const answer=service.handle({op:'queue',requestId,command})
    assert.equal(answer.requestId,requestId)
    assert.equal(answer.error,undefined,command.kind+' · '+answer.error)
    assert.ok(answer.queue)
    return answer.queue
  }
  /** 按任务和条目确定核对对象。重读面板不发起执行，便于比较启动前与回执后的计量。 */
  function group(taskId:string){
    const result=send({kind:'list'}).view.groups.find(row=>row.taskId===taskId)
    assert.ok(result)
    return result
  }
  /** 预览和确认分开返回，用于在两次请求间改配置、撤权或让核对过期。 */
  function prepare(row:QueueRow,capacity=1,allowance=2){
    const target=ref(row)
    const {execution}=send({kind:'nativePreview',...target})
    assert.ok(execution)
    return {kind:'nativeConfirm' as const,...target,ticket:execution.ticket,
      ...(execution.initialCapacity?{capacity}:{}),...(execution.initialBudget?{allowance}:{})}
  }
  return {root,db,calls,settings,notifications,queue,service,send,group,prepare}
}

/** 窗口只能交回当前条目和核对印记，不能指定尝试、线程、发送正文或执行者。 */
function ref({itemId,token}:QueueRow){return {itemId,token}}

test('首次总管问答只占一个无目录名额，不创建任务或设置上限，重开仍按原记录占用',async t=>{
  const {db,send,root,queue}=fixture(t)
  const scope=String(db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()?.id)
  const target={scope,taskId:null,sessionId:'manager:'+randomUUID(),paths:[]}
  const second={...target,sessionId:'manager:'+randomUUID()},attempt=randomUUID()
  const view=()=>send({kind:'list'}).view
  assert.equal(view().managerOccupied,0)
  // 普通项目、旧会话和带目录的调用不能借用首次免设置的专席，也不能靠换尝试号挤掉旧问答。
  assert.equal(meterBlock(db,{...target,sessionId:'普通问题'}),'capacity')
  assert.equal(meterBlock(db,{...target,paths:['C:\\虚构项目']}),'capacity')
  assert.equal(meterBlock(db,{...target,scope:randomUUID()}),'capacity')
  assert.equal(meterBlock(db,{...target,taskId:randomUUID()}),'capacity')
  atomic(db,()=>{
    assert.equal(reserveCall(db,target,attempt),true)
    assert.equal(reserveCall(db,target,attempt),false)
  })
  assert.equal(meterBlock(db,target),'session')
  assert.equal(meterBlock(db,second),'capacity')
  assert.throws(()=>atomic(db,()=>reserveCall(db,second,randomUUID())),/REVISION_CONFLICT/)
  assert.equal(view().managerOccupied,1)
  assert.equal(view().groups.length,0)
  assert.equal(JSON.stringify(view()).includes(target.sessionId),false)
  // 启动、重开和失联都不等同于释放。普通问题不建立队列尝试，不会在任务账单中留下“已用一次”。
  atomic(db,()=>settleCall(db,attempt,'started'))
  assert.deepEqual(meterView(db,scope,null),{capacity:0,occupied:1,used:0,held:0,revision:0,limit:0})
  assert.equal(db.prepare('SELECT 1 FROM queue_attempts').get(),undefined)
  assert.equal(db.prepare('SELECT 1 FROM queue_budgets').get(),undefined)
  await queue.close()
  await reopen(root,next=>{
    assert.equal(queueView(next).managerOccupied,1)
    assert.equal(meterBlock(next,second),'capacity')
    atomic(next,()=>settleCall(next,attempt,'ended'))
    assert.equal(queueView(next).managerOccupied,0)
    assert.equal(meterBlock(next,second),'')
    assert.equal(queueView(next).capacity,0)
  })
})

test('总管与项目共用显式名额，任务等待和缩限不抢占，项目不读私人问答去向',async t=>{
  const {db,send,queue,group,prepare,calls}=fixture(t)
  const job=publish(db),id=randomUUID()
  const scope=String(db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()?.id)
  const target={scope,taskId:null,sessionId:'manager:'+randomUUID(),paths:[]}
  atomic(db,()=>reserveCall(db,target,id))
  const entry=()=>group(job.taskId).rows[0]
  send(prepare(entry(),1,1))
  await tick()
  assert.equal(entry().status,'等待名额')
  assert.equal(group(job.taskId).budget.held,0)
  assert.equal(calls.length,0)
  assert.equal('managerOccupied' in queueView(db,job.scope),false)
  // 显式扩容后项目才可领取，缩容保留现有两项。新的无目录问答也须等待这两项真正交还名额。
  send({kind:'capacity',capacity:2,expected:1})
  await tick()
  assert.equal(calls.length,1)
  calls[0].ctx.started()
  const view=send({kind:'capacity',capacity:1,expected:2}).view
  assert.deepEqual([view.occupied,view.capacity,view.managerOccupied],[2,1,1])
  atomic(db,()=>settleCall(db,id,'notStarted'))
  queue.capacityChanged()
  assert.equal(queueView(db).managerOccupied,0)
  assert.equal(meterBlock(db,target),'capacity')
  assert.equal(calls.length,1)
  calls[0].finish('done')
  await tick()
  assert.equal(group(job.taskId).budget.used,1)
  assert.equal(meterBlock(db,target),'')
  assert.equal(queueView(db).occupied,0)
})

/** 简报仅选择等待方、原因、时长与公开期限，断言来自同一事项，不能由任务标题或普通文字推断。 */
function brief(db:DatabaseSync,scopeId:string){
  return projectBrief(db,{scopeId,viewId:randomUUID(),fields:['todo','risk','wait','duration','due'],at:new Date().toISOString()}).card
}

test('正式库拒绝演练与越权投递，预览不启动，核对失效和窗口分离均不留执行意图',async t=>{
  const {db,send,service,group,prepare,queue,calls,settings}=fixture(t)
  const {scope,taskId}=publish(db),first=group(taskId).rows[0]
  assert.equal(first.status,'待派发')
  assert.equal(group(taskId).status,'待派发')
  assert.equal(taskCards(db,scope)[0].queueStatus,'待派发')
  assert.equal(first.native,'preview')
  assert.deepEqual(first.signals,[])
  assert.equal(send({kind:'list'}).view.simulated,false)
  // 模拟信号、整批调度与伪造规则之外的输入均不能授予本库能力。
  for(const command of [{kind:'dispatch'},{kind:'question',body:'虚构问题'},
    {kind:'sample',signal:'done',...ref(first)},{kind:'nativePreview',...ref(first),scopeId:randomUUID()}]){
    assert.equal(service.handle({op:'queue',requestId:randomUUID(),command}).error,'SCOPE_DENIED')
  }
  settings.fail=true
  assert.equal(send({kind:'nativePreview',...ref(first)}).executionIssue,'本例未选择客户端。')
  settings.fail=false
  // 校验输入、客户端、核对票生命周期和服务端范围，一个变化都必须完整拒绝。
  const changed=prepare(first)
  settings.identity='另一个客户端'
  assert.equal(service.handle({op:'queue',requestId:randomUUID(),command:changed}).error,'SOURCE_CHANGED')
  const another=prepare(first)
  settings.suffix='另一份正文'
  assert.equal(service.handle({op:'queue',requestId:randomUUID(),command:another}).error,'SOURCE_CHANGED')
  const expired=prepare(first)
  queue.detach()
  assert.equal(service.handle({op:'queue',requestId:randomUUID(),command:expired}).error,'REVISION_CONFLICT')
  assert.equal(schedule(db,scope).size,0)
  await tick()
  assert.equal(calls.length,0)
  assert.equal(group(taskId).budget.limit,0)
  assert.equal(send({kind:'list'}).view.capacity,0)
})

test('同号确认不重复投递，启动前可待批，真实回合独立显示问答、审批及终态',async t=>{
  const {db,send,group,prepare,calls}=fixture(t)
  const {scope,taskId}=publish(db)
  const inbox=()=>queueSources(db,projectArea(db,scope))
  const [pending]=inbox()
  assert.equal(pending.kind,'dispatch')
  assert.equal(brief(db,scope).item?.duration?.state,'waiting')
  assert.equal(pending.at,items(db,scope)[0].at)
  const command=prepare(group(taskId).rows[0]),request=randomUUID()
  send(command,request)
  send(command,request)
  await tick()
  assert.equal(calls.length,1)
  const {ctx,finish}=calls[0]
  assert.ok(ctx.valid())
  // 复核者先核对材料再启动，尚未收到启动回执时只预留一次，不能把预留当成已用。
  ctx.progress('approval')
  assert.equal(inbox()[0].kind,'approval')
  assert.equal(brief(db,scope).item?.risk,'approval')
  assert.equal(brief(db,scope).item?.wait,'user')
  assert.equal(group(taskId).rows[0].status,'等待授权')
  assert.equal(group(taskId).budget.held,1)
  assert.equal(group(taskId).budget.used,0)
  ctx.progress('running')
  assert.equal(inbox()[0].kind,'running')
  assert.equal(group(taskId).rows[0].status,'正在启动')
  // 只有预留没有启动回执时，任务标题和主会话不得先报执行中。
  assert.equal(group(taskId).status,'正在启动')
  assert.equal(taskCards(db,scope)[0].queueStatus,'正在启动')
  ctx.started()
  ctx.started()
  assert.equal(group(taskId).budget.used,1)
  assert.equal(group(taskId).budget.held,0)
  assert.match(queueOutcome(db,projectArea(db,scope),pending)??'',/本机回合已启动/)
  ctx.progress('question')
  assert.equal(inbox()[0].kind,'answer')
  assert.equal(brief(db,scope).item?.risk,'answer')
  assert.equal(brief(db,scope).item?.duration?.state,'waiting')
  assert.equal(group(taskId).rows[0].status,'等待用户')
  ctx.progress('approval')
  assert.equal(inbox()[0].kind,'approval')
  ctx.progress('running')
  assert.equal(brief(db,scope).item?.wait,'ai')
  assert.equal(group(taskId).rows[0].status,'执行中')
  finish('done')
  await tick()
  assert.equal(group(taskId).status,'待核对回报')
  // 未经本人整理、提交和验收的执行结果只提示核对回报，不列为近期交付。
  assert.equal(inbox()[0].kind,'collect')
  assert.equal(brief(db,scope).counts?.collect,1)
  assert.equal(send(command,request).view.occupied,0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM plan_sample_attempts').get()?.n,0)
  assert.doesNotMatch(JSON.stringify(send({kind:'list'})),/模拟|演练/)
  assert.equal(calls.length,1)
})

test('项目并行独占名额，单项停止未结算前不放行，其他任务不受干扰，撤回不投递',async t=>{
  const {db,send,group,prepare,calls}=fixture(t)
  const [a,b,c,d]=Array.from({length:4},()=>publish(db))
  for(const task of [a,b,c,d])send(prepare(group(task.taskId).rows[0],2))
  await tick()
  assert.equal(calls.length,2)
  const [first,other]=calls
  first.ctx.started()
  other.ctx.started()
  assert.equal(group(c.taskId).rows[0].status,'等待名额')
  assert.equal(group(c.taskId).status,'等待名额')
  assert.equal(taskCards(db,c.scope)[0].queueStatus,'等待名额')
  send({kind:'act',action:'withdraw',...ref(group(d.taskId).rows[0])})
  send({kind:'act',action:'stop',...ref(group(a.taskId).rows[0])})
  assert.ok(first.ctx.signal.aborted)
  assert.ok(other.ctx.valid())
  assert.equal(group(a.taskId).status,'停止中')
  assert.equal(taskCards(db,a.scope)[0].queueStatus,'停止中')
  assert.equal(send({kind:'list'}).view.occupied,2)
  assert.equal(calls.length,2)
  // 明确停止才释放占用。取回后的第四条不因名额恢复或其他项目完成而再次出现调用。
  first.finish('stopped')
  await tick()
  assert.equal(group(a.taskId).rows[0].status,'已停止')
  assert.equal(group(a.taskId).status,'已停止')
  assert.equal(calls.length,3)
  assert.equal(calls[2].ctx.item.taskId,c.taskId)
  other.finish('done')
  calls[2].finish('notStarted')
  await tick()
  assert.equal(send({kind:'list'}).view.occupied,0)
  assert.equal(group(c.taskId).budget.used,0)
  assert.equal(group(d.taskId).rows[0].status,'已撤回')
  assert.equal(calls.length,3)
})

test('失联保留占用和次数，重开撤销未领取资格，同号重查不自动补发',async t=>{
  const {root,db,calls,group,prepare,send,queue}=fixture(t)
  const a=publish(db),b=publish(db)
  send(prepare(group(a.taskId).rows[0]))
  const waiting=prepare(group(b.taskId).rows[0]),requestId=randomUUID()
  send(waiting,requestId)
  await tick()
  calls[0].ctx.started()
  calls[0].finish('unknown')
  await tick()
  assert.equal(group(a.taskId).rows[0].status,'待核实')
  assert.deepEqual(group(a.taskId).rows[0].actions,['reconcile'])
  // 即使本人主动查询也不能重发、退款或替其他项目释放名额。
  const missing=send({kind:'act',action:'reconcile',...ref(group(a.taskId).rows[0])})
  assert.match(missing.notice??'',/仍保留占用，未重发/)
  assert.equal(missing.view.occupied,1)
  assert.equal(calls.length,1)
  assert.equal(group(b.taskId).rows[0].native,'armed')
  await queue.close()
  // 重开服务仍使用本测试生成的新库，禁止从旧排队标志、查询事件或同号确认恢复调用。
  const next=open(root).db
  recoverQueue(next)
  let repeat=0
  const reopened=enableNativeQueue(next,{bind:()=>'独立进程',notify:()=>{},preview:()=>{throw Error('INVALID_REQUEST')},
    run:async()=>{repeat++;return 'unknown'}})
  try{
    const reply=new OrganizationService(next,false,true).handle({op:'queue',requestId,command:waiting})
    assert.equal(reply.error,undefined)
    assert.equal(reply.queue?.view.occupied,1)
    const restored=reply.queue!.view.groups
    assert.equal(restored.find(row=>row.taskId===a.taskId)?.budget.used,1)
    assert.equal(restored.find(row=>row.taskId===b.taskId)?.rows[0].native,'preview')
    await tick()
    assert.equal(repeat,0)
  }finally{await reopened.close();next.close()}
})

test('同文追问仍需另核只读权限且不可借用开发资格，最后一次耗尽后追加额度不自动发送',async t=>{
  const {db,settings,calls,send,service,group,prepare}=fixture(t)
  const {taskId}=publish(db)
  settings.write=true
  send(prepare(group(taskId).rows[0],2,1))
  await tick()
  const [first]=calls
  first.ctx.started()
  const body=first.ctx.item.body
  send({kind:'follow',...ref(group(taskId).rows[0]),body})
  let second=group(taskId).rows[1]
  assert.equal(second.status,'等待前序')
  assert.equal(second.native,undefined)
  assert.equal(itemOf(db,second.itemId).source.follow,true)
  first.finish('done')
  await tick()
  // 仅剩的次数已由上一个回合消费。追加额度不复用第一次核对，也不改变收件会话。
  second=group(taskId).rows[1]
  assert.equal(second.status,'等待额度')
  assert.equal(group(taskId).status,'等待额度')
  send({kind:'budget',taskId,version:1,revision:1,amount:1})
  second=group(taskId).rows[1]
  assert.equal(second.native,'preview')
  assert.equal(calls.length,1)
  const blocked=service.handle({op:'queue',requestId:randomUUID(),command:{kind:'nativePreview',...ref(second)}})
  assert.equal(blocked.error,'SCOPE_DENIED')
  settings.write=false
  send(prepare(second))
  await tick()
  assert.equal(calls.length,2)
  assert.equal(calls[1].ctx.preview.permission,'read')
  assert.equal(calls[1].ctx.item.lane,first.ctx.item.lane)
  assert.notEqual(calls[1].ctx.ticket.id,first.ctx.ticket.id)
  calls[1].ctx.started()
  calls[1].finish('done')
  await tick()
  assert.equal(group(taskId).budget.used,2)
})

test('依赖只在原前序完成后可核对，手动重试必须另取票，旁支可独立结束',async t=>{
  const {db,send,calls,group,prepare}=fixture(t)
  const {taskId}=publish(db,{keys:['A','B','C'],child:true})
  const rows=()=>group(taskId).rows
  assert.equal(rows()[1].native,undefined)
  send(prepare(rows()[0],2,4))
  send(prepare(rows()[2]))
  await tick()
  const [a,c]=calls
  a.ctx.started()
  c.ctx.started()
  a.finish('failed')
  await tick()
  assert.equal(rows()[1].status,'已暂停')
  assert.ok(c.ctx.valid())
  c.finish('done')
  send({kind:'act',action:'retry',...ref(rows()[0])})
  await tick()
  assert.equal(calls.length,2)
  assert.equal(rows()[0].native,'preview')
  // 首次失败的旧凭据不能用在重试后，子项也不能只因父项成功就静默恢复。
  send(prepare(rows()[0]))
  await tick()
  const retry=calls[2]
  assert.notEqual(retry.ctx.ticket.id,a.ctx.ticket.id)
  retry.ctx.started()
  retry.finish('done')
  await tick()
  assert.equal(rows()[1].status,'已暂停')
  send({kind:'act',action:'resume',...ref(rows()[1])})
  assert.equal(rows()[1].native,'preview')
  assert.equal(calls.length,3)
  send(prepare(rows()[1]))
  await tick()
  calls[3].ctx.started()
  calls[3].finish('done')
  await tick()
  assert.equal(group(taskId).status,'待核对回报')
})

test('跨项目同目录互斥，新增名额只放行已核对的独立项，目录漂移后绝不沿用旧票',async t=>{
  const {root,db,send,calls,group,prepare}=fixture(t)
  const path=join(root,'虚构检出')
  mkdirSync(path)
  const input=join(path,'资料.ts')
  writeFileSync(input,'// 虚构材料第一版')
  const a=publish(db,{root:path}),b=publish(db,{root:path}),c=publish(db),d=publish(db)
  for(const task of [a,b,c])send(prepare(group(task.taskId).rows[0]))
  await tick()
  assert.equal(calls.length,1)
  calls[0].ctx.started()
  assert.equal(group(b.taskId).rows[0].status,'等待目录')
  assert.equal(group(b.taskId).status,'等待目录')
  send({kind:'capacity',capacity:3,expected:1})
  await tick()
  assert.equal(calls.length,2)
  assert.equal(calls[1].ctx.item.taskId,c.taskId)
  assert.equal(group(d.taskId).rows[0].native,'preview')
  // 在运行中只核对原始目录身份。下一个项目不能借用已经变化的目录来源。
  writeFileSync(input,'// 另一份材料，与原目录档案不同')
  assert.ok(calls[0].ctx.valid())
  calls[0].finish('done')
  calls[1].finish('notStarted')
  await tick()
  assert.equal(calls.length,2)
  assert.equal(group(b.taskId).rows[0].status,'已暂停')
  assert.equal(group(b.taskId).budget.used,0)
  assert.equal(send({kind:'list'}).view.occupied,0)
})

test('已核对的规则只属于原任职，正文或忽略规则变动时拒绝投递并定向停止',async t=>{
  const {db,send,service,calls,group,prepare,queue}=fixture(t)
  const a=publish(db,{rules:['本次采用','本人忽略']}),b=publish(db)
  const step=a.form.steps[0]
  const selected=selectedStepRules(db,a.scope,step)
  assert.deepEqual(selected.map(r=>[r.choice,r.body]),[['apply','本次采用'],['skip','本人忽略']])
  assert.deepEqual(projectStepRules(db,b.scope,step.postId),[])
  assert.throws(()=>selectedStepRules(db,b.scope,step),/SCOPE_DENIED/)
  const first=group(a.taskId).rows[0]
  const command=prepare(first,2)
  db.prepare('UPDATE org_rules SET body=? WHERE id=?').run('被替换的材料',selected[0].id)
  const blocked=service.handle({op:'queue',requestId:randomUUID(),command})
  assert.equal(blocked.error,'SOURCE_CHANGED')
  // 恢复原规则后必须再看一遍实际输入。运行中的另一个项目不因本次撤销被中断。
  db.prepare('UPDATE org_rules SET body=? WHERE id=?').run(selected[0].body,selected[0].id)
  send(prepare(group(a.taskId).rows[0],2))
  send(prepare(group(b.taskId).rows[0]))
  await tick()
  for(const call of calls)call.ctx.started()
  db.prepare('UPDATE org_rules SET revoked=CURRENT_TIMESTAMP WHERE id=?').run(selected[1].id)
  queue.check()
  assert.equal(calls[0].ctx.signal.aborted,true)
  // 已撤权的地址不能再打开旧回报。停止回执尚未出现时，仍须显示未决占用。
  assert.equal(group(a.taskId).status,'待核实')
  assert.equal(group(a.taskId).rows[0].native,undefined)
  assert.ok(calls[1].ctx.valid())
  assert.deepEqual(queueSources(db,projectArea(db,a.scope)),[])
  calls[0].finish('stopped')
  calls[1].finish('done')
  await tick()
  assert.equal(send({kind:'list'}).view.occupied,0)
})

/** 按同一草案登记原要求 body、计算实际差异并准备新版。记录、核实和用户最终确认始终是分开的操作。 */
function supplement(db:DatabaseSync,task:ReturnType<typeof publish>,affected:string[],body='补充要求仅交给选中的步骤'){
  const {scope,taskId,form,review:initial}=task
  const draftId=randomUUID()
  atomic(db,()=>recordChange(db,scope,{taskId,draftId,baseVersion:1,requestId:randomUUID(),body,affected,entry:'detail'}))
  // 新版调整第一步的输入，其他环节是否重建由受影响清单和依赖关系决定。
  const steps=form.steps.map(step=>step.key===affected[0]?{...step,input:'核对新版虚构材料'}:step)
  const review=reviewPlan(planContext(db,scope),{...form,steps},initial.snapshot)
  const confirm=()=>atomic(db,()=>publishPlan(db,scope,{taskId,draftId,baseVersion:1,requestId:randomUUID(),review}))
  const progress=()=>withProgress(db,[{scopeId:scope,taskId,goal:form.goal,version:2,delivery:'虚构交付人'}])[0].progress!
  return {confirm,progress,body}
}

test('多步追加须先全部核停再纳入，按本版选中项分别签收，启动不能代替接收或验证',async t=>{
  const {db,send,group,prepare,calls,queue}=fixture(t)
  const task=publish(db,{keys:['A','B','C']})
  const {scope,taskId}=task
  const row=(key:string)=>group(taskId).rows.find(row=>row.title==='步骤'+key)!
  send(prepare(row('A'),3,6))
  send(prepare(row('B')))
  await tick()
  for(const call of calls)call.ctx.started()
  const {confirm,progress,body}=supplement(db,task,['A','B'],'首行补充 "引号内保留原文"\n第二行仅交给选中的步骤')
  queue.check()
  assert.ok(calls.every(call=>call.ctx.signal.aborted))
  assert.equal(progress().started,true)
  assert.equal(progress().stopped,false)
  assert.throws(confirm,/OUTCOME_UNKNOWN/)
  calls[1].finish('stopped')
  await tick()
  assert.equal(progress().stopped,false)
  assert.throws(confirm,/OUTCOME_UNKNOWN/)
  calls[0].finish('stopped')
  await tick()
  assert.equal(progress().stopped,true)
  assert.equal(progress().received,undefined)
  assert.equal(progress().included,undefined)
  confirm()
  assert.equal(progress().included,2)
  // 只有本人明确选择的 A 和 B 才能读到补充，未受影响的 C 仍使用其原执行输入。
  for(const key of ['A','B','C'])send(prepare(row(key)))
  await tick()
  const [a,b,c]=calls.slice(2)
  for(const call of [a,b,c])call.ctx.started()
  assert.ok(a.ctx.preview.input.includes(body))
  assert.ok(b.ctx.preview.input.includes(body))
  assert.ok(!c.ctx.preview.input.includes(body))
  // 签收比较的是原预览而非复核客户端的 JSON 外壳。多行与引号必须逐字保留，不能把旁支同名资料当作签收。
  const tools={workspace:()=>({version:'虚构',roles:{},choice:'Codex'})} as unknown as Parameters<typeof prepareWork>[1]
  for(const call of [a,b,c]) {
    const work=prepareWork(db,tools,call.ctx.item,()=>{throw Error('本例不触发开发')})
    assert.equal(work.preview.input.includes(body),call!==c)
    assert.equal(!!work.receipt,call!==c)
  }
  assert.equal(progress().received,undefined)
  a.ctx.received('第一步独有签收')
  b.ctx.received('第一步独有签收')
  c.ctx.received('旁支签收')
  assert.equal(progress().received,undefined)
  b.ctx.received('第二步独有签收')
  assert.equal(progress().received,'native')
  for(const call of [a,b,c])call.finish('done')
  await tick()
  // 仅有文字完成与签收不构成成果验证，交付者须另查本版本人验收依据。
  assert.equal(progress().verified,undefined)
  assert.throws(()=>atomic(db,()=>nativeChangeVerified(db,{scopeId:scope,taskId,version:2,receipt:randomUUID()})),/REVISION_CONFLICT/)
  assert.equal(progress().verified,undefined)
})

test('预留期间追加、确证未启动可改版，整版核验只认同号已验收交付，已验收后禁止改派',async t=>{
  const {db,send,group,prepare,calls,queue}=fixture(t)
  const task=publish(db),{scope,taskId}=task
  send(prepare(group(taskId).rows[0]))
  await tick()
  calls[0].ctx.progress('approval')
  const {confirm,progress}=supplement(db,task,['A'])
  queue.check()
  assert.ok(calls[0].ctx.signal.aborted)
  calls[0].finish('notStarted')
  await tick()
  assert.equal(progress().started,false)
  assert.equal(progress().stopped,false)
  confirm()
  send(prepare(group(taskId).rows[0]))
  await tick()
  const {ctx,finish}=calls[1]
  ctx.started()
  ctx.received('明确接收本版补充')
  finish('done')
  await tick()
  // 本例只在隔离库内放入虚构的封存样例，以校验队列和工作卡取证范围，不代表执行过任何开发或真实验收。
  const receipt=randomUUID(),target={scopeId:scope,taskId,version:2}
  const edition:Edition={target,developer:'虚构执行者',rootId:'虚构根',path:'资料.ts',priorText:'甲',nextText:'乙',
    priorStamp:'初版',itemId:ctx.item.id,inventory:'虚构目录',git:'虚构提交',reviewRequired:false,
    view:{id:receipt,version:2,number:1,stage:'ready',owner:'虚构交付人',writer:'虚构执行者',createdAt:new Date().toISOString(),
      patch:'虚构差异',rootName:'虚构目录',head:'初版',before:'甲',after:'乙',attemptId:ctx.ticket.id,issues:[]}}
  let seal=atomic(db,()=>saveDelivery(db,edition))
  const deadline='2031-06-03T12:00:00.000Z'
  atomic(db,()=>recordMark(db,target,{field:'due',source:'user',value:deadline}))
  assert.equal(brief(db,scope).item?.risk,'submit')
  assert.deepEqual(brief(db,scope).nearest,{state:'known',at:deadline})
  assert.equal(group(taskId).status,'待提交')
  edition.view.stage='pending'
  edition.view.submittedAt=new Date().toISOString()
  seal=atomic(db,()=>saveDelivery(db,edition,seal))
  const [prior]=projectSources(db,scope)
  assert.equal(prior.kind,'accept')
  assert.equal(prior.at,edition.view.submittedAt)
  assert.equal(brief(db,scope).item?.risk,'accept')
  assert.equal(brief(db,scope).item?.wait,'user')
  assert.equal(group(taskId).status,'待验收')
  assert.throws(()=>atomic(db,()=>nativeChangeVerified(db,{...target,receipt})),/REVISION_CONFLICT/)
  assert.equal(progress().verified,undefined)
  edition.view.stage='accepted'
  atomic(db,()=>{
    saveDelivery(db,edition,seal)
    nativeChangeVerified(db,{...target,receipt})
  })
  assert.equal(progress().verified,'native')
  assert.equal(group(taskId).status,'已验收')
  assert.equal(projectSources(db,scope)[0].group,'recent')
  assert.match(queueOutcome(db,projectArea(db,scope),prior)??'',/已验收/)
  assert.equal(brief(db,scope).todo,0)
  assert.notEqual(brief(db,scope).nearest?.state,'known')
  assert.throws(()=>atomic(db,()=>recordChange(db,scope,{taskId,baseVersion:2,requestId:randomUUID(),
    draftId:randomUUID(),affected:['A'],body:'尝试覆盖验收',entry:'hub'})),/REVISION_CONFLICT/)
})

test('三个入口共用一条补充，旧回合核停后只提示本人确认分工，规则正文不进总览简报',async t=>{
  const {db,send,group,prepare,calls,service,queue}=fixture(t)
  const {scope:scopeId,taskId}=publish(db,{rules:['机密规则不得进入投影']})
  send(prepare(group(taskId).rows[0]))
  await tick()
  calls[0].ctx.started()
  const body='请单独列出其余虚构材料'
  /** 使用工作台的正式分工接口，模拟三处入口共用的任务号和本版任职，避免手工补写草案。 */
  function plan(command:PlanCommand){
    const reply=service.handle({op:'plan',requestId:randomUUID(),command})
    assert.equal(reply.error,undefined)
    assert.ok(reply.plan)
    assert.equal(reply.plan.problem,undefined)
    return reply.plan
  }
  /** 编辑必须使用刚读到的本次会话和修订，不能自行递增或替换成另一项变更。 */
  function edit({sessionId,draftId,revision,baseVersion}:PlanModel,action:PlanEdit){
    return plan({kind:'edit',scopeId,sessionId,draftId,revision,baseVersion,edit:action})
  }
  const model=plan({kind:'append',entry:'hub',scopeId,taskId,baseVersion:1,body}).model!
  const recorded=edit(model,{kind:'record',body,affected:['A']}).model!
  queue.check()
  assert.equal(projectSources(db,scopeId)[0].kind,'unknown')
  calls[0].finish('stopped')
  await tick()
  const projected=projectSources(db,scopeId)
  assert.equal(projected.length,1)
  assert.equal(projected[0].kind,'confirm')
  assert.match(projected[0].reason,/已核实结束/)
  assert.equal(brief(db,scopeId).counts?.confirm,1)
  assert.doesNotMatch(JSON.stringify([projected,brief(db,scopeId)]),/机密规则|其余虚构材料/)
  // 在项目会话和详情中分别回查，确认或重新打开都不能直接创建第二次执行尝试。
  const first=service.handle({op:'open',requestId:randomUUID()}).view!.scope
  const selected=service.handle({op:'select',requestId:randomUUID(),targetId:scopeId,scopeId:first.id,revision:first.revision})
  assert.equal(selected.error,undefined)
  const project=plan({kind:'open',entry:'project',scopeId,draftId:recorded.draftId}).model!
  const checked=edit(project,{kind:'review',form:project.form}).model!
  const result=edit(checked,{kind:'confirm',reviewId:checked.reviewId!})
  assert.equal(result.taskId,taskId)
  assert.equal(result.version,2)
  const detail=plan({kind:'inspect',entry:'detail',scopeId,taskId}).model!
  assert.equal(detail.baseVersion,2)
  assert.ok(detail.form.steps[0].input.includes(body))
  assert.equal(projectSources(db,scopeId)[0].kind,'dispatch')
  assert.equal(calls.length,1)
})

test('核对有效期覆盖排队与启动前审批，超时撤下原许可；停止意图先到时迟到启动照实记账',async t=>{
  const {db,group,prepare,calls,service,send,queue}=fixture(t)
  const [a,b,c]=Array.from({length:3},()=>publish(db))
  const row=(id:string)=>group(id).rows[0]
  const first=prepare(row(a.taskId))
  let clock=Date.now()
  t.mock.method(Date,'now',()=>clock)
  clock+=301000
  assert.equal(service.handle({op:'queue',requestId:randomUUID(),command:first}).error,'REVISION_CONFLICT')
  assert.equal(send({kind:'list'}).view.capacity,0)
  send(prepare(row(a.taskId)))
  send(prepare(row(b.taskId)))
  await tick()
  const [preflight]=calls
  preflight.ctx.progress('approval')
  clock+=301000
  queue.check()
  assert.equal(preflight.ctx.signal.aborted,true)
  assert.equal(row(b.taskId).native,'preview')
  preflight.finish('notStarted')
  await tick()
  assert.equal(group(a.taskId).budget.used,0)
  assert.equal(calls.length,1)
  // 启动回执和打断可能交错。迟到的启动不能解除停止中，也不能被当成未投递退回费用。
  send(prepare(row(c.taskId)))
  await tick()
  send({kind:'act',action:'stop',...ref(row(c.taskId))})
  calls[1].ctx.started()
  assert.equal(row(c.taskId).status,'停止中')
  calls[1].finish('stopped')
  await tick()
  assert.equal(group(c.taskId).budget.used,1)
  assert.equal(send({kind:'list'}).view.occupied,0)
})

test('同一任务有多个独立动作时按有权待办定位，待核实保留占用，停止其余回合不撤销原记录',async t=>{
  const {db,send,group,prepare,calls}=fixture(t)
  const {scope,taskId}=publish(db,{keys:['A','B','C','D']})
  const row=(index:number)=>group(taskId).rows[index]
  for(let index=0;index<4;index++)send(prepare(row(index),4,4))
  await tick()
  assert.equal(calls.length,4)
  for(const {ctx} of calls)ctx.started()
  calls[2].ctx.progress('approval')
  assert.equal(group(taskId).focusId,row(2).itemId)
  assert.equal(group(taskId).status,'等待授权')
  assert.equal(taskCards(db,scope)[0].steps[2].status,'等待授权')
  assert.equal(taskCards(db)[0].queueStatus,'等待授权')
  assert.equal(brief(db,scope).todo,1)
  calls[0].finish('unknown')
  await tick()
  const active=group(taskId)
  send({kind:'taskPause',taskId,version:1,token:active.token})
  assert.ok(calls.slice(1).every(call=>call.ctx.signal.aborted))
  for(const call of calls.slice(1))call.finish('stopped')
  await tick()
  assert.equal(row(0).status,'待核实')
  assert.equal(send({kind:'list'}).view.occupied,1)
  assert.equal(group(taskId).budget.used,4)
})

/** 在本例空库留下运行器原记录，刻意不给队列可靠终态，以复现封存后、结算前退出的窗口。 */
function sealed(db:DatabaseSync,call:Call,state:NativeQueueResult='done',change?:(log:RunLog)=>void){
  const log=new RunLog(db,call.ctx)
  if(state!=='notStarted'){
    log.mark('submittedAt')
    call.ctx.started()
    log.mark('startedAt')
    if(state==='done')log.text('虚构材料的本次答复')
    if(state==='stopped')log.receipt({end:'interrupted'})
    log.data.endedAt=new Date().toISOString()
  }
  const end=state==='done'?'completed':state==='stopped'?'interrupted':state==='failed'?'failed':undefined
  change?.(log)
  atomic(db,()=>{
    log.finish(state)
    sealNativeLog(db,call.ctx.ticket.id,end)
  })
  // 模拟队列未得到可靠回报。重开或本人主动核对只能复查已封存的原日志，不能通过页面补写终态。
  call.finish('unknown')
}

test('原生封存后结算失败可由本人核对原回执，旧号幂等、撤权后不给旧结论，未授权项不启动',async t=>{
  const {db,calls,send,service,group,prepare}=fixture(t)
  const a=publish(db,{keys:['A','B'],child:true,rules:['虚构甲区规则']}),b=publish(db)
  const row=()=>group(a.taskId).rows[0]
  send(prepare(row()))
  send(prepare(group(b.taskId).rows[0]))
  await tick()
  const [call]=calls
  assert.ok(!row().actions.includes('reconcile'))
  // 原回执已封存，终态入账时单独引发一次写入中断。不能展示执行中，也不能仅凭原终态释放名额。
  db.exec(`CREATE TRIGGER failed_settlement BEFORE UPDATE OF state ON queue_attempts
    WHEN NEW.state='done' BEGIN SELECT RAISE(ABORT,'INTERRUPTED'); END`)
  const log=new RunLog(db,call.ctx)
  log.mark('submittedAt')
  call.ctx.started()
  log.mark('startedAt')
  log.text('虚构材料本次结果')
  log.data.endedAt=new Date().toISOString()
  atomic(db,()=>{log.finish('done');sealNativeLog(db,call.ctx.ticket.id,'completed')})
  call.finish('done')
  await tick()
  db.exec('DROP TRIGGER failed_settlement')
  const current=row()
  assert.deepEqual(current.actions,['reconcile'])
  assert.equal(current.status,'待核实')
  assert.equal(send({kind:'list'}).view.occupied,1)
  assert.equal(taskCards(db,a.scope)[0].queueStatus,'待核实')
  assert.equal(group(a.taskId).focusId,current.itemId)
  const reminder=queueSources(db,projectArea(db,a.scope)).find(item=>item.kind==='unknown')
  assert.match(reminder?.reason??'',/核对本机回执/)
  // 不能用别项修订或塞入用户自报的成功结果，核实只作用于选定尝试。
  const requestId=randomUUID(),command={kind:'act' as const,action:'reconcile' as const,...ref(current)}
  assert.equal(queueCommand.safeParse({...command,actual:'done'}).success,false)
  const other={...command,itemId:group(b.taskId).rows[0].itemId}
  assert.equal(service.handle({op:'queue',requestId:randomUUID(),command:other}).error,'REVISION_CONFLICT')
  const result=send(command,requestId)
  assert.match(result.notice??'',/已核实原回合完成/)
  assert.equal(result.view.occupied,0)
  assert.equal(send(command,requestId).notice,result.notice)
  assert.equal(service.handle({op:'queue',requestId:randomUUID(),command}).error,'REVISION_CONFLICT')
  assert.equal(row().status,'已完成')
  assert.equal(group(a.taskId).rows[1].status,'已暂停')
  assert.equal(group(a.taskId).budget.used,1)
  // 独立等待项不会借这次手动核对自动发出。队列与总览都要告知用户如何重新核对其原始输入。
  const waiting=group(b.taskId).rows[0]
  assert.equal(waiting.status,'等待调度')
  assert.match(waiting.reason,/先暂停本步，再恢复排队/)
  assert.equal(queueSources(db,projectArea(db,b.scope)).find(item=>item.kind==='dispatch')?.reason,waiting.reason)
  assert.equal(calls.length,1)
  assert.equal(db.prepare("SELECT count(*) AS n FROM queue_events WHERE label='按原回执核对结束'").get()?.n,1)
  // 旧回执重读同样须按当前任职与规则核权，不能泄露先前已撤销工作的信息。
  db.prepare('UPDATE org_rules SET revoked=CURRENT_TIMESTAMP WHERE scope=?').run(a.scope)
  assert.ok(service.handle({op:'queue',requestId,command}).error)
})

test('打断超时且客户端仍在收尾时拒绝核销，旧号只回查，迟到原回执须本人再次核对',async t=>{
  const {db,calls,send,group,prepare}=fixture(t)
  const {taskId}=publish(db)
  const row=()=>group(taskId).rows[0]
  send(prepare(row()))
  await tick()
  const [call]=calls,log=new RunLog(db,call.ctx)
  log.mark('submittedAt')
  call.ctx.started()
  log.mark('startedAt')
  // 定向触发五秒停止超时，保留原执行回调，避免用假时间修改数据库中的真实时序字段。
  t.mock.timers.enable({apis:['setTimeout']})
  send({kind:'act',action:'stop',...ref(row())})
  t.mock.timers.tick(5100)
  t.mock.timers.reset()
  assert.equal(row().status,'待核实')
  log.receipt({end:'interrupted'})
  log.data.endedAt=new Date().toISOString()
  atomic(db,()=>{log.finish('stopped');sealNativeLog(db,call.ctx.ticket.id,'interrupted')})
  // 即使磁盘上已有相符的中断证明，原运行器尚未真正交还控制也不能释放。
  const requestId=randomUUID(),command={kind:'act' as const,action:'reconcile' as const,...ref(row())}
  const early=send(command,requestId)
  assert.match(early.notice??'',/仍在收尾/)
  assert.equal(early.view.occupied,1)
  call.finish('stopped')
  await tick()
  assert.equal(send(command,requestId).notice,early.notice)
  assert.equal(send({kind:'list'}).view.occupied,1)
  assert.equal(send(command).view.occupied,0)
  assert.equal(row().status,'已停止')
  assert.equal(group(taskId).budget.used,1)
  assert.equal(calls.length,1)
})

/** 按真实重开顺序先撤下旧票、再登记宿主。新宿主的任何预览、模型访问或执行都会使断言失败。 */
async function reopen(root:string,check:(db:DatabaseSync)=>void){
  const db=open(root).db
  let access=0
  recoverQueue(db)
  const queue=enableNativeQueue(db,{notify:()=>{},bind:()=>{access++;return ''},
    preview:()=>{access++;throw Error('不应访问客户端')},run:async()=>{access++;return 'unknown'}})
  try{
    await tick()
    assert.equal(access,0)
    check(db)
  }finally{await queue.close();db.close()}
}

test('只读原回合已完整封存时重开补结原号，停止、未投递和已启动各记一次，后续仍暂停',async t=>{
  const {db,root,queue,send,prepare,group,calls}=fixture(t)
  const main=publish(db,{keys:['A','B'],child:true})
  const tasks=[main,publish(db),publish(db),publish(db)]
  for(const {taskId} of tasks)send(prepare(group(taskId).rows[0],4))
  await tick()
  assert.equal(calls.length,4)
  // 中断除协议终态外还要有本人打断和独立回执；其余三个分支分别留完整成功、失败及尚未投递依据。
  sealed(db,calls[0])
  sealed(db,calls[1],'failed')
  const stopped=group(tasks[2].taskId).rows[0]
  send({kind:'act',action:'stop',...ref(stopped)})
  sealed(db,calls[2],'stopped')
  sealed(db,calls[3],'notStarted')
  await tick()
  assert.equal(send({kind:'list'}).view.occupied,4)
  await queue.close()
  const states=['done','failed','stopped','notStarted']
  // 连续两次重开，首次补结、后次只读；核销一次后不会新增尝试或重复事件。
  for(let i=0;i<2;i++)await reopen(root,next=>{
    const attempts=next.prepare('SELECT state FROM queue_attempts ORDER BY rowid').all()
    assert.deepEqual(attempts.map(row=>row.state),states)
    const meter=next.prepare('SELECT state FROM queue_calls ORDER BY rowid').all()
    assert.deepEqual(meter.map(row=>row.state),['ended','ended','ended','notStarted'])
    assert.equal(next.prepare("SELECT count(*) AS n FROM queue_events WHERE label='按原回执核对结束'").get()?.n,4)
    assert.equal(items(next,main.scope)[1].state,'paused')
    assert.equal(items(next,main.scope)[1].armed,0)
  })
})

test('缺失、矛盾、改写或涉授权的回执不能自动补结，启动信息未知也不退额度',async t=>{
  const {db,root,queue,send,prepare,group,calls,settings}=fixture(t)
  const edits=[
    "DELETE FROM native_queue_claims WHERE attemptId=?",
    "DELETE FROM native_run_log WHERE attempt_id=?",
    "UPDATE native_run_log SET answer='更换的正文' WHERE attempt_id=?",
    "UPDATE native_run_log SET ended_at=NULL WHERE attempt_id=?",
    "UPDATE native_run_log SET model='另一个模型' WHERE attempt_id=?",
    "UPDATE native_run_log SET actions='[损坏的申请' WHERE attempt_id=?",
    "UPDATE queue_attempts SET threadId='失配回合' WHERE id=?",
    "UPDATE queue_calls SET sessionId='其他会话' WHERE attemptId=?",
    "DELETE FROM queue_events WHERE label='已预留' AND attemptId=?"
  ]
  const count=edits.length+6
  for(let i=0;i<count;i++){
    const {taskId}=publish(db)
    // 每个预览须由原权限进入运行阶段，最后一个写入回合的权限配置不能提前替换其他回合的启动输入。
    if(i===count-1)await tick()
    settings.write=i===count-1
    send(prepare(group(taskId).rows[0],count))
  }
  await tick()
  assert.equal(calls.length,count)
  // 用原日志同号改动记录，任意凭据缺失或内容漂移都必须保留原占用，不能信用另一份正常回执。
  for(const call of calls.slice(0,edits.length))sealed(db,call)
  const [partial,contradiction,badTime,tool,unknown,write]=calls.slice(edits.length)
  sealed(db,partial,'done',log=>{delete log.data.endedAt})
  sealed(db,contradiction,'notStarted',log=>log.mark('submittedAt'))
  sealed(db,badTime,'done',log=>{log.data.startedAt='无可靠时间'})
  sealed(db,tool,'done',log=>{log.request({title:'核对动作',detail:'虚构操作',options:['拒绝']},'审批',1)})
  sealed(db,unknown,'unknown')
  sealed(db,write)
  await tick()
  // 先让所有原回调进入待核实，再改写证据。提前篡改线程号会让运行器拒收回调，无法测试待核实入口。
  edits.forEach((sql,i)=>db.prepare(sql).run(calls[i].ctx.ticket.id))
  // 手动查原件同样不能用不存在、被替换或仍需授权的记录补结。核对失败也要返回可读的保留占用说明。
  for(const call of calls){
    const row=group(call.ctx.item.taskId!).rows[0]
    const result=send({kind:'act',action:'reconcile',...ref(row)})
    assert.equal(result.view.occupied,count)
    assert.match(result.notice??'',/仍保留占用，未重发/)
  }
  assert.equal(calls.length,count)
  await queue.close()
  // 已启动保持计次，启动前证据冲突保留一次预留。两次重开均无补结、无自动释放、无自动投递。
  for(let i=0;i<2;i++)await reopen(root,next=>{
    assert.equal(next.prepare("SELECT count(*) AS n FROM queue_attempts WHERE state='unknown'").get()?.n,count)
    assert.equal(next.prepare("SELECT count(*) AS n FROM queue_calls WHERE state='started'").get()?.n,count-1)
    assert.equal(next.prepare("SELECT count(*) AS n FROM queue_calls WHERE state='held'").get()?.n,1)
    assert.equal(next.prepare("SELECT count(*) AS n FROM queue_events WHERE label='按原回执核对结束'").get()?.n,0)
  })
})

for(const capacity of [1,2])test('连续交代四项工作仅按顺序补足 '+capacity+' 个名额，重复确认不重复启动',async t=>{
  const {db,send,group,prepare,calls}=fixture(t)
  const jobs=Array.from({length:4},()=>publish(db))
  const requests=jobs.map(({taskId})=>{
    const command=prepare(group(taskId).rows[0],capacity,1),key=randomUUID()
    send(command,key)
    return {command,key}
  })
  await tick()
  for(let i=0;i<jobs.length;i++){
    assert.equal(calls.length,Math.min(i+capacity,jobs.length))
    const call=calls[i]
    assert.equal(call.ctx.item.taskId,jobs[i].taskId)
    call.ctx.started()
    // 首次回执重查只读原决定，不能另占名额，也不能再次使用本次工作已用的次数。
    const {command,key}=requests[i]
    assert.equal(send(command,key).view.occupied,Math.min(capacity,jobs.length-i))
    assert.equal(group(jobs[i].taskId).budget.used,1)
    call.finish('done')
    await tick()
  }
  assert.equal(new Set(calls.map(call=>call.ctx.ticket.id)).size,4)
  assert.equal(send({kind:'list'}).view.occupied,0)
  assert.ok(taskCards(db).every(card=>card.queueStatus==='待核对回报'))
})

/** 同一轮只观察工作卡和完整队列的读取。按查询编译次数检测重复编译的回归，毫秒数只记录，不设依赖机器的门槛。 */
function projectTimings(t:TestContext,db:DatabaseSync,scope:string|undefined,expected:number){
  const original=db.prepare.bind(db)
  const trace=t.mock.method(db,'prepare',(sql:string)=>original(sql))
  try{
    const begin=performance.now()
    const cards=taskCards(db,scope)
    const middle=performance.now()
    const groups=queueView(db,scope).groups
    const finish=performance.now()
    // 最小投影不可包含输入和试图恢复投递的凭证，任务号与当前状态须和完整队列一一对应。
    assert.equal(cards.length,expected)
    assert.equal(groups.length,expected)
    const states=new Map(groups.map(group=>[group.taskId,group.status]))
    assert.ok(cards.every(card=>card.queueStatus===states.get(card.taskId)&&card.queueStatus==='待派发'))
    assert.doesNotMatch(JSON.stringify(cards),/整理虚构材料|下一题|attemptId|inputPreview/)
    const compiled=trace.mock.callCount()
    assert.ok(compiled<60,'无目录无工具的队列应复用同一批预编译语句')
    return {工作卡毫秒:Math.round(middle-begin),完整队列毫秒:Math.round(finish-middle),预编译:compiled}
  }finally{trace.mock.restore()}
}

test('10、100、1000 项同会话、单项目和跨项目只读投影，工作卡与原队列状态一致且不重复编译',t=>{
  const {db}=fixture(t)
  const batch=Array.from({length:10},()=>publish(db))
  const history=publish(db),first=items(db,history.scope)[0]
  const home=publish(db)
  let prior=1
  for(const n of [10,100,1000]){
    atomic(db,()=>{
      for(let i=prior;i<n;i++){
        // 一条长会话、同一项目独立工作、十个项目各自的工作分别累积。全部只登记虚构资料，无预留或发送。
        enqueue(db,{...first.source,follow:true},'下一题'+i,first.lane)
        for(const source of [home,...(i>=10?[batch[i%10]]:[])])
          publishPlan(db,source.scope,{baseVersion:0,taskId:randomUUID(),draftId:randomUUID(),
            requestId:randomUUID(),review:source.review})
      }
    })
    prior=n
    const before=db.prepare('SELECT total_changes() AS n').get()?.n
    const same=projectTimings(t,db,history.scope,1)
    const local=projectTimings(t,db,home.scope,n)
    const global=projectTimings(t,db,undefined,2*n+1)
    assert.equal(db.prepare('SELECT total_changes() AS n').get()?.n,before)
    assert.equal(db.isTransaction,false)
    t.diagnostic(JSON.stringify({单项条数:n,同会话:same,单项目:local,跨项目任务:2*n+1,跨项目:global}))
  }
})
