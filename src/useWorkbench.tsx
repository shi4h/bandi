import {useEffect,useState} from 'react'
import type {InboxLocation,InboxRef} from '../shared/inbox'
import type {TaskCard,TaskTarget} from '../shared/leadTasks'
import type {Workspace} from './DecisionPanel'
import {InboxOverlay,type Overlay} from './InboxOverlay'
import {useOrganizationEdits} from './Organization'
import {useInbox} from './useInbox'
import {useScopes,WorkspaceNav,type RenderNav} from './WorkspaceNav'

type Route={
  scopeId:string,entry?:{card:Pick<TaskCard,'scopeId'|'taskId'>,target?:TaskTarget},jump?:Extract<InboxLocation,{state:'live'}>
}

/** 当前主窗管理导航和未发草稿。个人编辑器不随项目卸载，切换目的地时仍完整卸载上一个项目的详情。 */
export function useWorkbench(w:Workspace){
  const [org,enter]=useState<Route>()
  const [visit,advance]=useState(0)
  const [overview,show]=useState(false)
  const [orgTitle,setOrgTitle]=useState('AI 组织')
  const [panel,display]=useState<Overlay>()
  const enabled=!!window.organization&&!!w.data&&!w.error
  const scopes=useScopes(enabled,!!org)
  const drafts=useOrganizationEdits()
  const home=enabled&&!!window.onInboxChange
  const {desk,notices,opening,enterOverview}=useInbox({enabled:home,overview,open:locate})
  // 原先失联时项目仍占着中栏，所有导航又被禁用，实际无法重连。撤下旧详情后回到原会话的显式重连入口。
  useEffect(()=>{
    if (!w.error) return
    enter(undefined)
    show(false)
    display(undefined)
  },[w.error])

  /** scopeId 来自服务返回的范围。显式任务、负责人和通知各走自己的通道，不能用名称替代收件人。 */
  function project(route:Route){
    display(undefined)
    show(false)
    setOrgTitle('正在核对范围…')
    // 同一目标可能在关闭后再次被明确打开。每次访问独立挂载，避免沿用上次已消费的定位和其他项目的现场。
    advance(n=>n+1)
    enter(route)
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
    enter(undefined)
    show(false)
    if (w.data&&id&&w.data.chatId!==id) void w.open(w.data,id)
  }
  /** 重新进入总览沿用原筛选和已读页数。同一入口被再次点击时只更新工作快照。 */
  function showHome(){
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
  const nav:RenderNav=binding=><WorkspaceNav scopes={binding?.view.scopes??(enabled?scopes:[])}
    active={binding?.view.scope.id} busy={!!binding?.busy||w.switching||!!w.error||opening}
    lockedChat={w.busy?w.data?.chatId:undefined}
    select={binding?.select??(scopeId=>project({scopeId}))}
    chats={w.data?.chats??[]} chatId={!org&&!overview?w.data?.chatId:undefined} openChat={chat}
    home={home?desk:undefined} showHome={showHome} overview={overview} unread={notices.length}
    reminders={()=>display('notices')} returning={!!org?.jump}/>
  const overlay=home&&panel?<InboxOverlay panel={panel} desk={desk} notices={notices} close={()=>display(undefined)}/>:null
  return {org,visit,overview,orgTitle,setOrgTitle,nav,overlay,desk,openTask,drafts,back:()=>chat()}
}
