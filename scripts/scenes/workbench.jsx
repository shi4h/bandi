import {createRoot} from 'react-dom/client'
import {useState} from 'react'
import {AgentBoard} from '../../src/AgentBoard'
import {WorkspaceNav} from '../../src/WorkspaceNav'
import {defaultPolicy,verificationStepPrefix} from '../../shared/agent'
import {policyPending} from '../../shared/policy'
import '../../src/theme.css'
import '../../src/workspace.css'

const scene=new URLSearchParams(location.search).get('scene')
const chats=[
  {chatId:'home',title:'主会话'},
  {chatId:'proj',title:'server',project:{path:'/demo/server'}},
  {chatId:'ref',title:scene==='unique'?'client':'server',project:{path:'/other repo · sample/server'}}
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
const projectPage=scene?.startsWith('projectFollow')
if(projectPage) {
  Object.assign(first,{state:'running',origin:'home'})
  if(scene==='projectFollowTree')Object.assign(first,{tree:'tree1',cwd:'/tree1'})
  if(scene==='projectFollowAsk')Object.assign(first,{state:'attention',approvals:[{id:'ask',title:'请确认',input:true,options:['继续']}]})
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
if(scene==='notice') {
  for(const job of jobs)job.approvals=[{id:'ask',title:'读取'+job.question,options:['拒绝']}]
  last.approvals.push({...last.approvals[0]})
}
if(scene==='pending')Object.assign(first,{state:'paused',phase:policyPending,error:'审核：关→开',replayable:true})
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

/** 构造主会话 React 元素。每个页面独立记录命令，可模拟一次受理失败或延迟回执。 */
function Workbench() {
  const [theme,setTheme]=useState('light')
  const [center,setCenter]=useState(false)
  const [draft,update]=useState({body:''})
  /** 根据 command（AgentCommand）返回合成快照或模拟受理结果，成功时消费本轮草稿。 */
  async function agent(command) {
    if(scene==='reconfirm'&&command.kind==='list'&&command.before) {
      const assignment={id:'old',project:'proj',name:'server',request:'核对入口',delivery:'不会自动交付'}
      const plan={...last,id:'plan',manager:true,project:'home',assignments:[assignment]}
      return {view:{jobs:[plan]}}
    }
    if(command.kind==='list')return {view:{
      older:scene==='reconfirm'?10:undefined,
      project:command.project,tasks:projectPage?undefined:tasks,jobs:jobs.filter(job=>!command.taskId||job.taskId===command.taskId),
      busy:[],policy:{...defaultPolicy,permission:'edit',handoff:false},handoffs:['摘要甲','摘要乙'],
      pendingApprovals:scene==='notice'?3:undefined
    }}
    window.commands.push(command)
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
      update({body:''})
    }
    return {accepted:true}
  }
  const workspace={draft,update,recentProject:'proj',data:{chats,...chats[projectPage?1:0],defaultEngine:'Codex'},
    taskCenter:center,setTaskCenter:setCenter,projectPaths:[],agent}
  return <div className="page"><div className="frame macWindow">
    <AgentBoard workspace={workspace} tools={{roles:{},versions:{}}} theme={theme} terminal={{projects:[]}}
      toggleTheme={()=>setTheme(theme==='light'?'dark':'light')}
      nav={(_,source)=><WorkspaceNav chats={chats} scopes={[]} chatId="home" source={source} showCenter={()=>setCenter(true)}/>}/>
  </div></div>
}
createRoot(document.getElementById('root')).render(<Workbench/>)
