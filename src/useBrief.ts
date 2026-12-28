import {useEffect,useRef,useState} from 'react'
import type {BriefCard,BriefJump,BriefLevel,BriefProof} from '../shared/brief'
import {moveCard,orderCards} from '../shared/briefOrder'
import type {OrgView} from '../shared/org'
import type {BriefDesk} from './briefModel'
import {BriefReader,proofOf,requestBrief} from './briefRequest'

type Options={enabled:boolean,visible:boolean,scopes:OrgView['scopes'],visit:(proof:BriefProof,jump?:BriefJump)=>void}
type State=Pick<BriefDesk,'selected'|'fields'|'cards'|'phase'|'message'|'manual'|'focusId'>
const empty:State={selected:[],fields:[],cards:[],phase:'idle',message:'',manual:false}

/** 从原项目列表恢复同分次序。手调后的行号和网络应答先后均不能影响重新建议。 */
function suggested(state:State) {
  const byId=new Map(state.cards.map(card=>[card.scopeId,card]))
  const rows=state.selected.flatMap(id=>byId.has(id)?[byId.get(id)!]:[])
  return orderCards(rows,state.fields)
}

/** 失效信息只保留统计时点，不复制已撤回项目的字段、名称、计数与跳转引用。 */
function expired(state:State):State {
  const at=state.cards[0]?.at
  const time=at?new Date(at).toLocaleString('zh-CN')+' 的':'当前'
  return {...empty,selected:state.selected,fields:state.fields,phase:'expired',
    message:time+'简报已过期。请刷新以核对任职、权限和工作状态。'}
}

/** 查看状态只在当前主窗存活。原项目暂离时保留本次位置，选择、任职或事实变化后立即移除旧依据。 */
export function useBrief({enabled,visible,scopes,visit}:Options) {
  const [state,set]=useState<State>(empty)
  const active=useRef<BriefReader|undefined>(undefined)
  const operating=useRef(false)
  const opening=useRef(0)
  const projects=scopes.filter(scope=>scope.kind==='project')

  /** 先截断所有迟到应答再释放原查看。页面离开与服务断线共用此路径，下一次打开不预选任何项目。 */
  function release(){
    active.current?.close()
    active.current=undefined
    operating.current=false
  }
  /** 放弃查看和手动位置，保留用户本次明确勾选的部分，不能暗中按新范围查询。 */
  function choose(selected:string[],fields:State['fields']){
    release()
    set({...empty,selected,fields})
  }
  /** 只对发起操作的这一轮生效。未知执行结果必须先由用户刷新核对，不自动重交影响决定。 */
  function invalidate(reader:BriefReader,error?:unknown) {
    if (reader!==active.current) return
    release()
    const offline=error instanceof Error&&!['REVISION_CONFLICT','SCOPE_DENIED'].includes(error.message)
    set(current=>offline?{...expired(current),phase:'error',message:'无法核实本次结果，请重连或刷新后核对。'}:expired(current))
  }
  /** 当前项目各自读取、复核，全部通过后才把同一份依据交给本地排序。明确刷新重置本次手调。 */
  async function generate(selection:State=state,message=''){
    const selected=projects.filter(p=>selection.selected.includes(p.id)).map(p=>p.id)
    const {fields}=selection
    if (!enabled||!selected.length||!fields.length) return choose(selected,fields)
    release()
    const reader=active.current=new BriefReader()
    const pending:State={...empty,selected,fields,phase:'loading'}
    set(pending)
    try {
      const cards=await reader.read(selected,fields)
      if (reader!==active.current) return
      if (!cards) return invalidate(reader)
      set({...pending,phase:'ready',message,cards:orderCards(cards,fields)})
    } catch (error) {invalidate(reader,error)}
  }

  /** 仅返回简报或恢复焦点时重验当前快照，无后台轮询。失效时禁止旧位置和影响弹层在回跳时复现。 */
  async function resume(){
    const reader=active.current
    if (!reader||operating.current||state.phase!=='ready') return
    operating.current=true
    set({...state,phase:'loading'})
    try {
      const valid=await reader.verify(state.cards)
      if (reader!==active.current) return
      if (!valid) return invalidate(reader)
      set(state)
    } catch (error) {invalidate(reader,error)}
    finally {if (reader===active.current) operating.current=false}
  }
  useEffect(()=>{
    if (!enabled) {release();set(empty);return}
    // 旧窗口断线后到父页面卸载前仍可能收到先前的读取结果。立即注销本轮查看，重连时不能重查列出的项目。
    const offline=window.bandi.listen(()=>{
      opening.current++
      release()
      set(empty)
    })
    // 任一无正文变更信号都需要重新核验，不能用其他窗口的工作更新悄悄覆盖本次快照。
    const stop=window.onInboxChange?.(()=>{
      if (active.current) invalidate(active.current)
    })
    return ()=>{offline();stop?.();release()}
  },[enabled])
  useEffect(()=>{
    if (!visible||state.phase!=='ready') return
    const check=()=>void resume()
    window.addEventListener('focus',check)
    return ()=>window.removeEventListener('focus',check)
  },[visible,state])
  // 导航只返回可见项目名。列表不再包含原项目时同时撤下查看引用，不留名称供下一次勾选。
  useEffect(()=>{
    if (!visible) return
    const allowed=state.selected.filter(id=>projects.some(p=>p.id===id))
    if (allowed.length!==state.selected.length) choose(allowed,state.fields)
  },[scopes,visible])

  /** 进入原项目与定位具体请求分开。响应迟到时只有原查看仍有效才可切换主窗，不携带其他项目数据。 */
  async function open(card:BriefCard,request:boolean) {
    const reader=active.current
    if (!reader||operating.current||!state.cards.includes(card)) return
    operating.current=true
    const attempt=++opening.current
    const proof=proofOf(card)
    try {
      const ref=card.item?.ref
      const answer=request&&ref?await requestBrief({kind:'locate',proof,ref}):await requestBrief({kind:'verify',proof})
      // 同次查看只移除一项时其他行共用原读取器。旧定位晚到也不能重装已移除行或跳走。
      if (reader!==active.current||attempt!==opening.current) return
      if (request?!answer.jump:!answer.valid) return invalidate(reader)
      set(current=>({...current,focusId:card.scopeId}))
      visit(proof,answer.jump)
    } catch (error) {if (attempt===opening.current) invalidate(reader,error)}
    finally {if (reader===active.current&&attempt===opening.current) operating.current=false}
  }

  /** 只有明确确认的原任务能改变影响。新事实落库后重新计算本次排序，不把手调位置当成影响选择。 */
  async function impact(card:BriefCard,level:BriefLevel) {
    const reader=active.current,item=card.item
    if (!reader||operating.current||!item?.task||!state.cards.includes(card)) return
    operating.current=true
    set({...state,phase:'loading'})
    try {
      const answer=await requestBrief({kind:'impact',proof:proofOf(card),ref:item.ref,task:item.task,level})
      if (reader!==active.current) return
      if (!answer.valid) return invalidate(reader)
      await generate(state,'已确认原任务的影响，已重新计算建议顺序。')
    } catch (error) {invalidate(reader,error)}
  }

  /** 主动移除时先撤下原卡。余下行重新核验再显示，不能在手调位置里保留已撤权的引用。 */
  async function revoke(scopeId:string) {
    const reader=active.current
    const card=state.cards.find(item=>item.scopeId===scopeId)
    if (!reader||!card) return
    const selected=state.selected.filter(id=>id!==scopeId)
    const next={...empty,selected,fields:state.fields,cards:state.cards.filter(row=>row!==card)}
    // 撤回优先于仍在等待原现场的点击，不要求用户先等定位返回才允许撤权。
    opening.current++
    operating.current=true
    set({...next,phase:'loading'})
    try {
      const result=await requestBrief({kind:'revoke',scopeId,viewId:card.viewId})
      if (reader!==active.current) return
      if (!result.valid||!await reader.verify(next.cards)) return invalidate(reader)
      if (reader!==active.current) return
      if (!selected.length) release()
      set({...next,cards:suggested(next),phase:selected.length?'ready':'idle',message:'已移除本次授权。'})
    } catch (error) {invalidate(reader,error)}
    finally {if (reader===active.current) operating.current=false}
  }

  /** 选项的原顺序来自用户可见导航。相同依据保留原序，勾选顺序不赋予优先级。 */
  function toggleProject(id:string) {
    const next=state.selected.includes(id)?state.selected.filter(value=>value!==id):[...state.selected,id]
    choose(projects.filter(project=>next.includes(project.id)).map(project=>project.id),state.fields)
  }
  const desk:BriefDesk={...state,projects,toggleProject,open,impact,revoke,
    toggleField:field=>choose(state.selected,state.fields.includes(field)?state.fields.filter(f=>f!==field):[...state.fields,field]),
    clear:()=>choose([],[]),generate:()=>void generate(),
    move:(id,delta)=>set({...state,manual:true,focusId:undefined,cards:moveCard(state.cards,id,delta)}),
    restore:()=>set({...state,manual:false,focusId:undefined,cards:suggested(state)})}
  return {desk,resume,close:desk.clear}
}
