import assert from 'node:assert/strict'
import {test} from 'node:test'
import {adjacentTask,requestedProject,type AgentTask} from '../shared/agent'
import {AgentVisit,agentRoute,afterSubmission,currentReference,pendingAction,retryIssue,type AgentIntent} from '../src/agentIntent'

// 仅使用内存里的虚构资料。测试不访问客户端、工作区、项目目录或本机偏好。
const route:Parameters<typeof agentRoute>[0]={
  scopeId:'虚构工作区',chatId:'主会话',botId:'总管',permission:2,skillRevision:3,
  picked:'甲',focus:'核对页',root:'甲目录',reference:'乙',referenceRoot:'乙目录',
  role:'auto',engine:'',worktree:false,fresh:false,overrides:{},
  tools:{choice:'Codex',versions:{Codex:'1'},busy:true,
    roles:{development:{engine:'Codex',model:''},review:{engine:'',model:''}}}
}
const current:AgentIntent={body:'只核对页码',revision:4,dirty:false,route:agentRoute(route),policy:'只读',
  project:'甲',task:'核对页',latest:'第一轮',active:'第一轮',after:'第一轮'}
const ended={...current,active:undefined,after:undefined}
const prior={id:'第一轮',project:'甲',taskId:'核对页',state:'ended' as const,approvals:[]}
const done={prior,busy:false,blocked:false}

test('排队只等待同任务、本轮正常结束与同一份草稿同步',()=>{
  assert.equal(pendingAction(current,current,{...done,prior:{...prior,state:'running'}}),'wait')
  assert.equal(pendingAction(current,ended,{...done,busy:true}),'wait')
  assert.equal(pendingAction(current,ended,done),'send')
  // 回车刚好与自动保存相遇时，只接受同稿的一次修订。
  const saving={...current,dirty:true}
  assert.equal(pendingAction(saving,{...ended,revision:5},done),'send')
  assert.equal(pendingAction(saving,{...ended,revision:6},done),'keep')
  assert.equal(pendingAction(current,{...ended,revision:5},done),'keep')
})

test('改稿、换目录、换参考项目、换任务和修改分工均保稿，不在新范围补发',()=>{
  const moves:Partial<typeof route>[]=[
    {scopeId:'另一空间'},{chatId:'另一个会话'},{botId:'另一任职'},{permission:3},{skillRevision:4},
    {picked:''},{focus:'同项目另一任务'},{root:'重建后的目录'},{reference:'丙'},{reference:''},{referenceRoot:'乙新目录'},
    {engine:'Gemini'},{role:'review'},{fresh:true},{worktree:true},{assignment:{role:'test'}},
    {overrides:{permission:'ask'}},{overrides:{review:true}},{overrides:{test:true}}
  ]
  // 已明确选中乙和等待期间才新增乙，两种方向都不能靠最新下拉框重写旧意图。
  for(const move of moves) {
    const changed=agentRoute({...route,...move})
    assert.equal(pendingAction(current,{...ended,route:changed},done),'keep')
    assert.equal(pendingAction({...current,route:changed},ended,done),'keep')
  }
  // 项目本身未动，但改了实际目录策略或选择了另一轮任务，仍不能续发。
  for(const patch of [{body:'新问题'},{project:'乙'},{tree:'独立树'},{task:'另一题'},
    {latest:'第二轮'},{active:'另一轮'},{policy:'逐次确认'},{policy:undefined}])
    assert.equal(pendingAction(current,{...ended,...patch},done),'keep')
})

test('客户端和模型路由按实际设置核对，不因客户端忙闲变化误撤同一回合',()=>{
  const {tools}=route
  assert.equal(agentRoute({...route,tools:{...tools,busy:false}}),current.route)
  // 原角色只换模型、客户端重检后版本变化都要求重新核对。
  for(const change of [{choice:'Gemini' as const},{versions:{Codex:'2'}},
    {roles:{...tools.roles,development:{engine:'Codex' as const,model:'test-model'}}}]) {
    const changed=agentRoute({...route,tools:{...tools,...change}})
    assert.equal(pendingAction(current,{...ended,route:changed},done),'keep')
  }
})

test('停止、审批、断线、任务消失和迟到的其他终态不再等待或发下一题',()=>{
  for(const state of ['stopped','attention','failed','interrupted'] as const)
    assert.equal(pendingAction(current,ended,{...done,prior:{...prior,state}}),'keep')
  assert.equal(pendingAction(current,ended,{...done,prior:undefined}),'keep')
  assert.equal(pendingAction(current,ended,{...done,blocked:true}),'keep')
  // 审批界面可能比任务状态先更新。出现任何待批原件时均取消自动续发。
  const approval={id:'原申请',title:'请求',detail:'虚构事项',options:['拒绝']}
  const asking={...prior,state:'running' as const,approvals:[approval]}
  assert.equal(pendingAction(current,current,{...done,prior:asking}),'keep')
  for(const patch of [{project:'乙'},{id:'另一轮'},{taskId:'无关任务'},{tree:'旧树'}])
    assert.equal(pendingAction(current,ended,{...done,prior:{...prior,...patch}}),'keep')
})

test('同步期间的即时追加必须仍指向原回合，不得转成普通新题，反向也一样',()=>{
  const append={...current,after:undefined,task:undefined,latest:undefined}
  const start={...append,active:undefined}
  assert.equal(pendingAction(append,append,{...done,busy:true}),'wait')
  assert.equal(pendingAction(append,append,done),'send')
  assert.equal(pendingAction(append,start,done),'keep')
  assert.equal(pendingAction(start,append,done),'keep')
  assert.equal(pendingAction(start,start,done),'send')
})

test('改回相同文字、回原窗口、重复刷新和迟到回执不复活上次意图',()=>{
  const visit=new AgentVisit()
  const origin=visit.restart()
  visit.pending=current
  const latest=visit.restart()
  assert.equal(visit.current(origin),false)
  assert.equal(visit.current(latest),true)
  assert.equal(visit.take(current),false)
  // 即使内容完全相同，新的本人操作仍须持有它自己的排队记录。
  const again={...current}
  visit.pending=again
  assert.equal(visit.take(current),false)
  assert.equal(visit.take(again),true)
  assert.equal(visit.take(again),false)
})

test('重新编辑先保留现稿，原任务未匹配不能退回到同项目最近任务',()=>{
  const task:AgentTask={id:'乙工作',project:'乙',title:'改页码',latest:'乙第一轮',rounds:1,status:'已停止',phase:'收尾',closed:false}
  const job={taskId:task.id,project:task.project}
  assert.match(retryIssue('甲未发稿',job,[task]),/现有草稿/)
  assert.equal(retryIssue('',job,[task]),'')
  // 同一名称与相同标题都不证明工作范围没变化。
  for(const patch of [{project:'甲'},{id:'另一任务'},{tree:'新树'}])assert.match(retryIssue('',job,[{...task,...patch}]),/原任务/)
  assert.equal(retryIssue('',{project:'乙'}),'')
})

const latest:AgentTask={id:'甲任务',project:'甲',latest:'甲问',title:'虚构页码',phase:'结束',status:'待验收',rounds:1,closed:false}
const last={id:'甲问',project:'甲',taskId:'甲任务',origin:'主会话',state:'ended' as const}
const main={newest:[last],tasks:[latest],chatId:'主会话',recentProject:''}
const next={body:'然后再简短些',matched:[],fallback:''}

test('Windows 总管插在项目和追问之间，追问不再跨过总管投给旧项目',()=>{
  const lead={id:'总管答',project:'主会话',origin:'主会话',manager:true,state:'ended' as const}
  const previous=adjacentTask({...main,newest:[lead,last]})?.project
  assert.equal(requestedProject({...next,previous}),'')
  // 受理与下一页轮询存在时差。总管刚受理或仍在回答，不能把旧项目当作当前轮。
  assert.equal(adjacentTask({...main,recentProject:'主会话'}),undefined)
  assert.equal(adjacentTask({...main,newest:[{...lead,state:'running'},last]}),undefined)
  // 总管之后本人仍可以点名或手选明确的执行对象。同名项目保持待选。
  assert.equal(requestedProject({...next,previous,matched:['乙']}),'乙')
  assert.equal(requestedProject({...next,previous,fallback:'乙'}),'乙')
  assert.equal(requestedProject({...next,previous,matched:['乙','丙']}),'')
})

test('Windows 同一任务仍能追问，不回退到同项目其他任务或失败旧轮',()=>{
  assert.equal(requestedProject({...next,previous:adjacentTask(main)?.project}),'甲')
  assert.equal(adjacentTask({...main,newest:[{...last,state:'running'}]})?.id,last.id)
  // 同项目存在多项任务时只允许紧邻轮次与实际默认任务完全一致。
  const other={...latest,id:'另一任务',latest:'另一轮'}
  assert.equal(adjacentTask({...main,tasks:[other,latest]}),undefined)
  assert.equal(adjacentTask({...main,tasks:[latest,other]})?.id,last.id)
  for(const patch of [{closed:true},{latest:'较新一轮'},{project:'丙'},{tree:'独立树'}])
    assert.equal(adjacentTask({...main,tasks:[{...latest,...patch}]}),undefined)
  for(const state of ['interrupted','failed','stopped','attention'] as const)
    assert.equal(adjacentTask({...main,newest:[{...last,state},last]}),undefined)
})

test('Windows 仅本次带参考，换执行项目或任务、同址换原件都要重选',()=>{
  const target={scopeId:'个人',chatId:'主会话',project:'甲',root:'甲根',task:'甲任务',latest:'甲问',creating:false,recipient:'Codex'}
  const selection={id:'乙',source:'乙根',target}
  assert.equal(currentReference(selection,target,'乙根'),selection)
  // 连续输入从“甲”改到“丙”时不会触发手动切换事件，必须由接收对象本身拒收旧参考。
  for(const change of [{project:'丙'},{root:'新甲根'},{scopeId:'新范围'},{chatId:'新会话'},
    {task:'甲另一任务'},{latest:'下一轮'},{creating:true},{recipient:'Antigravity'}])
    assert.equal(currentReference(selection,{...target,...change},'乙根'),undefined)
  assert.equal(currentReference(selection,target,'乙新根'),undefined)
  assert.equal(currentReference(selection,target,undefined),undefined)
  // 旧选择已失效后，切回原项目也不会恢复它。
  const dropped=currentReference(selection,{...target,project:'丙'},'乙根')
  assert.equal(currentReference(dropped,target,'乙根'),undefined)
})

test('只消费受理时那一次参考选择，旧回执不改新选择，Mac 原有手选方式不变',()=>{
  const target={scopeId:'个人',chatId:'主会话',project:'甲',root:'甲根',creating:true,recipient:'Codex'}
  const submitted={id:'乙',source:'乙根',target}
  assert.equal(afterSubmission(submitted,submitted),undefined)
  const newer={...submitted}
  assert.equal(afterSubmission(newer,submitted),newer)
  const mac={id:'乙'}
  assert.equal(currentReference(mac,target),mac)
  assert.equal(afterSubmission(mac,mac),mac)
})
