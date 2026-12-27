import {useCallback,useEffect,useRef,useState} from 'react'
import type {InboxCommand,InboxFilter,InboxItem,InboxLocation,InboxRef,InboxView} from '../shared/inbox'

export type InboxDesk={
  view?:InboxView,filter:InboxFilter,busy:boolean,error:string,notice?:string,
  filterBy:(filter:InboxFilter)=>void,refresh:()=>void,more:()=>void,locate:(ref:InboxRef)=>void,next:()=>void
}
type Options={enabled:boolean,overview:boolean,open:(location:InboxLocation,ref?:InboxRef)=>void}
const initial:InboxFilter={group:'pending'}
const pageSize=24

/** 只请求本机工作服务。回执及窗口身份不一致时拒绝用旧快照替代当前权限。 */
export async function ask(command:InboxCommand) {
  const requestId=crypto.randomUUID()
  const result=await window.organization?.({op:'inbox',requestId,command})
  if (!result?.inbox||result.requestId!==requestId||result.error) throw Error(result?.error??'OFFLINE')
  return result.inbox
}

/** 返回时按原筛选重读已加载页数。游标中途失效时整批放弃，不能把撤权前的摘要拼在新页前面。 */
async function pages(filter:InboxFilter,size:number) {
  const first=await ask({kind:'list',filter,limit:pageSize})
  const view=first.view
  if (!view) throw Error('OFFLINE')
  while (view.cursor&&view.items.length<size) {
    const {view:next}=await ask({kind:'list',filter,cursor:view.cursor,limit:pageSize})
    if (!next||next.sequence!==view.sequence||next.cursor===view.cursor) throw Error('REVISION_CONFLICT')
    view.items.push(...next.items)
    view.cursor=next.cursor
  }
  return view
}

/** 仅把当前窗口真实可见且未被模态层挡住的原项视为已显示。后台页、滚出列表的行和旧修订均不确认。 */
function shown(item:InboxItem) {
  const {anchor}=item
  // 先前只比对行号，另一个同号项目或旧草案在前台时可能误消新提醒。原卡必须同时匹配作用域与修订。
  const field=anchor&&{plan:'data-inbox-plan',work:'data-work-id',queue:'data-queue-item'}[anchor.kind]
  const point=anchor?.revision===undefined?'':', ['+field+'="'+CSS.escape(anchor.id)+'"]'+
    '[data-inbox-scope="'+CSS.escape(item.scopeId)+'"][data-inbox-revision="'+anchor.revision+'"]'
  const selector='[data-inbox-stamp="'+item.stamp+'"]'+point
  for (const element of document.querySelectorAll<HTMLElement>(selector)) {
    const box=element.getBoundingClientRect()
    // 不能只用 DOM 存在性。关闭的抽屉、被遮挡的原页面和未滚到的位置同样可能还在文档中。
    const x=box.left+box.width/2,y=box.top+Math.min(box.height/2,28)
    if (box.width&&box.height&&element.contains(document.elementFromPoint(x,y))) return true
  }
  return false
}

/** 记录用户已看到的提醒。仅确认当前印记，不删除待办。跨窗事件和滚动合并在一次绘制后检查。 */
function useVisibleNotices(view:InboxView|undefined) {
  const [seen,remember]=useState<Set<string>>(new Set())
  useEffect(()=>{
    if (!view?.notices.length) return
    let frame=0,live=true
    const sent=new Set<string>()
    /** 已显示内容就地更新，不自动弹窗。只有服务收到同一印记才从未读列表移除。 */
    function inspect(){
      frame=0
      if (document.hidden||!document.hasFocus()) return
      const refs=view!.notices.filter(row=>!sent.has(row.stamp)&&shown(row)).map(({key,stamp})=>({key,stamp}))
      if (!refs.length) return
      refs.forEach(({stamp})=>sent.add(stamp))
      void ask({kind:'seen',refs}).then(()=>{
        if (live) remember(new Set(sent))
      }).catch(()=>refs.forEach(({stamp})=>sent.delete(stamp)))
    }
    /** 滚动只检查已载入的可见记录，不能以滚动次数增加待办或触发下一项。 */
    function schedule(){if (!frame) frame=requestAnimationFrame(inspect)}
    schedule()
    // 跨页定位的原卡可能晚于通知列表挂载。只在有未读时合并检查结构变化，不轮询服务或监听输入内容。
    const observer=new MutationObserver(schedule)
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open','data-inbox-revision']})
    window.addEventListener('scroll',schedule,true)
    window.addEventListener('focus',schedule)
    return ()=>{
      live=false
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll',schedule,true)
      window.removeEventListener('focus',schedule)
    }
  },[view])
  return view?.notices.filter(n=>!seen.has(n.stamp))??[]
}

/** 主窗保持筛选与页数。普通聊天和副窗没有总览能力，用户主动点击才定位，异步通知只请求新快照。 */
export function useInbox({enabled,overview,open}:Options) {
  const [filter,choose]=useState<InboxFilter>(initial)
  const [view,display]=useState<InboxView>()
  const [error,fail]=useState('')
  const [loading,wait]=useState(false)
  const [opening,lock]=useState(false)
  const [notice,report]=useState('')
  const generation=useRef(0),click=useRef(0),size=useRef(pageSize)
  const after=useRef<InboxRef|undefined>(undefined)
  const notices=useVisibleNotices(view)

  /** 失效时从第一页重新校验一次，避免用户已经滚到末页时永久停在过期游标上。 */
  const load=useCallback(async (active:InboxFilter,background=false)=>{
    if (!enabled) return
    const serial=++generation.current
    if (!background) wait(true)
    try {
      const result=await pages(active,size.current).catch(cause=>{
        if (cause?.message==='REVISION_CONFLICT'&&serial===generation.current) return pages(active,size.current)
        throw cause
      })
      if (serial!==generation.current) return
      display(result)
      fail('')
    } catch {
      // 权限或快照不再可证，撤掉旧摘要。失联不改变已有工作，也不把当前计数误显示为零。
      if (serial===generation.current) {display(undefined);fail('无法核实当前待办，请重新连接或刷新。')}
    } finally {if (serial===generation.current) wait(false)}
  },[enabled])

  useEffect(()=>{
    if (!enabled) {display(undefined);return}
    void load(filter)
    // 同一轮多次业务变化合并为一次只读刷新。接到撤权信号后不再从旧视图执行决定。
    let frame=0
    const refresh=()=>{
      if (!frame) frame=requestAnimationFrame(()=>{frame=0;void load(filter,true)})
    }
    const leave=window.onInboxChange?.(refresh)
    window.addEventListener('focus',refresh)
    return ()=>{
      generation.current++
      click.current++
      cancelAnimationFrame(frame)
      leave?.()
      window.removeEventListener('focus',refresh)
    }
  },[filter,enabled,load])

  /** 按原引用或当前筛选重新定位。离开入口后旧应答不再抢回焦点，原任务也不会因定位重复确认。 */
  async function go(command:Extract<InboxCommand,{kind:'next'|'locate'}>){
    if (!enabled||opening) return
    const serial=++click.current
    lock(true)
    report('')
    try {
      const {location}=await ask(command)
      if (!location||serial!==click.current) return
      if (location.state==='live') after.current={key:location.item.key,stamp:location.item.stamp}
      // 无待办时更新空态。旧通知另开只读说明，不把它自动转到另一个有效任务。
      if (location.state==='empty'&&overview) report(location.reason)
      else open(location,command.kind==='locate'?command.ref:undefined)
      void load(filter,true)
    } catch {
      if (serial===click.current) {display(undefined);fail('未能核对原请求，请刷新后再试。')}
    } finally {lock(false)}
  }

  /** 切组或换范围时从头核对，原页的内容、游标和上一项位置不会落入新的筛选。 */
  function filterBy(next:InboxFilter){
    size.current=pageSize
    after.current=undefined
    report('')
    display(undefined)
    choose({...next})
  }
  /** 返回时先撤下旧页并置为核对中。否则先恢复焦点再禁用按钮，键盘会落回窗口而丢失原行。 */
  function enterOverview(){
    display(undefined)
    report('')
    void load(filter)
  }
  const desk:InboxDesk={filter,view,error,notice,busy:loading||opening,filterBy,
    refresh:()=>{report('');void load(filter)},more:()=>{size.current+=pageSize;void load(filter)},
    locate:ref=>void go({kind:'locate',ref}),next:()=>void go({kind:'next',filter:overview?filter:initial,after:after.current})}
  return {desk,notices,opening,enterOverview}
}
