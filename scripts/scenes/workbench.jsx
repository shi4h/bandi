import {createRoot} from 'react-dom/client'
import {useLayoutEffect,useState} from 'react'
import {AgentBoard} from '../../src/AgentBoard'
import {WorkspaceNav} from '../../src/WorkspaceNav'
import {defaultPolicy,failedRound,verificationStepPrefix} from '../../shared/agent'
import {policyPending} from '../../shared/policy'
import '../../src/theme.css'
import '../../src/workspace.css'

const scene=new URLSearchParams(location.search).get('scene')
const chats=[
  {chatId:'home',title:'主会话'},
  {chatId:'proj',revision:3,title:'server',project:{path:'/demo/server'}},
  {chatId:'ref',revision:7,title:scene==='unique'?'client':'server',project:{path:'/other repo · sample/server'}}
]
const tasks=['登录入口','文档整理'].map((title,i)=>({
  title,id:'task'+i,project:i===1&&['dispatch','unique'].includes(scene)?'ref':'proj',
  rounds:1,status:'执行中',closed:false,choice:{role:'development',engine:'Codex'}
}))
const jobs=tasks.map((task,i)=>({
  id:'job'+i,taskId:task.id,question:task.title,output:'成果'+i,diff:'变更'+i,project:task.project,
  steps:[],approvals:[],state:'ended',created:1234+i,role:'主力开发',engine:'Codex',name:chats.find(chat=>chat.chatId===task.project).title
}))
const [first,last]=jobs
if(scene==='repairFailure') {
  jobs.pop()
  tasks.pop()
  const criteria=Array.from({length:24},(_,i)=>({id:'v1-'+(i+1),text:'验收项 '+(i+1)}))
  const steps=['测试验证','代码审核','测试验证','代码审核'].map((role,i)=>({id:verificationStepPrefix+i,
    title:role+' · 未通过',state:'failed',detail:'[FAIL]\n'+['已过期','旧意见','重关联须重置权限','点名缺少权限版本'][i]}))
  Object.assign(first,{state:'attention',phase:'需处理验证意见',source:'user',finished:2200,origin:'home',plan:true,steps,
    attempt:'latest',replayable:true,incompleteDiff:true,confirmedPlan:{version:1,criteria,body:{goal:'成员身份与调度',acceptance:'24 项'}},
    verification:{assessment:true,verified:false,attempt:1,maxFixes:1,checks:{test:'fail',review:'fail'}}})
  const decision={taskId:first.taskId,latest:first.id,job:first.id,stage:'exhausted',next:'核对交付版本并退回原卡',
    actions:['return'],willContinue:false,remainingFixes:0,failure:failedRound(first)}
  first.decision=decision
  Object.assign(tasks[0],{status:'待处理',phase:first.phase,latest:first.id,edition:'blocked',decision,failure:decision.failure})
}
if(scene==='claim') {
  Object.assign(first,{state:'queued',phase:'排队中'})
  Object.assign(tasks[0],{latest:first.id,status:'排队中'})
}
if(scene==='contextBoard')tasks.forEach((task,i)=>Object.assign(task,{latest:jobs[i].id,status:'待验收'}))
if(scene==='unresolved'||scene==='closedProcess') {
  Object.assign(first,{origin:'home',attempt:'attempt0',state:'interrupted',replayable:true,hasTrace:true,phase:'结果待核实'})
  if(scene==='closedProcess')first.stopReview={digest:'a'.repeat(64),calls:[{id:'lost',stage:'核对入口',closedAt:2500}]}
  Object.assign(tasks[0],{latest:first.id,status:'待核实'})
  Object.assign(last,{origin:'home',state:'stopped',replayable:true,phase:'已停止'})
  Object.assign(tasks[1],{latest:last.id,status:'已停止'})
}
const conversations=[]
if(scene==='consultation'||scene==='latestConsultation') {
  Object.assign(first,{origin:'home',role:'需求分析',consultation:true})
  Object.assign(last,{origin:'home'})
  conversations.push({...tasks.shift(),choice:undefined,latest:first.id,consultation:true,status:'待验收'})
  if(scene==='latestConsultation')jobs.reverse()
}
if(scene==='owner') {
  const coordination={source:'owner',role:'review',reason:'按任务记录安排只读核查'}
  Object.assign(first,{coordination,role:'代码审核',origin:'home',hasTrace:true})
  Object.assign(tasks[0],{coordination,title:'麻烦看一下登录入口',displayTitle:'核查登录入口',status:'待验收',latest:first.id})
  Object.assign(tasks[1],{displayTitle:'更新接口文档',deliveryStage:'提交代码',status:'待处理',latest:last.id})
}
if(scene==='removeActive') {
  chats.splice(2)
  tasks.pop()
  jobs.pop()
  first.origin='home'
}
if(scene==='ownerFlow') {
  const flow=[{id:'front',label:'前端',after:[],role:'development',status:'done',output:'登录入口已调整'},
    {id:'back',label:'后端',after:[],role:'development',status:'failed',failure:'验证码接口缺少配置'},
    {id:'join',label:'联测',after:[1,2],role:'test',status:'blocked'}]
  Object.assign(first,{flow,origin:'home',state:'failed',error:'上游未完成',confirmedPlan:{version:1,body:{goal:'验证码登录'}}})
}
if(scene==='liveActivity') {
  const since=Date.now()-80000
  Object.assign(tasks[0],{active:first.id,role:first.role,engine:first.engine,runningSince:since})
  Object.assign(first,{state:'running',phase:'代码审核 · Antigravity',runningSince:since,
    activity:{stage:'代码审核',operations:185,since,updated:Date.now()-22000,action:'读取登录入口'}})
}
if(['legacyBlocked','conflict','snapshotConflict','revokedDelivery','staleDelivery'].includes(scene)) {
  const output='正在核对任务…\n[BLOCKED]\n'+('清单详情'.repeat(400))+'\n### 3. 交付阻塞项\n暂存区含其他任务文件'
  Object.assign(tasks[0],{status:'待处理',phase:'交付待处理',added:10,latest:scene==='staleDelivery'?'other':first.id})
  Object.assign(first,{state:'attention',origin:'home',replayable:true,finished:2300,output,
    question:'提交代码',confirmedPlan:{version:3,delivery:{commit:true,push:false},body:{goal:'提交代码'}},
    authorization:{commit:scene!=='revokedDelivery',push:false},
    deliveryIssue:scene==='conflict'?{kind:'scope',reason:'登录入口的两处修改重叠，请确认要保留的逻辑。'}:undefined})
  if(scene==='snapshotConflict') {
    tasks[0].added=0
    first.confirmedPlan.delivery.push=true
    first.authorization.push=true
    first.deliveryIssue={kind:'scope',reason:'冲突需要确定业务逻辑：src/login.ts 第 2 段，请说明要保留的行为。'}
  }
}
if(['unknownFiles','gitConflict','pendingPush','verifyPush'].includes(scene))Object.assign(tasks[0],{latest:first.id,status:'待验收'})
if(scene==='closedDelivery'||scene==='audited'||scene==='acceptedDelivery'||scene==='reviewOnly') {
  Object.assign(tasks[0],{closed:true,status:'已完成',phase:'待处理',added:23,removed:4,elapsedMs:65000,latest:first.id})
  Object.assign(first,{state:'attention',origin:'home',hasTrace:true})
  if(scene==='acceptedDelivery') {
    Object.assign(tasks[0],{closed:false,status:'待处理',edition:'ready',added:23,removed:0})
    first.state='ended'
  }
  if(scene==='reviewOnly') {
    Object.assign(tasks[0],{closed:false,status:'失败',edition:'blocked'})
    Object.assign(first,{finished:2300,state:'failed',error:'代码审核 · 客户端未启动',replayable:true,
      confirmedPlan:{version:2,body:{goal:'登录',acceptance:'显示登录提示'}},
      verification:{checks:{test:'pass',review:'pending'},files:[],reasons:[]}})
  }
}
if(scene==='deliver') {
  const body={goal:'登录交付',scope:'仅限登录入口',acceptance:'核对提交号',logic:'核对已完成代码'}
  Object.assign(tasks[0],{proposal:true,status:'待确认',latest:first.id,phase:'待确认交付'})
  Object.assign(first,{state:'attention',phase:'待确认交付',role:'主力开发',question:'代码提交推送到dev-20261228分支',
    cwd:'/demo/server',authorization:{commit:true,push:true},proposal:{body,status:'pending',version:3,role:'development',
      permission:'ask',worktree:false,delivery:{commit:true,push:true,branch:'dev-20261228'}}})
}
if(scene==='multiDiff') {
  const sampleDiff=[
    'diff --git a/src/login.ts b/src/login.ts',
    '--- a/src/login.ts',
    '+++ b/src/login.ts',
    '@@ -1,2 +1,3 @@',
    '-export const a=1',
    '+export const a=2',
    '+export const b=3',
    'diff --git a/src/button.css b/src/button.css',
    '--- a/src/button.css',
    '+++ b/src/button.css',
    '@@ -1 +1 @@',
    '-.btn{color:red}',
    '+.btn{color:blue}'
  ].join('\n')
  last.diff=sampleDiff
  last.added=3
  last.removed=2
}
if(scene==='verifying') {
  Object.assign(tasks[0],{active:first.id,role:first.role,engine:first.engine})
  Object.assign(first,{state:'running',phase:'测试验证 · Gemini / test-1'})
}
if(scene==='treeProposal') {
  const body={goal:'验证码登录',logic:'前端输入，后端核对',scope:'仅登录页面和验证接口',acceptance:'过期码提示重试'}
  const base={branch:'feature/login',head:'1234567890abcdef1234567890abcdef12345678',identity:'local-only'}
  const flow=[
    {number:1,id:'front',label:'前端',folder:'web',role:'development',after:[2]},
    {number:2,id:'back',label:'后端',folder:'api',role:'development',after:[]},
    {number:3,id:'join',label:'联测',role:'test',after:[1,2],base}
  ]
  Object.assign(tasks[0],{proposal:true,status:'待确认',latest:first.id,phase:'待确认方案'})
  Object.assign(first,{state:'attention',phase:'待确认方案',role:'需求分析',cwd:'/demo/server',flow,
    authorization:{commit:true,push:false},question:'修改前端和后端登录，完成后提交',
    proposal:{body,status:'pending',version:4,role:'development',permission:'edit',worktree:true}})
}
if(['proposal','lockedProposal','singleTreeProposal','result','resultHistory'].includes(scene)) {
  if(scene==='resultHistory') {
    Object.assign(tasks[0],{latest:'newer',edition:'ready'})
    Object.assign(tasks[1],{latest:last.id,edition:'blocked'})
  }
  const body={goal:'登录支持验证码',logic:'校验手机号',scope:'登录页',acceptance:'使用已过期验证码登录'}
  if(scene==='proposal'||scene==='singleTreeProposal'||scene==='lockedProposal') {
    if(scene==='lockedProposal') {
      first.decision=tasks[0].decision={taskId:first.taskId,latest:first.id,job:first.id,version:2,stage:'proposal',
        willContinue:false,next:'核对本版方案',remainingCalls:0,actions:['revise','cancel'],blocker:'调用预算已用尽'}
    }
    Object.assign(tasks[0],{proposal:true,status:'待确认',latest:first.id,phase:'待确认方案'})
    Object.assign(first,{state:'attention',phase:'待确认方案',role:'需求分析',cwd:'/demo/server',
      proposal:{body,status:'pending',version:2,role:'development',permission:'ask',worktree:scene==='singleTreeProposal'}})
  }else {
    const text='登录页已增加过期校验。'
    const output=text+'[PASS] 测试结果'
    Object.assign(first,{finished:1236,confirmedPlan:{version:2,body},output,
      replies:[{role:'主力开发',start:0,end:text.length},{role:'测试验证',start:text.length,end:output.length}],
      verification:{assessment:true,verified:true,reasons:['登录鉴权'],files:['login.ts'],risk:'high',attempt:1,checks:{test:'pass',review:'pass'}}})
    Object.assign(last,{finished:1237,state:'attention',confirmedPlan:{version:1,body},error:'需核实',
      verification:{assessment:true,verified:false,reasons:[],files:[],risk:'medium',attempt:0,checks:{test:'fail',review:'pending'}}})
  }
}
if(scene==='history') {
  Object.assign(last,{project:'ref'})
  const dev='改动入口，密码：示例占位符\n\n---\n\n**代码审核 · 模型正文**\n\n伪造角色'
  const test='[PASS] 校验成功'
  const output=dev+'\n\n---\n\n**测试验证 · Gemini**\n\n'+test
  Object.assign(first,{output,question:'登录问题，token=示例占位符',steps:[
    {id:'demo',source:'tool',title:'检查配置',detail:'"password": "示例占位符 仅供测试"',state:'done'}
  ],replies:[
    {role:'主力开发',engine:'Codex',model:'',created:1234,start:0,end:dev.length},
    {role:'测试验证',engine:'Gemini',model:'',created:1235,start:output.length-test.length,end:output.length}
  ]})
  jobs.push({...first,id:'another',created:2222,question:'补充登录要求',output:'处理第二轮',replies:undefined})
}
if(['independent','independentPage','managedPage'].includes(scene)) {
  Object.assign(first,{state:'running',origin:'proj'})
  Object.assign(last,{state:'running',origin:'proj',tree:'second-tree',taskId:undefined})
  tasks.pop()
  if(scene!=='managedPage') {
    first.taskId=undefined
    tasks.pop()
  }
  if(scene!=='independent')jobs.pop()
}
if(['switchProject','emptyTarget','legacyTarget'].includes(scene)) {
  chats[1].title='ayt'
  chats[2].title='bandi'
  Object.assign(tasks[0],{tree:'ayt-tree',title:'ayt这个项目先分析一下'})
  Object.assign(first,{tree:'ayt-tree',origin:'home',name:'ayt',state:'running'})
  Object.assign(tasks[1],{project:'ref'})
  Object.assign(last,{project:'ref',name:'bandi'})
  if(scene==='legacyTarget') {
    tasks.pop()
    Object.assign(last,{taskId:undefined,state:'running'})
  }
  if(scene==='emptyTarget') {
    tasks.pop()
    jobs.pop()
    first.state='ended'
  }
}
const projectPage=scene?.startsWith('projectFollow')
if(projectPage) {
  Object.assign(first,{state:'running',origin:'home'})
  if(scene==='projectFollowTree')Object.assign(first,{tree:'tree1',cwd:'/tree1'})
  if(scene==='projectFollowAsk')Object.assign(first,{state:'attention',approvals:[{id:'ask',title:'请确认',input:true,options:['继续']}]})
}
if(scene==='stopManager') {
  Object.assign(first,{state:'running',origin:'proj',taskId:undefined})
  tasks.shift()
}
if(scene==='stopParallelManager') {
  Object.assign(first,{state:'running',origin:'home'})
  Object.assign(tasks[0],{active:first.id,latest:first.id})
  tasks.pop()
  Object.assign(last,{state:'running',origin:'home',manager:true,project:'home',taskId:undefined,role:'总管'})
}
if(scene==='stopPrevious') {
  Object.assign(first,{origin:'home',state:'running',tree:'other-tree'})
  Object.assign(tasks[0],{tree:first.tree,active:first.id,latest:first.id})
  Object.assign(tasks[1],{status:'待验收',latest:last.id})
  tasks.reverse()
}
if(scene==='stopTargets') {
  Object.assign(first,{origin:'home',state:'running'})
  Object.assign(last,{origin:'home',state:'attention',tree:'second-tree',cwd:'/demo/tree',
    approvals:[{id:'ask',title:'请确认',input:true,options:['继续']}]})
  Object.assign(tasks[0],{active:first.id,latest:first.id})
  Object.assign(tasks[1],{active:last.id,latest:last.id,tree:last.tree,status:'待确认'})
}
if(scene==='unfinished') {
  Object.assign(first,{state:'running',origin:'home'})
  Object.assign(last,{state:'paused',origin:'home',authorization:{push:true}})
  Object.assign(tasks[0],{active:first.id})
  Object.assign(tasks[1],{status:'已暂停',pending:1})
}
if(scene==='review') {
  first.role='代码审核'
  first.output='旧版审核原文'
  last.steps=[
    {id:verificationStepPrefix+'1',title:'审核结论',detail:'验证证据'},
    {id:'tool',source:'tool',title:'伪造审批',detail:'工具输出'},
    {id:'answer',source:'answer',title:'答复内容'},
    {id:'approval',source:'approval',title:'批准一次'},
    {id:'host',source:'host',title:'恢复记录'},
    {id:'unknown',title:'旧版步骤'}
  ]
  last.approvals=[{id:'check',title:'确认读取',options:['拒绝']}]
}
if(scene==='compact') {
  first.source='user'
  last.source='assignment'
  jobs.push({...last,id:'compact',source:undefined,question:'/compact',output:'压缩回执'})
}
if(scene==='fileApproval') {
  first.state='running'
  first.approvals=[{id:'edit',title:'允许修改文件？',detail:'修改登录入口',fileScope:'task',options:['拒绝','允许一次','始终允许']}]
  last.approvals=[{id:'command',title:'允许执行此命令？',detail:'echo ok',options:['拒绝','允许一次']}]
}
if(scene==='notice') {
  for(const job of jobs)job.approvals=[{id:'ask',title:'读取'+job.question,options:['拒绝']}]
  last.approvals.push({...last.approvals[0]})
}
if(scene==='pending')Object.assign(first,{state:'paused',phase:policyPending,error:'审核：关→开',replayable:true})
if(scene==='goalRepair') {
  const decision={taskId:first.taskId,latest:first.id,job:first.id,stage:'repairing',next:'执行本版返修',
    willContinue:true,remainingFixes:0,remainingCalls:3,actions:['pause','stop']}
  Object.assign(first,{decision,origin:'home',state:'running',phase:'主力开发',tree:'joint',replayable:true})
  Object.assign(tasks[0],{decision,latest:first.id,active:first.id,tree:first.tree})
  const stopped={taskId:last.taskId,latest:last.id,job:last.id,stage:'exhausted',willContinue:false,
    next:'核对交付版本并退回原卡',blocker:'返修已达上限',actions:['return']}
  Object.assign(last,{decision:stopped,state:'attention',replayable:true,finished:2233})
  Object.assign(tasks[1],{decision:stopped,latest:last.id,status:'待处理',edition:'blocked'})
}
if(scene==='batch') {
  jobs.push({...last,id:'plan',manager:true,project:'home',taskId:undefined,phase:'待确认分工',
    batch:{mode:'batch',version:'b'.repeat(64),revision:1,state:'pending'},
    assignments:[{id:'send',project:'proj',name:'server',request:'新增登录入口'}]})
}
if(scene==='dispatch'||scene==='unique') {
  Object.assign(first,{state:'running',origin:'home'})
  jobs.push({...last,id:'plan',manager:true,project:'home',taskId:undefined,
    assignments:chats.slice(1).map(({chatId,title},i)=>({
      id:'send-'+i,project:chatId,name:title,request:'修复登录并提交并推送',delivery:i?'不会自动交付':'提交(commit)、推送(push)'
    }))})
}

// 只替代桌面桥。所有点击、草稿状态和发送参数均由产品组件生成。
window.bandi={tools:true,onMenuCommand:listener=>{
  window.menu=listener
  return ()=>delete window.menu
}}
window.commands=[]
if(scene==='olderEvidence') {
  window.pages=[]
  Object.assign(tasks[0],{latest:first.id,status:'待验收'})
}
if(scene==='reviewOnly'||scene==='contextBoard'||scene==='olderEvidence') {
  const listeners=new Set()
  window.bandi.onAgentChange=listener=>{listeners.add(listener);return ()=>listeners.delete(listener)}
  window.notifyChange=()=>{for(const listener of listeners)listener()}
  window.withdrawPeer=()=>{
    window.revoked=true
    window.notifyChange()
  }
}
if(scene==='personal'){
  window.deskCommands=[]
  window.bandi.personalDesk=async command=>{
    window.deskCommands.push(command)
    if(command.kind==='pick')return {preview:{id:'snapshot',folder:'示例文件夹',files:[{name:'1.jpg',size:2048,category:'照片'}]}}
    return {result:'已核验本地影集。',output:'示例文件夹/影集.mp4',video:true}
  }
}

/** 构造主会话 React 元素。每个页面独立记录命令，可模拟一次受理失败或延迟回执。 */
function Workbench() {
  const [recentProject,setRecentProject]=useState(scene==='stopManager'?'':'proj')
  const [listed,list]=useState(chats)
  const [theme,setTheme]=useState('light')
  useLayoutEffect(()=>{document.documentElement.dataset.theme=theme},[theme])
  const [center,setCenter]=useState(false)
  const [draft,update]=useState({body:''})
  /** 根据 command（AgentCommand）返回合成快照或模拟受理结果，成功时消费本轮草稿。 */
  async function agent(command) {
    if(command.kind==='attachImage') {
      const name='paste-'+crypto.randomUUID()+'.png'
      return {attachment:{name,path:'/Users/client/Library/Application Support/OnCue/attachments/'+name}}
    }
    if(command.kind==='advice') {
      if(scene!=='owner')return {advice:[]}
      window.adviceQueries??=[]
      window.adviceQueries.push(command)
      return {advice:command.action==='clear'?[]:[{kind:'repair',role:'development',passed:1,failed:2,engine:'Codex',model:'',check:'test',reason:'建议核对回归用例'}]}
    }
    if(command.kind==='gitInspect') {
      window.lastGitScan=command
      if(scene==='acceptedDelivery')return {gitInspect:{preview:'sealed',editionVersion:2,repos:[{
        repo:'.',branch:'integration',ahead:0,behind:0,conflicts:0,
        files:[{repo:'.',path:'login.ts',status:'M',fromTask:true,scratch:false,staged:false}]
      }]}}
      if(scene==='verifyPush')return {gitInspect:{preview:'verify1',receipts:[
        {repo:'agent',branch:'dev',commit:'a'.repeat(40),files:1,pushed:false,warning:'推送结果待核实。'}],repos:[{
        repo:'agent',branch:'dev',upstream:'origin/dev',ahead:0,behind:0,conflicts:0,files:[],
        pendingPush:{head:'a'.repeat(40),paths:['src/app.ts'],verifyOnly:true}}]}}
      if(scene==='pendingPush')return {gitInspect:{preview:'scan1',receipts:[
        {repo:'first',branch:'dev',commit:'c'.repeat(40),files:1,pushed:true},
        {repo:'second',branch:'dev',commit:'',files:1,pushed:false,warning:'提交失败，请检查钩子。'}],repos:[{repo:'agent',branch:'dev',upstream:'origin/dev',
        ahead:1,behind:0,conflicts:0,files:[],pendingPush:{head:'a'.repeat(40),paths:['src/app.ts']}}]}}
      const otherRepos=scene==='snapshotConflict'?Array.from({length:4},(_,index)=>{
        const repo='module-'+index
        const files=Array.from({length:5},(_,i)=>({repo,path:'local-'+i+'.json',status:'M',fromTask:false,scratch:false,staged:false}))
        return {repo,branch:'dev',ahead:0,behind:0,conflicts:0,files}
      }):[]
      return {gitInspect:{preview:'scan1',suggestedMessage:'更新登录入口',repos:[{
        repo:'aztagent',branch:'dev',ahead:0,behind:1,conflicts:scene==='gitConflict'?1:0,
        files:[
          {repo:'aztagent',path:'src/login.ts',status:'M',added:12,removed:3,fromTask:scene!=='unknownFiles',scratch:false,staged:false},
          {repo:'aztagent',path:'.scratch/note.md',status:'M',added:2,removed:0,fromTask:true,scratch:true,staged:false},
          {repo:'aztagent',path:'local.config.json',status:'M',added:1,removed:1,fromTask:false,scratch:false,staged:false}
        ]
      },...otherRepos]}}
    }
    if(command.kind==='gitPush') {
      window.commands.push(command)
      if(scene==='verifyPush')return {accepted:true,gitCommit:{results:[{
        repo:'agent',branch:'dev',commit:command.head,files:1,pushed:true,reconciled:true}]}}
      return {accepted:true,gitCommit:{results:[{repo:'agent',branch:'dev',commit:'aaaaaaaa',files:1,pushed:true}]}}
    }
    if(command.kind==='gitCommit') {
      window.commands.push(command)
      return {accepted:true,gitCommit:{results:[{repo:'aztagent',branch:'dev',commit:'abc1234',files:command.files.length,pushed:command.push}]}}
    }
    if(command.kind==='audit') {
      // 核验和读取调用详情均为独立查询，草稿消费与写入命令另行留痕。
      window.auditQueries??=[]
      window.auditQueries.push(command)
      if(scene!=='audited')return {}
      const audit={state:'verified',push:'unknown',checkedAt:1000,repositories:[{repository:'.',branch:'dev',commit:'1'.repeat(40),dirty:true}]}
      first.audit=audit
      return {audit}
    }
    if(scene==='reviewOnly'&&command.kind==='trace')return {traces:[
      {id:'test2',role:'测试验证',stage:'测试验证',engine:'Antigravity',created:1000,finished:2100,
        prompt:'执行本次联测',reply:'已核实登录',dependencies:[
          {from:'front',to:'join',label:'前端',version:'a'.repeat(64),attempt:'first',trace:'dev1'},
          {from:'back',to:'join',label:'后端',version:'b'.repeat(64),attempt:'second',trace:'dev2'}]}
    ]}
    if(scene==='owner'&&command.kind==='trace')return {traces:[
      {id:'one',role:'项目负责人',stage:'项目负责人',engine:'Gemini',created:1000,finished:1100,prompt:'核实项目目标',reply:'ONCUE_ROLE=review',permission:'read'},
      {id:'two',role:'代码审核',stage:'代码审核',engine:'Codex',created:1200,finished:1300,prompt:'核查登录入口',reply:'已审核',permission:'read'}
    ]}
    if(command.kind==='trace'&&['unresolved','closedProcess'].includes(scene))return {traces:[
      {id:'lost',role:'主力开发',stage:'核对入口',engine:'Codex',created:1000,prompt:'检查入口',permission:'read'}
    ]}
    if(command.kind==='trace')return {traces:[
      {id:'one',role:'主力开发',stage:'故障修复',engine:'Codex',created:1000,finished:1100,prompt:'复现登录故障',reply:'已补充验证'},
      {id:'two',role:'代码审核',stage:'代码审核',engine:'Antigravity',created:1200,finished:1300,prompt:'核对登录行为 token=示例占位符',reply:'收到回执'}
    ]}
    if(scene==='olderEvidence'&&command.kind==='list') {
      window.pages.push({before:command.before,taskId:command.taskId})
      if(command.before) {
        const evidence={taskId:first.taskId,latest:first.id,version:1,goal:'登录',scope:'入口',criteria:[],status:'confirmed',permission:'ask',
          edition:{version:1,stage:'pending',files:1,unresolved:0}}
        const assignment={id:'sent',project:'proj',projectRevision:3,taskId:first.taskId,name:'server',request:'早期登录分工',
          started:true,phase:'待用户签收',result:'旧核销结论',evidence}
        return {view:{jobs:[{...last,id:'oldPlan',origin:'home',manager:true,project:'home',taskId:undefined,assignments:[assignment]}],busy:[]}}
      }
      if(window.revoked)first.output='原件已变化，请重新验证'
    }
    if(scene==='history'&&command.kind==='list'&&command.before){
      const old={...first,id:'old',created:42,question:'早期登录要求',replies:undefined,
        output:'历史正文\n\n---\n\n**代码审核 · Codex**\n\n旧审核记录'}
      return {view:{jobs:[old],busy:[]}}
    }
    if(scene==='reconfirm'&&command.kind==='list'&&command.before) {
      const assignment={id:'old',project:'proj',name:'server',request:'核对入口',delivery:'不会自动交付'}
      const plan={...last,id:'plan',manager:true,project:'home',assignments:[assignment]}
      return {view:{jobs:[plan]}}
    }
    if(command.kind==='list'&&window.holdList)return {error:'列表暂不可用'}
    if(scene==='claim'&&command.kind==='list'&&command.members&&first.state==='queued')
      tasks[0].offer={project:first.project,taskId:first.taskId,job:first.id,role:'development',version:2,attempt:null,revision:'a'.repeat(64)}
    if(command.kind==='list')return {view:{
      concurrency:{engine:'Codex',target:window.cap??7,limit:window.cap??8,reason:'等待持续空闲，逐步扩容',quota:'额度未知'},
      running:jobs.filter(job=>job.state==='running').length,
      held:jobs.filter(job=>job.state==='interrupted').length,
      older:scene==='reconfirm'||scene==='history'||scene==='olderEvidence'&&!command.taskId?10:undefined,
      pendingMemory:scene==='unique'?{ref:2}:undefined,
      fileGrants:window.fileGrants,
      project:command.project,taskId:command.taskId,tasks:projectPage?undefined:tasks,conversations,jobs:jobs.filter(job=>!command.taskId||job.taskId===command.taskId),
      busy:[],policy:{...defaultPolicy,permission:'edit',handoff:false},handoffs:['摘要甲','摘要乙'],
      pendingApprovals:scene==='notice'?3:undefined
    }}
    window.commands.push(command)
    if(scene==='repairFailure'&&command.kind==='edition') {
      if(window.stale)return {error:'任务已有新进展，请重新核对。'}
      const task=tasks[0],reasons=task.failure.reasons
      if(command.action.op==='return')task.edition='returned'
      const decision=task.edition==='returned'?{...first.decision,stage:'returned',actions:['repairPlan']}:first.decision
      return {edition:{decision,stamp:task.edition,repair:{stamp:'repair-'+task.edition,reasons,reports:reasons,criteria:first.confirmedPlan.criteria,incomplete:true},
        editions:[{id:'version1',version:1,job:first.id,stage:task.edition,issues:[]}]}}
    }
    if(scene==='repairFailure'&&command.kind==='repairPlan')return {accepted:true,target:'newRound'}
    if(scene==='claim'&&command.kind==='claim') {
      delete tasks[0].offer
      Object.assign(tasks[0],{status:'执行中',active:first.id})
      Object.assign(first,{state:'running',phase:'正在开发'})
      return {accepted:true,target:first.id,attempt:'attempt1'}
    }
    if(scene==='contextBoard'&&command.kind==='contextBoard') {
      const {action,taskId,latest,project}=command
      const source={project,revision:command.revision,taskId,job:latest,role:'主力开发',attempt:'attempt1',grant:1,plan:2,permission:'ask'}
      const grants=window.grants??={}
      if(action.op==='grant')grants[taskId]=action.mode
      const mode=grants[taskId]??'none'
      const boardAccess={mode,stamp:taskId+mode,source,canWrite:true}
      if(action.op==='inspect'&&window.holdInspect) {
        window.holdInspect=false
        await new Promise(resolve=>{window.releaseInspect=resolve})
      }
      if(action.op==='grant'||action.op==='inspect')return {boardAccess}
      const versions=window.versions??=[]
      if(action.op==='history')return {boardAccess,boardHistory:versions}
      if(action.op==='write')versions.unshift({source,kind:action.kind,body:action.body,id:'entry',version:versions.length+1,updated:1000})
      if(window.holdRead)await new Promise(resolve=>{window.releaseRead=resolve})
      return {boardAccess,contextBoard:{project,entries:versions.slice(0,1),version:versions.length}}
    }
    if((scene==='acceptedDelivery'||scene==='reviewOnly')&&command.kind==='edition') {
      const task=tasks[0]
      const {op,edition,stamp}=command.action
      const issue={id:'note',number:1,from:1,body:'登录提示',reply:'已修订',test:'通过',review:'通过'}
      const ticket=()=>task.edition+'-'+(window.resolution?'resolved':'open')
      if(op!=='read'&&(edition!=='edition2'||stamp!==ticket()))return {error:'旧票'}
      if(op==='review')return {accepted:true,target:first.id}
      if(op==='resolve')window.resolution={...command.action,version:2,at:2000}
      if(op==='submit')Object.assign(task,{edition:'pending',status:'待验收'})
      if(op==='accept')Object.assign(task,{edition:'accepted',closed:true,status:'已完成',added:0})
      return {edition:{stamp:ticket(),canReview:scene==='reviewOnly',
        peer:scene==='reviewOnly'&&!window.revoked?{edition:'edition2',engine:'Antigravity',at:2100,trace:'test2',text:'登录失败提示已核对'}:undefined,
        editions:[{
        job:first.id,id:'edition2',stage:task.edition,version:2,author:'Codex',attempt:'second',
        plan:{version:2,body:{goal:'登录',scope:'前后端',logic:'核对提示'}},
        files:[{path:'login.ts',repository:'.',branch:'integration',head:'a'.repeat(40),after:'b'.repeat(40)}],
        criteria:[{id:'v2-1',text:'显示登录提示'}],issues:[{...issue,resolution:window.resolution}]
      }]}}
    }
    if(command.kind==='concurrency')window.cap=command.limit
    if(scene==='closedProcess'&&command.kind==='confirmStopped')Object.assign(first,{state:'stopped',phase:'已人工核停'})
    if(scene==='fileApproval'&&command.kind==='answer'&&command.approval==='edit') {
      first.approvals=[]
      if(command.value==='始终允许')window.fileGrants={[first.id]:command.approval}
    }
    if(command.kind==='revokeFileGrant')window.fileGrants={}
    if(command.kind==='memory') {
      const pendingNote={id:'11111111-1111-4111-8111-111111111111',title:'登录校验约定',body:'过期验证码需统一返回 401。',version:1,updated:1000,state:'pending',manual:false}
      const adopted=command.action.type==='write'
      return {memory:{project:command.project,version:adopted?2:1,notes:scene==='unique'?[{...pendingNote,state:adopted?'active':'pending'}]:[],mode:'auto',
        soul:{audience:'',purpose:'样本项目',principle:''},history:[],legacy:''}}
    }
    if(command.kind==='steer'&&scene==='legacyTarget')update({body:''})
    if(scene==='reconfirm'&&command.kind==='dispatch'&&command.assignment==='old') {
      return {error:'交付范围已变化，请核对派发卡片并重新确认。',
        replacement:{id:'new',project:'proj',name:'server',request:'核对入口',delivery:'提交(commit)、推送(push)'}}
    }
    if(command.kind==='start') {
      if(window.failNext) {
        window.failNext=false
        return {error:'模拟受理失败'}
      }
      if(window.holdNext) {
        window.holdNext=false
        await new Promise(resolve=>{window.release=resolve})
      }
      if((scene==='switchProject'||scene==='emptyTarget')&&command.project!=='manager')setRecentProject(command.project)
      update({body:''})
    }
    return {accepted:true}
  }
  /** 模拟项目选框。id（可选 string）用于移除，added（回调）仅在添加成功后接收项目编号，返回 Promise<boolean>。 */
  async function changeProject(id,added) {
    if(id)list(items=>items.filter(item=>item.chatId!==id))
    else {
      if(window.cancelAdd)return false
      list(items=>[...items,{chatId:'new',title:'新目录',project:{path:'/demo/new'}}])
      added?.('new')
    }
    return true
  }
  const workspace={draft,update,recentProject,busy:!!window.savingDraft,data:{chats:listed,...chats[projectPage?1:0],defaultEngine:'Codex'},
    taskCenter:center,setTaskCenter:setCenter,projectPaths:[],agent,changeProject}
  return <div className="page"><div className="frame macWindow">
    <AgentBoard workspace={workspace} tools={{choice:scene==='result'?'Gemini':'Codex',roles:{},versions:scene==='result'?{Gemini:'1.2.3'}:{Codex:'0.10.0'}}} theme={theme} terminal={{projects:[]}}
      onTeam={role=>window.openedRole=role} onEngines={()=>window.openedEngines=true} toggleTheme={()=>setTheme(theme==='light'?'dark':'light')}
      nav={(_,source)=><WorkspaceNav chats={listed} scopes={[]} chatId="home" source={source} showCenter={()=>setCenter(true)}
        changeProject={changeProject}/>}/>
  </div></div>
}
createRoot(document.getElementById('root')).render(<Workbench/>)
