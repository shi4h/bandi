import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import type {InboxLocation,InboxRef} from '../shared/inbox'
import type {BriefJump,BriefProof} from '../shared/brief'
import type {TaskCard,TaskTarget} from '../shared/leadTasks'
import type {Workspace} from './DecisionPanel'
import {InboxOverlay,type Overlay} from './InboxOverlay'
import {useOrganizationEdits} from './Organization'
import {previousProject,rememberProject,type ProjectPlace} from './organizationLocation'
import {useInbox} from './useInbox'
import {useBrief} from './useBrief'
import {useScopes,WorkspaceNav,type RenderNav} from './WorkspaceNav'

type Route={
  terminal?:boolean;
  scopeId:string,entry?:{card:Pick<TaskCard,'scopeId'|'taskId'>,target?:TaskTarget},
  jump?:Extract<InboxLocation,{state:'live'}>|BriefJump,proof?:BriefProof,restore?:ProjectPlace
}

/** 组装 w（Workspace）导航与页面状态，local（boolean）控制本机任务中心入口，返回工作台视图和操作。 */
export function useWorkbench(w:Workspace,local=false){
  const [org,enter]=useState<Route>()
  const [visit,advance]=useState(0)
  const [overview,show]=useState(false)
  const [briefing,compare]=useState(false)
  const [orgTitle,setOrgTitle]=useState('AI 组织')
  const [panel,display]=useState<Overlay>()
  const enabled=!!window.organization&&!!w.data&&!w.error
  const scopes=useScopes(enabled,!!org)
  const drafts=useOrganizationEdits()
  const connected=useRef(false)
  const home=enabled&&!!window.onInboxChange
  // 简报与原项目回跳期间暂停总览的全范围刷新，否则窗口恢复焦点会隐式查询未选项目。
  const {desk,notices,opening,enterOverview}=useInbox({enabled:home&&!briefing,overview,open:locate})
  const brief=useBrief({enabled:home&&briefing,visible:briefing&&!org,scopes,visit:fromBrief})
  // 过去失联重连只回到个人聊天，原项目也随页面消失。只在首次有效订阅或显式重连后核对一次，
  // 不随同窗聊天切换、草稿保存或后台刷新重开项目。恢复入口绝不携带旧简报、待办凭据和操作弹窗。
  useLayoutEffect(()=>{
    if (!enabled) {connected.current=false;return}
    if (connected.current) return
    connected.current=true
    const restore=previousProject()
    if (restore) project({scopeId:restore.scopeId,restore})
  },[enabled])
  // 原先失联时项目仍占着中栏，所有导航又被禁用，实际无法重连。撤下旧详情后回到原会话的显式重连入口。
  useEffect(()=>{
    if (!w.error) return
    enter(undefined)
    show(false)
    compare(false)
    display(undefined)
  },[w.error])

  /** scopeId 来自服务返回的范围。显式任务、负责人和通知各走自己的通道，不能用名称替代收件人。 */
  function project(route:Route){
    if (!route.proof) leaveBrief()
    display(undefined)
    show(false)
    setOrgTitle('正在核对范围…')
    // 同一目标可能在关闭后再次被明确打开。每次访问独立挂载，避免沿用上次已消费的定位和其他项目的现场。
    advance(n=>n+1)
    enter(route)
  }
  /** 进入或离开简报都不借用主会话历史。进入原项目暂存返回位置，直接去个人聊天或总览则清空本次选择。 */
  function leaveBrief(){
    if (!briefing) return
    brief.close()
    compare(false)
  }
  /** 从总览发起全新选择。返回时只重验原查看，绝不把旧卡片或其余项目的资料交给原任务。 */
  function showBrief(){
    rememberProject()
    display(undefined)
    enter(undefined)
    show(false)
    if (briefing) void brief.resume()
    else compare(true)
  }
  /** 仅交付原项目所需的查看凭据和可选定位。点击项目名称与点击原请求分别处理。 */
  function fromBrief(proof:BriefProof,jump?:BriefJump){
    const {scopeId}=proof
    const taskId=jump?.target.taskId
    project({scopeId,proof,jump,entry:taskId?{card:{scopeId,taskId}}:undefined})
  }
  /** 由用户主动点击后只进入已授权的原现场。旧通知和个人原件在当前列表上方只读查看。 */
  function locate(result:InboxLocation,ref?:InboxRef) {
    if (result.state!=='live') return display({...result,ref})
    const {target:jump,item:{scopeId}}=result
    if (jump.page==='personal'||jump.page==='chat') return display(result)
    const entry=jump.taskId?{card:{scopeId,taskId:jump.taskId}}:undefined
    project({scopeId,jump:result,entry})
  }
  /** 个人对话用已有保存与切换流程。返回同一份草稿不重新打开服务，以免冲掉尚未落盘的输入。 */
  function chat(id?:string) {
    w.setTaskCenter(false)
    rememberProject()
    leaveBrief()
    enter(undefined)
    show(false)
    if (w.data&&id&&w.data.chatId!==id) void w.open(w.data,id)
  }
  /** 重新进入总览沿用原筛选和已读页数。同一入口被再次点击时只更新工作快照。 */
  function showHome(){
    rememberProject()
    leaveBrief()
    display(undefined)
    enter(undefined)
    if (overview) desk.refresh()
    else enterOverview()
    show(true)
  }
  /** 原任务有独立联系目标。点击任务卡不能重解释成打开项目负责人，更不能新建窗口。 */
  function openTask(card:TaskCard,target?:TaskTarget){
    project({scopeId:card.scopeId,entry:{card,target}})
  }
  // 个人草稿自动保存会短暂占用聊天通道，曾吞掉恰好落在这段时间的项目点击。仅更换聊天订阅需要等待保存。
  const nav:RenderNav=(binding,source)=><WorkspaceNav source={source} scopes={binding?.view.scopes??(enabled?scopes:[])}
    changeProject={async id=>{if(await w.changeProject(id,source?.onAdded))chat()}}
    active={binding?.view.scope.id} busy={!!binding?.busy||w.switching||!!w.error||opening}
    lockedChat={w.busy?w.data?.chatId:undefined}
    select={binding?.select??(scopeId=>project({scopeId}))}
    chats={w.data?.chats??[]} chatId={!org&&!overview&&!briefing?w.data?.chatId:undefined} openChat={chat}
    center={w.taskCenter&&!org&&!overview&&!briefing} showCenter={local?id=>{chat(id);w.setQuestions('');w.setTaskCenter(true)}:undefined}
    home={home?desk:undefined} showHome={showHome} overview={overview||briefing&&!org} unread={notices.length}
    reminders={()=>display('notices')} returning={!!org?.jump&&!briefing}
    briefing={briefing} returnBrief={org?.proof?showBrief:undefined}/>
  const overlay=home&&panel?<InboxOverlay panel={panel} desk={desk} notices={notices} close={()=>display(undefined)}/>:null
  // 本地聊天与组织资源标识独立，只允许用户从已授权的组织范围显式打开既有终端页。
  const terminal={projects:window.checkout?scopes.filter(scope=>scope.kind==='project'):[],
    open:(scopeId:string)=>project({scopeId,terminal:true})}
  return {terminal,org,visit,overview,orgTitle,setOrgTitle,nav,overlay,desk,openTask,drafts,back:()=>chat(),
    briefing,brief:brief.desk,showBrief,showHome}
}
