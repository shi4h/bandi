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
if(scene==='removeActive') {
  chats.splice(2)
  tasks.pop()
  jobs.pop()
  first.origin='home'
}
if(scene==='verifying') {
  Object.assign(tasks[0],{active:first.id,role:first.role,engine:first.engine})
  Object.assign(first,{state:'running',phase:'测试验证 · Gemini / test-1'})
}
if(scene==='proposal'||scene==='result') {
  const body={goal:'登录支持验证码',logic:'校验手机号',scope:'登录页',acceptance:'使用已过期验证码登录'}
  if(scene==='proposal') {
    Object.assign(tasks[0],{proposal:true,status:'待确认',latest:first.id,phase:'待确认方案'})
    Object.assign(first,{state:'attention',phase:'待确认方案',role:'需求分析',cwd:'/demo/server',
      proposal:{body,status:'pending',version:2,role:'development',permission:'ask',worktree:false}})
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
  const [recentProject,setRecentProject]=useState('proj')
  const [listed,list]=useState(chats)
  const [theme,setTheme]=useState('light')
  const [center,setCenter]=useState(false)
  const [draft,update]=useState({body:''})
  /** 根据 command（AgentCommand）返回合成快照或模拟受理结果，成功时消费本轮草稿。 */
  async function agent(command) {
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
    if(command.kind==='list')return {view:{
      older:scene==='reconfirm'||scene==='history'?10:undefined,
      pendingMemory:scene==='unique'?{ref:2}:undefined,
      project:command.project,tasks:projectPage?undefined:tasks,jobs:jobs.filter(job=>!command.taskId||job.taskId===command.taskId),
      busy:[],policy:{...defaultPolicy,permission:'edit',handoff:false},handoffs:['摘要甲','摘要乙'],
      pendingApprovals:scene==='notice'?3:undefined
    }}
    window.commands.push(command)
    if(command.kind==='memory')return {memory:{project:command.project,version:1,notes:[],mode:'auto',
      soul:{audience:'',purpose:'样本项目',principle:''},history:[],legacy:''}}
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
  const workspace={draft,update,recentProject,data:{chats:listed,...chats[projectPage?1:0],defaultEngine:'Codex'},
    taskCenter:center,setTaskCenter:setCenter,projectPaths:[],agent,changeProject}
  return <div className="page"><div className="frame macWindow">
    <AgentBoard workspace={workspace} tools={{roles:{},versions:scene==='result'?{Gemini:'mock'}:{}}} theme={theme} terminal={{projects:[]}}
      toggleTheme={()=>setTheme(theme==='light'?'dark':'light')}
      nav={(_,source)=><WorkspaceNav chats={listed} scopes={[]} chatId="home" source={source} showCenter={()=>setCenter(true)}
        changeProject={changeProject}/>}/>
  </div></div>
}
createRoot(document.getElementById('root')).render(<Workbench/>)
