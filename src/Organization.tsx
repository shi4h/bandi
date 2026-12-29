import {lazy,Suspense,useEffect,useLayoutEffect,useRef,useState,type MutableRefObject} from 'react'
import {FolderOpen,FolderPlus,PanelRight,Plus,RefreshCw,ShieldCheck,X} from 'lucide-react'
import type {InboxLocation} from '../shared/inbox'
import type {BriefJump,BriefProof} from '../shared/brief'
import {requestBrief} from './briefRequest'
import {projectLeave} from './projectLeave'
import {type RenderNav} from './WorkspaceNav'
import {samePostConfig,type OrgAction,type OrgAnswer,type OrgInput,type OrgView,type Post,type Resource,type Folder as Directory} from '../shared/org'
import type {ToolSettings} from '../shared/local'
import {skills} from '../shared/orgSkills'
import type {WorkView} from '../shared/orgWork'
import type {LeadTerm,LeadReview} from '../shared/lead'
import type {TaskCard,TaskDraft,TaskTarget} from '../shared/leadTasks'
import {LeadTasks,TaskNumber} from './LeadTasks'
import {orgLabel,orgPostLabel} from '../shared/orgLabels'
import {stages} from './ReviewPanelEvidence'
import {PlanSpace,PlanTools,MessagePlan,type Destination} from './PlanSpace'
import {projectRules} from './PlanRuleReview'
import {DecisionPanel} from './DecisionPanel'
import {EngineCheck} from './EngineCheck'
import {OrganizationQuestion} from './OrganizationQuestion'
import {canLocate,defaultContact,projectPlace,rememberProject,type ProjectPlace} from './organizationLocation'
import {useExitDrafts} from './useExitDrafts'
import avatar from './bot.svg'
import './organization.css'

// 只有已获文件能力的项目主窗明确进入文件页才加载终端组件，个人预览和团队页不加载命令行界面。
const CheckoutPage=lazy(()=>import('./CheckoutPage'))

type Intent<T=Exclude<OrgAction,{op:'hub'|'plan'|'queue'|'work'|'scopes'|'inbox'|'brief'|'engineCheck'}>>=T extends OrgAction?Omit<T,'requestId'|'scopeId'|'revision'>:never
type Target=Extract<Intent,{op:'impact'}>['target']
type Panel={kind:'project'|'team'|'public'|'appoint'|'bind'}|{kind:'configure',post:Post}
  |{kind:'remove',target:Target,name:string,reviewId:string,work:WorkView[]}
  |{kind:'withdraw',work:WorkView}
  |{kind:'lead',candidate?:string}|{kind:'history'}
type Entry={card:Pick<TaskCard,'scopeId'|'taskId'>,target?:TaskTarget,stepId?:string}
type Jump=Extract<InboxLocation,{state:'live'}>|BriefJump
type ContactKey={postId:string,termId?:string}
type Comparison={postId:string,name:string,revision:number}
type Desk={view:OrgView,busy:boolean,pending?:Intent['op'],request:(intent:Intent)=>Promise<OrgAnswer|undefined>}
type Form=Desk&{close:()=>void,error:string,edits:LocalEdits,stale:boolean,tools?:ToolSettings}
type Config=Pick<Post,'engine'|'skills'>
type Picks={id:string,alias:string}[]
type Grants={selected:string[],change:(ids:string[])=>void}
type Edit={body:string,override:Post['override'],rule:string,base:string,sourceEngine:Post['override']}
type LocalEdits=MutableRefObject<Map<string,Edit>>

const errors:Record<string,string>={
  SCOPE_DENIED:'任职或访问权已变化，请重新选择范围。',
  REVISION_CONFLICT:'范围已更新或目录重复，请刷新后重新核对。',
  SOURCE_LIMIT:'每个项目最多关联 24 个目录，每个根限 128 个文件夹、4096 个条目、8 层。请改选较小的子目录。',
  INVALID_REQUEST:'请核对名称、能力和勾选内容。',
  SOURCE_CHANGED:'目录或来源已有变化，请重新选择并预览。',
  REQUEST_CONFLICT:'请求与原意图不一致，请先核对记录。'
}

/** 只有 Windows 原生主窗启用直接选仓和新建时的单独授权，Mac 与已有演练仍按它们自己的界面处理。 */
function nativeProject(){
  return !!window.bandi.tools&&!window.bandi.nativeWindowControls
}

/** 项目名、任务和待办保留各自语义。只有明确的创建入口才在完成个人范围核权后打开表单。 */
function useOrganization({entry,initialScope,jump,proof,restore,createProject,drafts}:OrgPage){
  const [view,setView]=useState<OrgView>()
  const [error,setError]=useState('')
  // 扫描大目录可能跨过多帧。记录本次请求类型，供各入口在原位置说明等待原因，不重复发出操作。
  const [pending,setPending]=useState<Intent['op']>()
  const busy=!!pending
  const [panel,setPanel]=useState<Panel>()
  const [contact,setContact]=useState<ContactKey>()
  const [comparison,compare]=useState<Comparison>()
  const [stale,markStale]=useState(false)
  const [task,setTask]=useState(entry)
  const [destination,setDestination]=useState<Destination>()
  const active=useRef('')
  const accessEpoch=useRef(0)
  const entering=useRef<string|undefined>(undefined)
  // 恢复项目后重选同一项目或成员时，旧视图的清理曾晚于新绑定。按进入请求区分两次同名访问。
  const [visit,setVisit]=useState('')
  const leave=useRef<ReturnType<typeof projectLeave>>(undefined)
  useLayoutEffect(()=>{
    if(!window.actionApproval||view?.scope.kind!=='project')return
    const end=projectLeave(view.scope.id,window.actionApproval)
    leave.current=end
    // 退回总览、换页或失联仍要收回旧印记。与主动重选共用一次通知，已经结束的页面不能撤回新印记。
    return ()=>{
      if(leave.current===end)leave.current=undefined
      void end().catch(()=>{})
    }
  },[view?.scope.kind,view?.scope.id,visit])
  // 换任时不改投未完成的消息，立即撤下旧详情。换任确认保留候选供用户复核。
  useLayoutEffect(()=>window.onOrgChange?.((scopeId,keepPlan,revision)=>{
    // 原先只在简报回跳时保护未到达的回执。重连或切换时视图同样为空，仍须撤销在途的旧项目入口。
    if(scopeId!==(entering.current??view?.scope.id??proof?.scopeId)) return
    // 并发换任时，冲突答复可能早于同版广播到达。只保留已取得的最新比较，简报、在途切换和更新的修订仍须撤下。
    if(!proof&&!entering.current&&comparison&&view&&revision!==undefined&&revision<=view.scope.revision)return
    accessEpoch.current++
    // 普通总览直达也携带旧分工和队列。换任或解绑后立即丢弃定位快照，后来的普通进度通知不能恢复旧资料。
    if(proof||!keepPlan) setDestination(undefined)
    markStale(true)
    setPanel(previous=>previous?.kind==='lead'?previous:undefined)
  }),[view?.scope.id,view?.scope.revision,proof,comparison])

  // 本窗刷新索引或调整任职时，队列通知可能先于本次回执。用旧修订立即查工作会把成功提交误报为失权。
  // 仅合并通知，不重放写入。等新视图提交后再按原项目查卡，切换项目及真实撤权均须丢弃挂起的读取。
  const pendingWork=useRef('')
  useLayoutEffect(()=>{
    if (!view||stale) {pendingWork.current='';return}
    const {id:scopeId,revision}=view.scope
    let latest=''
    /** 工作卡只按当前修订读取。刚发出的本人操作与 React 提交有间隔，两道检查避免用旧视图发起查询。 */
    function refreshWork(){
      if (busy||active.current) {pendingWork.current=scopeId;return}
      pendingWork.current=''
      const requestId=crypto.randomUUID()
      latest=requestId
      void window.organization!({op:'work',scopeId,revision,requestId}).then(reply=>{
        if (latest!==requestId) return
        latest=''
        if (active.current) {pendingWork.current=scopeId;return}
        if (reply.requestId!==requestId||!reply.work||!reply.cards) {markStale(true);return}
        // 拉取期间可能已切换项目。旧窗口的队列更新不得挤进新的视图。
        setView(current=>current?.scope.id===scopeId&&current.scope.revision===revision?
          {...current,work:reply.work!,cards:reply.cards!}:current)
      }).catch(()=>{if (latest===requestId) markStale(true)})
    }
    // 刷新失败仍按失效处理；仅本轮已确认的同一项目可以承接通知，不接受离开后返回的旧结果。
    const release=window.onQueueChange?.(refreshWork)
    if (pendingWork.current===scopeId&&!busy) refreshWork()
    else if (pendingWork.current!==scopeId) pendingWork.current=''
    return ()=>{
      // 请求在途又开始本窗操作时保留一次通知；仅下一次同项目有效视图按其当前修订重新读取。
      if (latest) pendingWork.current=scopeId
      latest=''
      release?.()
    }
  },[view?.scope.id,view?.scope.revision,stale,busy])

  /** 只使用刚核权的快照还原位置。恢复联系人不恢复发送意图；未找到明确目标时停在原项目概况。 */
  function locate(next:OrgView,place:ProjectPlace){
    const allowed=canLocate(next,place)
    setView(next)
    markStale(false)
    // 侧栏切换项目也会走恢复。清除之前的联系人、旧任务、简报和比较，防止已失效目标露出上一页内容。
    setContact(undefined)
    setTask(undefined)
    setDestination(undefined)
    setPanel(undefined)
    compare(undefined)
    if (!allowed) setError('原联系人、权限或任务已变化，已返回项目概况。请重新选择。')
    // 现任对话由任期标识绑定。即使同一成员再次任职也不能取回前任草稿或转为成员私聊。
    if (allowed&&place.kind==='lead') setContact(defaultContact(next))
    if (allowed&&place.kind==='member') setContact({postId:place.postId})
    if (allowed&&place.kind==='task') setTask({card:{scopeId:place.scopeId,taskId:place.taskId},stepId:place.stepId})
  }

  /** 仅使用经服务确认的目标重新定位。直接进入任务和成员优先于默认负责人入口。 */
  function receive(next:OrgView,intent:Intent,overview:boolean){
    const switching=intent.op==='select'||next.scope.id!==view?.scope.id||intent.op==='leadChange'
    setView(next)
    setPanel(undefined)
    compare(undefined)
    // 普通设置不能将成员对话变为负责人对话。重新点项目或确认新任后才解析默认收件人。
    if(switching){
      markStale(false)
      if(intent.op!=='open'&&!(intent.op==='visit'&&intent.origin)) setTask(undefined)
      // 离开通知目标后再点同一个项目属于正常进入，不能在新页面自动重开原待办。
      if(intent.op!=='open'&&intent.op!=='visit') setDestination(undefined)
      if(overview||intent.op==='open'&&intent.taskId||intent.op==='visit'&&jump) setContact(undefined)
      else if(intent.op==='select'&&intent.postId) setContact({postId:intent.postId})
      else setContact(defaultContact(next))
    }else if(intent.op==='remove'&&'postId' in intent.target&&intent.target.postId===contact?.postId) setContact(undefined)
  }

  /** 只有服务器返回同一项目最新快照时才允许比较。旧核对号永不传给新预览。 */
  function reject(result:OrgAnswer,intent:Intent){
    if(intent.op==='visit'&&(intent.origin||intent.proof)){
      setError('原请求已变化或不再可见，请返回'+(intent.proof?'简报':'总览')+'核对。')
      setView(undefined)
      return
    }
    setError(errors[result.error!]??'操作未完成，请重新核对选择和本地状态。')
    if(result.error!=='SCOPE_DENIED'&&result.error!=='REVISION_CONFLICT') return
    setPanel(undefined)
    setContact(undefined)
    // 已换任时，保留原选择和版本，撤下旧草稿及任务详情，不替用户再次提交。
    if((intent.op==='leadReview'||intent.op==='leadChange')&&view&&result.view?.scope.id===view.scope.id){
      const name=view.posts.find(row=>row.id===intent.postId)?.name??'原候选'
      compare({postId:intent.postId,name,revision:intent.leadRevision})
      setView(result.view)
      markStale(false)
      setError('')
      return
    }
    // 项目内旧入口失效时留在原项目提示刷新。无范围可证时回到个人空间重选。
    if(view?.scope.kind==='project'&&intent.op!=='open'){
      setView(view)
      markStale(true)
    }else setView(undefined)
  }
  /** 按渲染时核对的范围和版本提交。overview 仅刷新概况，place 仅首次恢复时用于复核原位置。 */
  async function request(intent:Intent,overview=false,place?:ProjectPlace){
    if(active.current||(!view&&intent.op!=='open'&&intent.op!=='visit')) return
    const requestId=crypto.randomUUID()
    const scope=view?.scope
    const epoch=accessEpoch.current
    const action:OrgAction=intent.op==='open'||intent.op==='visit'?{...intent,requestId}:
      {...intent,requestId,scopeId:scope!.id,revision:scope!.revision}
    // 同步占用至响应，避免 React 更新按钮状态前双击重复受理。
    active.current=requestId
    entering.current='targetId' in intent?intent.targetId:undefined
    setPending(intent.op)
    setError('')
    const end=intent.op==='select'?leave.current:undefined
    if(intent.op==='select'){
      // 切换期间立即隐藏原资料。即使 React 合并连续更新，也不能复用上一次的退出函数。
      setVisit(requestId)
      setView(undefined)
    }
    try{
      // 先收回原窗口审批资格，再由服务重新核权。退出中离开页面、发生换任或失联都不能继续进入。
      if(end)await end()
      if(active.current!==requestId)return
      if(entering.current&&epoch!==accessEpoch.current){reject({requestId,error:'SCOPE_DENIED'},intent);return}
      const result=await window.organization!(action)
      if(active.current!==requestId) return
      // 只有权限可证的响应能继续展示详情。权限错误时旧弹窗及所有原范围内容一并撤下。
      if(result.requestId!==requestId) throw Error('OUTCOME_UNKNOWN')
      if(result.error){
        if (place&&result.error==='SCOPE_DENIED') rememberProject()
        reject(result,intent)
        return
      }
      // 若恰好在核权后换任，原先迟到的成功会清除撤权提示。丢弃该次读取，要求主动重选。
      if (entering.current&&epoch!==accessEpoch.current){
        reject({requestId,error:'SCOPE_DENIED'},intent)
        return
      }
      if (place){
        if (result.view?.scope.id!==place.scopeId||result.view.scope.kind!=='project'){
          rememberProject()
          reject({requestId,error:'SCOPE_DENIED'},intent)
          return
        }
        locate(result.view,place)
        return result
      }
      if(intent.op==='visit'&&intent.proof){
        // 跨进程传回原视图的间隙仍可能换任。展示前只重验甲的按次授权，不拉取其他项目或重发定位。
        const valid=await requestBrief({kind:'verify',proof:intent.proof}).then(answer=>answer.valid,()=>false)
        if(active.current!==requestId) return
        if(!valid||epoch!==accessEpoch.current){reject({requestId,error:'SCOPE_DENIED'},intent);return}
      }
      // 页面与原决定必须来自同一份服务应答，不能在界面稍后挂载时按原编号另取一次可能已经变更的内容。
      if(intent.op==='visit'&&intent.origin&&jump)
        setDestination({target:jump.target,plan:result.plan?.model,queue:result.queue?.view})
      if(result.view) receive(result.view,intent,overview)
      return result
    }catch{
      // 失联时回执未知，不能让用户在旧详情上继续决定或重复触发同一操作。
      setError('无法核实本地回执，请重新连接后核对记录。')
      setPanel(undefined)
      setView(undefined)
    }finally{
      if(active.current===requestId){active.current='';entering.current=undefined;setPending(undefined)}
    }
  }
  // 主会话直达指定任务时同时核对范围和任务，不能因目标失效改投当前负责人。
  useEffect(()=>{
    if (restore) void request({op:'visit',targetId:restore.scopeId},false,restore)
    else if (jump) {
      const {key,stamp,scopeId}=jump.item
      // 简报定位额外校验按次授权。即使目标请求还有效，先前查看权也可能已被移除。
      void request({op:'visit',targetId:scopeId,origin:{key,stamp},proof})
    } else if (entry) void request({op:'open',targetId:entry.card.scopeId,taskId:entry.card.taskId})
    else {
      // 从个人对话或总览切回普通项目，重新核对该项目上次打开的位置。建项目、通知和简报各走明确的目标。
      const place=nativeProject()&&initialScope&&!proof&&!createProject?drafts.places.current.get(initialScope):undefined
      void request(initialScope?{op:'visit',targetId:initialScope,proof}:{op:'open'},false,place).then(reply=>{
      // 旧通知、简报和恢复入口不能自动创建项目，更不能沿用另一范围的目录凭据。
        if(createProject&&!proof&&reply?.view?.scope.kind==='personal')setPanel({kind:'project'})
      })
    }
    return ()=>{active.current=''}
  },[])
  /** 仅对当前快照发起影响核对，确认时必须连同服务签发的核对号一起提交。 */
  async function check(target:Target,name:string){
    const result=await request({op:'impact',target})
    if(result?.impact&&result.reviewId) setPanel({kind:'remove',target,name,reviewId:result.reviewId,work:result.impact})
  }
  /** 成员、任务入口失效后刷新只恢复概况，不能把明确目标重新解释成点击项目名。 */
  function refresh(){
    if(view) void request({op:'select',targetId:view.scope.id},!contact?.termId)
  }
  /** 取消创建、关联或移出时同步作废服务内的候选与核对号，避免关闭后旧选择仍然有效。 */
  function close(){
    if(panel&&['project','bind','remove','lead'].includes(panel.kind)) void request({op:'cancel'})
    setPanel(undefined)
    setError('')
  }
  return {view,error,busy,pending,panel,setPanel,contact,setContact,request,check,close,comparison,stale,task,refresh,destination}
}

function Face({post,lead}:{post:Post,lead:boolean}){
  return <span className={'avatar '+(post.name==='资料 Bot'?'':lead?'director':'specialist')}><img src={avatar} alt=""/></span>
}

/** 身份和团队归属不能扩大资料权限，仅显示当前任职可用的目录及其真实位置。 */
function Profile({view,post,task,close}:{view:OrgView,post?:Post,task?:TaskCard,close?:()=>void}){
  // 从主会话直达具体任务时，详情始终对应该任务的当前署名，避免把现任的个人资料误作交付依据。
  if(task) return <><div className="tabs spread"><b className="on">任务详情</b>
    {close&&<button aria-label="关闭详情" onClick={close}><X/></button>}</div>
    <div className="details"><h3>{task.title}</h3>
      {/* 长编号曾撑开窄栏并与原任务卡显示不同。复用同一缩写，全号只按需查看。 */}
      <p className="small">{task.scopeName} · <TaskNumber id={task.taskId}/> · 已确认分工 v{task.version}</p>
      <div className="line"/><div className="pair"><span className="field">原提议人</span>{task.proposer}</div>
      {!!task.leadRevision&&<div className="pair"><span className="field">项目负责人</span>{task.lead?orgPostLabel(task.lead,view.posts):'待指定'}</div>}
      <div className="pair"><span className="field">交付人</span>{orgPostLabel(task.delivery,view.posts)}{!task.delivery.active&&' · 已撤任'}</div>
      <div className="line"/><h3>步骤与申请</h3>
      {/* 退回或重新取证后队列保留上一回合的完成事实。右栏和窄窗详情只在原复核步骤按成果版展示进度。 */}
      {task.steps.map(step=><div className="reference" key={step.id}><b>{step.title}</b> · {task.review?.stepId===step.id?
        'v'+task.review.version+' · '+stages[task.review.stage]:step.status}
        <p className="small">执行者　{step.executor}</p>
        {step.applicant&&<p className="warm">申请人　{step.applicant} · {step.approval}</p>}</div>)}
      <div className="scopeNote"><ShieldCheck/>仅供核对。联系成员不会批准操作、改变交付人或恢复任务。</div>
    </div></>
  const lead=view.posts.find(member=>member.id===view.scope.leadId)
  const current=post??lead
  const folders=current?view.resources.filter(item=>current.resources.includes(item.id)&&item.available):[]
  return <><div className="tabs spread"><b className="on">任职范围</b>
    {close&&<button aria-label="关闭详情" onClick={close}><X/></button>}</div>
    <div className="details">
      <h3>{view.scope.name}</h3>
      {view.scope.kind!=='team'&&<div className="pair"><span className="field">{view.scope.kind==='project'?'项目负责人':'默认总管'}</span>{lead?orgLabel(lead,view.posts):'待指定'}</div>}
      <div className="pair"><span className="field">当前任职</span>{view.posts.length} 名 Bot</div>
      <div className="pair"><span className="field">相关工作</span>{view.work.length} 项</div>
      {current&&<><div className="line"/><div className="row"><Face post={current} lead={current===lead}/>
        <div><b>{orgLabel(current,view.posts)}</b><div className="small">{current.exclusive?'项目专属':'公共 Bot'} · 任职 v{current.permission}</div></div></div>
        <p className="explain">{current.skills.join('、')}</p>
        <div className="pair"><span className="field">默认引擎</span>{current.engine}</div>
        <div className="pair"><span className="field">本地记忆</span>{current.memories.length} 条</div>
        <div className="line"/><h3>已授权目录</h3>
        {folders.length?folders.map(folder=><div className="reference" key={folder.id}>
          <b>{orgLabel(folder,view.resources)}</b><div className="small">{folder.path}</div></div>):<p className="mute">暂无可用目录</p>}</>}
      <div className="scopeNote"><ShieldCheck/>{nativeProject()?
        '只显示本次任职已获授权的目录。查看资料不会启动引擎或执行命令。':
        '此处仅本地预览。原生跨会话记忆关闭，查看资料不启动引擎或执行命令。'}</div>
    </div></>
}

/** 旧编辑存于组织组件，切回主会话就会被卸载。改用窗口自己的草稿容器，仍按任期、任务和权限区分。 */
export function useOrganizationEdits(){
  const taskEdits=useRef(new Map<string,TaskDraft>())
  const edits=useRef(new Map<string,Edit>())
  // 每项目只记已核实的位置编号，页面卸载后仍能返回原联系人。重启只从本机恢复最后一个已核实位置。
  const places=useRef(new Map<string,ProjectPlace>())
  // 隐藏项目的编辑也在本窗口。退出汇总只接收份数，不带任职、任务和未发送正文。
  useExitDrafts('organization',()=>edits.current.size+taskEdits.current.size)
  return {edits,taskEdits,places}
}

/** 任期对话单独核验项目负责人版本；成员直达只绑定普通任职，不复用履职草稿。 */
function address(post:Post,term?:LeadTerm){
  return term?{postId:post.id,termId:term.termId,leadRevision:term.leadRevision}:{postId:post.id}
}

/** 按当前任职重新核对已保存的本地输入。未保存的编辑和新修订均不能复用上次清单。 */
function InputCheck({post,desk,term}:{post:Post,desk:Desk,term?:LeadTerm}){
  const [input,setInput]=useState<OrgInput>()
  const {scope}=desk.view
  /** 本机核对不会触发模型，不能拿项目全部档案冒充该任职可以使用的来源。 */
  async function check(){
    const result=await desk.request({op:'input',...address(post,term)})
    const next=result?.input
    if(next?.scopeId===scope.id&&next.postId===post.id&&next.revision===scope.revision) setInput(next)
  }
  return <><button className="link" disabled={desk.busy} onClick={check}>核对本地输入</button>
    {input&&<DecisionPanel title="本地输入核对" busy={false} close={()=>setInput(undefined)}>
      <div className="choices">
        <b>{scope.name} · {orgLabel(post,desk.view.posts)} · {input.engine}</b>
        <p className="explain">{input.skills.join('、')} · 任职 v{input.permission} · 仅本地预览，不发送</p>
        <p className="msg">{input.draft||'暂无草稿'}</p>
        <div className="line"/><h3>已确认的任职规则 · {input.memories.length}</h3>
        {input.memories.map(rule=><p key={rule.id}>{rule.body}</p>)}
        <div className="line"/><h3>已授权的目录索引 · {input.sources.length}</h3>
        {input.sources.map(item=><div className="source" key={item.id}><b>{orgLabel(item,desk.view.resources)}</b>
          <div className="small">{desk.view.resources.find(row=>row.id===item.id)?.path}</div>
          {item.modules.map(module=><p key={module.path}>{module.sources.join('、')} · {module.version.slice(0,10)}</p>)}
        </div>)}
      </div>
    </DecisionPanel>}
  </>
}

/** 成员草稿按原任职或任期隔离。记忆提议仅留在本窗，独立确认后才写入这个范围，不因保存或提问自动生效。 */
function Contact({member,desk,leave,edits,term}:{member:Post,desk:Desk,leave:()=>void,edits:LocalEdits,term?:LeadTerm}){
  const {busy,request,view}=desk
  // 同一 Bot 再次上任也应从空白开始。任期缺少草稿时禁止取成员私聊作为默认值。
  const post=term?{...member,draft:term.draft??'',override:term.override??''}:member
  const key=term?.termId??post.id
  const initial={body:post.draft,override:post.override,base:post.draft,sourceEngine:post.override,rule:''}
  const [draft,update]=useState<Edit>(()=>edits.current.get(key)??initial)
  const [forget,setForget]=useState('')
  const {body,override,rule}=draft
  const dirty=body!==post.draft||override!==post.override
  const conflict=dirty&&(draft.base!==post.draft||draft.sourceEngine!==post.override)
  // 换范围会卸载输入框。按原对话缓存未提交的编辑，服务已有相同内容时释放。
  useEffect(()=>{
    if(dirty||rule) edits.current.set(key,draft)
    else edits.current.delete(key)
  },[edits,key,draft,dirty,rule])
  /** 仅在保存成功后更新比较依据，已保存的新值必须经用户核对后再覆盖。 */
  async function save(){
    if((await request({op:'draft',body,override,...address(post,term)}))?.view)
      update({...draft,base:body,sourceEngine:override})
  }
  /** 用户按下确认才提交最终文本，失败时保留编辑内容供核对。 */
  async function remember(){
    if((await request({op:'remember',postId:post.id,body:rule}))?.view) update({...draft,rule:''})
  }
  const folders=view.resources.filter(resource=>resource.available&&post.resources.includes(resource.id))
  return <section className="reviewBox" aria-label={term?'项目负责人对话':'成员对话'}>
    <div className="spread"><h3>{orgLabel(post,view.posts)} · {view.scope.name}</h3>
      <button className="link" disabled={busy} onClick={leave}>返回成员</button></div>
    {view.scope.kind==='project'&&<div className="small">
      {term?'项目负责人对话 · 任期 v'+term.leadRevision:'成员对话'} · 可见资料 {folders.length} 份目录索引
      {term&&!body&&<div className="orgChoices row">
        <button className="btn" disabled={busy} onClick={()=>update({...draft,body:'看看进展，目前还有哪些问题？'})}>看看进展</button>
        <button className="btn" disabled={busy} onClick={()=>update({...draft,body:'讨论新需求，先明确目标和范围。'})}>讨论新需求</button>
        仅填写草稿
      </div>}
    </div>}
    {conflict&&<div className="warning">已保存的草稿有更新，请核对后决定。
      <p>{post.draft} · {post.override||post.engine}</p>
      <div className="row"><button className="btn" onClick={()=>update({...initial,rule})}>采用已保存稿</button>
        <button className="btn" onClick={()=>update({...initial,body,override,rule})}>保留我的编辑</button></div>
    </div>}
    <div className="compose">
      <textarea aria-label="消息草稿" disabled={busy} maxLength={8000} value={body}
        placeholder="在这个范围内写下消息，仅保存到本机…" onChange={event=>update({...draft,body:event.target.value})}/>
      <div className="spread">
        <select aria-label="本次引擎" value={override} disabled={busy} onChange={event=>update({...draft,override:event.target.value as Post['override']})}>
          <option value="">默认 · {post.engine}</option><option>Codex</option><option>Antigravity</option></select>
        <div className="row"><small role="status">{desk.pending==='draft'?'保存中…':dirty?'尚未保存':'已同步'}</small>
          {!dirty&&<InputCheck key={view.scope.revision} post={post} desk={desk} term={term}/>}
          <button className="btn primary" disabled={busy||!dirty||conflict} onClick={save}>保存草稿</button></div>
      </div>
    </div>
    {!dirty&&view.scope.kind!=='personal'&&window.bandi.organizationQuestion&&
      <OrganizationQuestion key={view.scope.revision} post={post} scope={view.scope} term={term}
        request={window.bandi.organizationQuestion} busy={busy}/>}
    {body.trim()&&!conflict&&<MessagePlan postId={post.id} leadRevision={term?.leadRevision} body={body}/>}
    <div className="line"/><b>任职规则与记忆</b><p className="explain">仅对{view.scope.name}的{orgLabel(post,view.posts)}生效。
      {nativeProject()?'确认前可编辑或取消。撤销后不再用于新请求，已发出的内容不会被收回。':
        window.bandi.organizationQuestion?'默认留在本机。只有本次勾选并确认发送的规则才会交给模型。':'不会交给模型。'}</p>
    {post.memories.map(item=><div className="orgStep spread" key={item.id}><span className="flex">{item.body}</span>
      {item.id===forget?<><button className="link" onClick={()=>setForget('')}>保留</button>
        <button className="btn" disabled={busy} onClick={()=>request({op:'forget',postId:post.id,memoryId:item.id})}>确认撤销记忆</button></>:
        <button className="link" onClick={()=>setForget(item.id)}>撤销记忆</button>}
    </div>)}
    {nativeProject()&&!rule&&!!body.trim()&&body.trim().length<=500&&<button className="link" disabled={busy}
      onClick={()=>update({...draft,rule:body.trim()})}>用本次草稿提议记忆</button>}
    <div className="row orgGrantRow"><input type="text" aria-label="规则内容" value={rule} maxLength={500} disabled={busy}
      placeholder="希望在本次任职保留的规则" onChange={event=>update({...draft,rule:event.target.value})}/>
      {nativeProject()&&rule&&<button className="link" disabled={busy} onClick={()=>update({...draft,rule:''})}>取消提议</button>}
      <button className="btn" disabled={busy||!rule.trim()} onClick={remember}>确认记忆</button></div>
  </section>
}

/** 返回可追溯的模块档案。只按本项来源定位，未知栈、未知仓库及失效状态不补猜。 */
function IndexSummary({resource}:{resource:Resource}){
  if(nativeProject()&&resource.needsRefresh)return <p className="warm">目录内容已变化，刷新索引后可用于新的分工。正在测试或复核时请先等当前操作结束。</p>
  // 索引变化不等于根已移动。原提示只建议重选，会让同名重建的旧位置再次撞上重复绑定。
  if(!resource.available) return <p className="warm">目录已变化或不可访问。请先刷新索引。若目录已移动，请解除旧关联，再关联新位置。</p>
  return <>
    {resource.modules.map(module=><div className="reference" key={module.path}>
      <b>{module.name}</b> · {module.stack.length===1&&module.stack[0]==='未知'?'技术栈未识别':module.stack.join('、')} · {module.repository==='未知'?'未识别仓库':module.repository}
      <div className="small">来源　{module.sources.join('、')||(module.path==='.'?'根目录':module.path)} · {new Date(module.updatedAt).toLocaleString()} · {module.version.slice(0,10)}</div>
    </div>)}
    <div className="small">已跳过密钥、依赖、构建产物与链接。{resource.excluded.join('、')}</div>
  </>
}

/** 目录关联与任职访问权各自勾选，不根据同名目录、公共身份或项目负责人角色推定任何权限。 */
function GrantChoice({item,grants,resources}:{item:Pick<Resource,'id'|'path'|'name'|'available'>,grants:Grants,resources?:Resource[]}){
  const {selected,change}=grants
  return <label className="orgPick row">
    <input type="checkbox" aria-label={'授权访问 '+item.path} checked={selected.includes(item.id)} disabled={!item.available}
      onChange={event=>change(event.target.checked?[...selected,item.id]:selected.filter(id=>id!==item.id))}/>
    <span>允许本次任职访问「{resources?orgLabel(item,resources):item.name}」{!item.available&&' · 不可用'}<span className="small">{item.path}</span></span>
  </label>
}

/** 候选来自原生选择器。选仓可跨父目录，勾选变化立即作废上次预览和授权，提交只带已核对的编号与别名。 */
function DirectoryPicker({desk,selection,change,grants}:{desk:Desk,selection:Picks,change:(list:Picks,ready:boolean)=>void,grants?:Grants}){
  const [list,setList]=useState<Directory[]>()
  const [ids,setIds]=useState<string[]>([])
  const [preview,setPreview]=useState<Resource[]>([])
  // 已关联的同一路径只有先解绑才能重选。不同目录即使名称相同也可勾选，最终仍由服务核实实际位置。
  // Windows 选择框可能返回盘符或文件夹的不同大小写，页面按宿主语义标出已关联项，提交时仍由服务复核。
  const location=(path:string)=>nativeProject()?path.toLowerCase():path
  const bound=new Set(desk.view.resources.map(resource=>location(resource.path)))
  const remaining=24-desk.view.resources.length
  /** 重新选择或取消会使原编号失效。直接选择的项可先勾选等待预览，父目录模式不自动选择任何子项。 */
  async function pick(direct=false){
    toggle([])
    setList(undefined)
    const reply=await desk.request(direct?{op:'pick',direct:true}:{op:'pick'})
    if(!reply?.candidates) return
    setList(reply.candidates)
    if(direct)toggle(reply.candidates.filter(item=>!bound.has(location(item.path))).map(item=>item.id))
  }
  /** 勾选变化后让已核对的候选回到未授权状态。零勾选仍可创建无目录项目，不再沿用原预览。 */
  function toggle(next:string[],changed=false){
    // 以前仅清空页面，取消单项后服务仍留有上一批清单。沿用空预览撤下全部印记，下一次只核对当前选择。
    if (changed&&preview.length) void desk.request({op:'preview',ids:[]})
    setIds(next)
    setPreview([])
    grants?.change([])
    change([],!next.length)
  }
  /** 使用服务确认的目录身份与索引，部分不可用时要求先取消勾选再核对。 */
  async function inspect(){
    // 重新预览失败时不得沿用旧索引，先使提交条件失效。
    toggle(ids)
    const items=(await desk.request({op:'preview',ids}))?.preview
    if(!items) return
    setPreview(items)
    // 超长名称不能被截断成与另一仓相同的别名。原路径保留在预览内，提交前让用户自行命名。
    change(items.map(item=>({id:item.id,alias:item.name.length<=60?item.name:''})),items.length===ids.length&&items.every(item=>item.available))
  }
  return <div className="orgFolders">
    <div className="spread orgPickerActions">
      {nativeProject()&&<button className="btn" onClick={()=>pick(true)}><FolderOpen/>选择项目目录</button>}
      <button className="btn" onClick={()=>pick()}><FolderPlus/>选择父目录</button>
      {list&&<button className="btn" disabled={!ids.length||ids.length>remaining} onClick={inspect}>预览目录</button>}</div>
    <p className="explain">{nativeProject()&&'可直接多选仓库，或从父目录勾选子目录。'}只关联勾选的目录，不移动文件。
      {grants?'预览后可单独勾选负责人可访问的目录。':'Bot 的访问权限需另行配置。'}</p>
    {list&&!list.length&&<p className="warm">未选中可用目录，可重新选择。</p>}
    {list?.map(item=><label className="orgPick row" key={item.id}>
      <input type="checkbox" checked={ids.includes(item.id)} aria-label={item.name}
        disabled={bound.has(location(item.path))||ids.length>=remaining&&!ids.includes(item.id)}
        onChange={e=>toggle(e.target.checked?[...ids,item.id]:ids.filter(id=>id!==item.id),true)}/>
      <span><b>{item.name}</b>{item.overlap&&<span className="warm">　目录重叠，请核对</span>}
        <span className="small">{item.path}</span></span>
      {bound.has(location(item.path))&&<small>此位置已关联</small>}
    </label>)}
    {desk.pending==='preview'?<p className="small" role="status">正在核对目录和建立索引…</p>:
      ids.length>remaining?<p className="warm">本项目还能关联 {remaining} 个目录，请减少勾选。</p>:
      !!ids.length&&!preview.length&&<p className="warm">请预览选中的 {ids.length} 个目录后再确认。</p>}
    {preview.map(item=><div className="source" key={item.id}>
      <label className="row">目录别名<input type="text" className="flex" maxLength={60} placeholder="请填写 60 字以内的别名" value={selection.find(row=>row.id===item.id)?.alias??''}
        onChange={e=>change(selection.map(row=>row.id===item.id?{id:item.id,alias:e.target.value}:row),preview.every(row=>row.available))}/></label>
      {grants?<GrantChoice item={{...item,name:selection.find(row=>row.id===item.id)?.alias.trim()||item.name}} grants={grants}/>:<small>{item.path}</small>}
      {item.overlap&&<p className="warm">目录重叠。授权上级目录时，其索引也可能包含下级目录。请核对实际位置。</p>}
      <IndexSummary resource={item}/>
    </div>)}
  </div>
}

/** 统一展示任职默认配置。原生工作台新增的开发和测试能力只随该入口显示，不改变已确认的旧分工。 */
function Defaults({value,update}:{value:Config,update:(next:Config)=>void}){
  const choices=nativeProject()?skills:skills.filter(item=>item!=='代码开发'&&item!=='测试验证')
  return <div className="source">
    <b>专业能力</b>
    <div className="row orgChoices">{choices.map(skill=><label key={skill}>
      <input type="checkbox" checked={value.skills.includes(skill)}
        onChange={e=>update({...value,skills:e.target.checked?[...value.skills,skill]:value.skills.filter(entry=>entry!==skill)})}/>{skill}
    </label>)}</div>
    <label>默认引擎<select value={value.engine} aria-label="默认引擎"
      onChange={e=>update({...value,engine:e.target.value as Config['engine']})}>
      <option>Codex</option><option>Antigravity</option>
    </select></label>
  </div>
}

/** 新任职优先建议当前选择。没有适用客户端时保留可编辑配置，明确标注本机仅可保存草稿，绝不隐式派发。 */
function suggestedConfig(create:boolean,tools?:ToolSettings):Config{
  const native=nativeProject()
  const engine=native&&tools?.choice==='Antigravity'?'Antigravity':'Codex'
  return {engine,skills:native&&create?['项目跟进','资料整理','代码开发','代码复核']:[create?'项目跟进':'资料整理']}
}

/** 名称、权限和配置未确认前仅留在页面。切换成员时清空已选授权，防止将旧候选的目录给另一任职。 */
function NewEntry({kind,form}:{kind:'project'|'team'|'public'|'appoint'|'bind',form:Form}){
  const {view,busy,request}=form
  const create=kind==='project'
  const member=create||kind==='appoint'
  const exclusive=create||view.scope.kind==='project'
  const candidates=view.bots.filter(bot=>create||!view.posts.some(post=>post.botId===bot.id))
  const [name,setName]=useState('')
  const [customName,setBotName]=useState<string>()
  const botName=customName??(nativeProject()&&create&&name.trim()?name.trim().slice(0,54)+'负责人':'')
  const [botId,setBotId]=useState(candidates[0]?.id??'')
  const [local,setLocal]=useState(create||(!candidates.length&&exclusive))
  const [config,setConfig]=useState<Config>(()=>suggestedConfig(create,form.tools))
  const [selection,setSelection]=useState<Picks>([])
  const [ready,setReady]=useState(true)
  const [selected,change]=useState<string[]>([])
  const grants=nativeProject()&&member?{selected,change}:undefined
  // 未创建的名称和目录选择只留在本窗，直接关窗时须提醒。确认退出不能替用户创建项目或授权。
  useExitDrafts('decision',()=>Number(!!(name||botName||selection.length||selected.length||!ready)))
  // 每类操作只提交对应字段，防止从公共身份切回专属身份时误带另一 Bot 的编号。
  const title={team:'新建团队',public:'新建公共 Bot',project:'新建项目',appoint:'添加任职',bind:'关联目录'}[kind]
  const confirm={team:'确认创建团队',public:'确认创建公共 Bot',project:'创建并进入',appoint:'确认任职',bind:'确认关联'}[kind]
  const field={project:'项目名称',public:'公共 Bot 名称',team:'团队名称',appoint:'',bind:''}[kind]
  // 创建预览跟随最后一次选择；改用公共 Bot 时，专属名称只留在表单里，不创建第二个身份。
  const selectedBot=candidates.find(item=>item.id===botId)
  const leadName=local?botName.trim():selectedBot&&orgLabel(selectedBot,view.bots)
  const invalid=!!field&&!name.trim()||member&&(!config.skills.length||!(local?botName.trim():botId))
    ||!ready||selection.some(item=>!item.alias.trim())||kind==='bind'&&!selection.length
  /** 本机每个授权号来自已预览候选或本次有效绑定，不上传路径。零目录或未勾选时仅确认任职。 */
  function submit(){
    if(kind==='public'||kind==='team') return request({op:kind,name})
    if(kind==='bind') return request({op:kind,selection})
    const identity={...(local?{botName}:{botId}),...(grants&&selected.length?{grants:selected}:{})}
    return request(create?{op:'project',name,selection,...identity,...config}:{op:'appoint',...identity,...config})
  }
  return <DecisionPanel title={title} busy={busy} close={form.close} error={form.error}>
    <div className="choices">
      <b>{create?'这个项目先找谁？':view.scope.name}</b>
      {create&&<p className="explain">首位 Bot 兼任项目负责人，之后可以再添加成员。</p>}
      {kind==='public'&&<p className="explain">公共身份可以复用。加入团队或项目时需分别确认任职。</p>}
      <fieldset disabled={busy}>
        {field&&<label className="orgField">{field}<input type="text" maxLength={60} value={name} aria-label={field} onChange={e=>setName(e.target.value)}/></label>}
        {member&&<>
          {exclusive&&<div className="row orgChoices">
            <label><input type="radio" name="identity" checked={local} onChange={()=>{change([]);setLocal(true)}}/>创建专属 Bot</label>
            <label><input type="radio" name="identity" checked={!local} disabled={!candidates.length} onChange={()=>{change([]);setLocal(false)}}/>选用公共 Bot</label>
          </div>}
          {local?<label className="orgField">专属 Bot 名称<input type="text" aria-label="专属 Bot 名称" maxLength={60} value={botName} onChange={e=>setBotName(e.target.value)}/></label>:
            candidates.length?<label>公共 Bot<select aria-label="公共 Bot" value={botId} onChange={e=>{change([]);setBotId(e.target.value)}}>
              {candidates.map(bot=><option key={bot.id} value={bot.id}>{orgLabel(bot,view.bots)}</option>)}</select></label>:
            <p className="warm">没有可添加的公共 Bot，请先在个人空间创建。</p>}
          <Defaults value={config} update={setConfig}/>
          {/* 首次检测尚未结束时允许创建项目。不能误报未安装，也不能让迟到的清单更换用户已选择的任职引擎。 */}
          {nativeProject()&&(!form.tools?.choice||!form.tools.versions[config.engine])&&<p className="warm">
            {form.tools?'本机尚未选定默认客户端或未检测到 '+config.engine+'。':'本机客户端尚未核实。'}
            可先保存任职和草案，执行前请在设置中核实。</p>}
          <p className="explain">{local?'新增一名本项目专属 Bot。':'保留公共身份。'}新增一条任职，不带入其他范围的资料、记忆或权限。</p>
        </>}
        {(create||kind==='bind')&&<DirectoryPicker desk={form} selection={selection} grants={grants} change={(next,valid)=>{setSelection(next);setReady(valid)}}/>}
        {grants&&kind==='appoint'&&!!view.resources.length&&<div className="source"><b>按目录授权</b>
          {view.resources.map(item=><GrantChoice key={item.id} item={item} grants={grants} resources={view.resources}/>)}</div>}
        {/* 索引递归收录子目录，未勾选的下级目录也可能已在授权上级范围内。其他成员另有独立权限。 */}
        {grants&&!!(selection.length||view.resources.length)&&<p className="explain">本次任职仅获所选目录的索引。写入文件和运行命令仍需逐次确认。</p>}
        {grants&&kind==='appoint'&&view.resources.some(item=>item.overlap)&&<p className="warm">目录重叠。即使不单独勾选下级目录，它也可能在上级目录的索引中。</p>}
      </fieldset>
    </div>
    <div className="footer row">
      <div className="flex orgCreateSummary">
        {create&&<><b>首任负责人 · {leadName||'待填写'}</b>
          <div className="small">{local?'新建专属身份':'复用公共身份'} · 新增项目任职 · {config.engine}</div></>}
        <small role="status">{form.pending===kind?'正在核实并保存…':create||kind==='bind'?'已预览 '+selection.length+' 个目录':'仅在本机保存'}
          {grants&&' · 授权 '+selected.length+' 个目录'}</small>
      </div>
      <button className="btn" disabled={busy} onClick={form.close}>取消</button>
      <button className="btn primary" disabled={busy||invalid} onClick={submit}>{confirm}</button>
    </div>
  </DecisionPanel>
}

/** 每项资源独立勾选，使用不可变编号提交。权限收紧可能暂停工作，界面提示用户另行核对。 */
function Configure({post,form}:{post:Post,form:Form}){
  const [config,setConfig]=useState<Config>({engine:post.engine,skills:post.skills})
  const [resources,setResources]=useState(post.resources)
  const reduced=post.resources.some(id=>!resources.includes(id))
  // 只查看配置不应触发权限重签。取消勾选后又还原时既不要求保存，退出也不再误报一份改动。
  const changed=!samePostConfig(post,{...config,resources})
  useExitDrafts('decision',()=>Number(changed))
  return <DecisionPanel title="配置任职" busy={form.busy} close={form.close} error={form.error}>
    <div className="choices"><b>{form.view.scope.name} · {orgLabel(post,form.view.posts)}</b>
      <fieldset disabled={form.busy}>
        <Defaults value={config} update={setConfig}/>
        {!!form.view.resources.length&&<div className="source"><b>授权目录</b>
          {form.view.resources.map(item=><label key={item.id} className="orgPick row">
            <input type="checkbox" aria-label={item.path} checked={resources.includes(item.id)}
              disabled={!item.available&&!resources.includes(item.id)}
              onChange={e=>setResources(e.target.checked?[...resources,item.id]:resources.filter(id=>id!==item.id))}/>
            <span>{orgLabel(item,form.view.resources)}{!item.available&&' · 不可用'}<span className="small">{item.path}</span></span>
          </label>)}
        </div>}
      </fieldset>
      {/* 取消下级目录的独立授权不会从仍保留的上级索引中剔除它，保存前需同时核对两者。 */}
      {form.view.resources.some(item=>item.overlap)&&<p className="warm">目录重叠。下级目录可能仍在上级目录的索引中，请同时核对两处授权。</p>}
      <p className="explain">默认值仅在本范围生效，不修改已派发工作的实际配置。</p>
      {reduced&&<p className="warm">减少访问权限可能暂停依赖该目录的工作。请核对相关步骤，再决定是否保存。</p>}
    </div>
    <div className="footer row"><span className="flex"/><button className="btn" disabled={form.busy} onClick={form.close}>取消</button>
      <button className="btn primary" disabled={form.busy||!config.skills.length||nativeProject()&&!changed}
        onClick={()=>form.request({op:'configure',postId:post.id,...config,resources})}>确认保存</button></div>
  </DecisionPanel>
}

/** 工作状态和原因来自同一份服务回执。预览时不显示撤回入口，防止将拟变更误当成当前状态。 */
function WorkList({rows,withdraw}:{rows:WorkView[],withdraw?:(work:WorkView)=>void}){
  if(!rows.length) return <p className="explain">暂无相关步骤</p>
  return <>{rows.map(row=><div key={row.id} data-work-id={row.id} className="orgStep spread">
    <div className="flex"><b>{row.title}</b>
      {row.reason&&<p className="small">{row.reason}</p>}
      {row.approvalExpired&&<p className="warm">原操作许可失效</p>}</div>
    <span className={'pill'+(row.status==='已暂停'||row.status==='待核实'?' a':'')}>{row.status}</span>
    {withdraw&&row.canWithdraw&&<button className="btn" onClick={()=>withdraw(row)}>撤回</button>}
  </div>)}</>
}

/** 撤任、解绑和撤回都需单独确认。解绑提示对应终端受影响，保留磁盘文件和既有任务的原归属。 */
function Confirmation({panel,form}:{panel:Extract<Panel,{kind:'remove'|'withdraw'}>,form:Form}){
  const removing=panel.kind==='remove'
  const post=removing&&'postId' in panel.target?panel.target.postId:undefined
  const title=!removing?'撤回等待步骤':post?'撤销任职':'解除关联'
  const confirm=!removing?'确认撤回':post?'确认撤销':'确认解绑'
  const scope=form.view.scope
  const identity=form.view.posts.find(row=>row.id===post)
  return <DecisionPanel title={title} busy={form.busy} close={form.close} error={form.error}>
    <div className="choices">
      <b>{scope.name} · {removing?panel.name:panel.work.title}</b>
      {removing?<><p className="explain">{post?
        (identity?.exclusive?'专属身份仍归本项目。':'保留公共身份。')+'原草稿和历史留在原范围。该任职失去后续权限，私聊和记忆不会转交。':
        '只解除项目关联并撤销相关权限，保留磁盘文件和外部记录。'}</p>
        {!post&&(window.fileTrial||nativeProject())&&<p className="warm">如有该目录的手动终端，也将一并结束，请先保存需要的内容。</p>}
        {post===scope.leadId&&<p className="warm">项目负责人将变为待指定，原任务不会自动改派。</p>}
        <h3>确认后受影响的步骤 · {panel.work.length}</h3><WorkList rows={panel.work}/>
        <p className="scopeNote">无关工作继续。未启动的步骤可以撤回，改派需另行确认。已启动的操作请先核实结果。</p>
      </>:<p className="explain">仅撤回这个未启动的步骤，依赖它的后续工作将暂停，相关许可失效。</p>}
    </div>
    <div className="footer row"><span className="flex"/><button className="btn" disabled={form.busy} onClick={form.close}>取消</button>
      <button className="btn primary" disabled={form.busy} onClick={()=>form.request(removing?
        {op:'remove',target:panel.target,reviewId:panel.reviewId}:{op:'withdraw',workId:panel.work.id})}>{confirm}</button></div>
  </DecisionPanel>
}

type Preview={lead:LeadReview,reviewId:string,cards:TaskCard[]}

/** 复核默认联系人变化，任务交付、操作申请和执行状态均取原卡，不从职位推断。 */
function LeadPreview({preview,view}:{preview:Preview,view:OrgView}){
  const {lead,cards}=preview
  // 原任与接任可能同名。预览须保留选项里同一任职的短号，不能把「甲 → 甲」当成没有更换。
  const candidate=orgLabel({name:lead.candidate,id:lead.postId},view.posts)
  const previous=lead.previous&&orgPostLabel({name:lead.previous,postId:lead.previousPostId},view.posts)
  return <div className="reviewBox">
    <h3>改由{candidate}跟进{view.scope.name}</h3>
    <p>{previous??'待指定'} → {candidate} · 任职 v{lead.permission}</p>
    <p className="explain">原任务的交付人保持不变。{lead.previous&&'原负责人保留普通任职。'}不转交原私聊、草稿、记忆或操作许可。</p>
    <h3>已有任务 · {cards.length}</h3>
    {cards.map(card=><div key={card.taskId} className="source">
      <b>{card.title}</b><p>交付人 · {orgPostLabel(card.delivery,view.posts)}</p>
      {card.steps.filter(step=>step.applicant).map(step=><p className="small" key={step.id}>{step.title} · 申请者 {step.applicant}</p>)}
    </div>)}
  </div>
}

/** 只从本项目的有效普通任职选人。候选或视图版本变化后，不能拿旧核对号直接更换负责人。 */
function LeadEditor({form,candidate}:{form:Form,candidate?:string}){
  const {view,busy,stale,request}=form
  const {scope}=view
  const options=view.posts.filter(post=>post.id!==scope.leadId)
  const [postId,choose]=useState(options.find(post=>post.id===candidate)?.id??'')
  const [preview,setPreview]=useState<Preview>()
  const selected=options.find(post=>post.id===postId)
  const title=scope.leadId?'更换负责人':'补任负责人'
  /** 复核时绑定同一项目、候选和版本。签发的核对号只供本次预览使用。 */
  async function review(){
    const {id,leadRevision}=scope
    const result=await request({op:'leadReview',postId,leadRevision})
    if(!result?.lead||!result.reviewId||result.lead.scopeId!==id) return
    if(result.lead.postId===postId&&result.lead.leadRevision===leadRevision)
      setPreview({lead:result.lead,reviewId:result.reviewId,cards:result.cards??[]})
  }
  /** 任职已变化时仍只提交原版本，服务将返回冲突和最新状态，不重发。 */
  function apply(){
    if(!preview||preview.lead.postId!==postId) return
    return request({op:'leadChange',postId,leadRevision:preview.lead.leadRevision,reviewId:preview.reviewId})
  }
  return <DecisionPanel title={title} busy={busy} close={form.close} error={form.error}>
    <div className="choices">
      <b>{scope.name} · 任期 v{scope.leadRevision}</b>
      {stale?<p className="warning">任职已变化。原选择为{selected?orgLabel(selected,view.posts):'未选择'}，需重新核对本项目。</p>:<>
        <p className="explain">现任 · {view.terms[0]?orgPostLabel(view.terms[0],view.posts):'待指定'}</p>
        {candidate&&!options.some(post=>post.id===candidate)&&<p className="warm">
          {candidate===scope.leadId?'原选择已是现任，无需重复确认。':'原候选任职已失效，请重新选择。'}</p>}
        {options.length?<label>候选负责人<select aria-label="候选负责人" disabled={busy} value={postId}
          onChange={event=>{choose(event.target.value);setPreview(undefined)}}>
          <option value="">请选择本项目成员</option>
          {options.map(post=><option key={post.id} value={post.id}>
            {orgLabel(post,view.posts)}
          </option>)}</select></label>:<p className="warm">没有其他在任成员，请先在本项目添加任职。</p>}
        {selected&&<p className="explain">{selected.skills.join('、')} · {selected.engine} · 仅本地预览</p>}
        {preview&&<LeadPreview preview={preview} view={view}/>}
      </>}
    </div>
    <div className="footer row"><span className="flex"/><button className="btn" disabled={busy} onClick={form.close}>取消</button>
      {preview?<button className="btn primary" disabled={busy} onClick={apply}>{scope.leadId?'确认换任':'确认补任'}</button>:
        <button className="btn primary" disabled={busy||!selected} onClick={review}>预览换任</button>}
    </div>
  </DecisionPanel>
}

/** 历史只有原署名与任期。重新取得只读权限后，才一并展示原稿和本窗口尚未提交的编辑。 */
function History({form}:{form:Form}){
  const [selected,select]=useState<LeadTerm>()
  const local=selected&&form.edits.current.get(selected.termId)
  /** 按原任期精确核权，不能根据姓名、同一 Bot 的新任期或本地缓存恢复旧内容。 */
  async function inspect(termId:string){
    select(undefined)
    const item=(await form.request({op:'term',termId}))?.term
    if(item?.readable&&item.scopeId===form.view.scope.id&&item.termId===termId) select(item)
  }
  return <DecisionPanel title="任期历史" busy={form.busy} close={form.close} error={form.error}>
    <div className="choices"><b>{form.view.scope.name}</b>
      <p className="explain">按时间倒序展示。原任职失效后仅保留署名。</p>
      {form.view.terms.map(term=><div key={term.termId} className="source">
        <div className="spread"><div className="flex"><b>{orgPostLabel(term,form.view.posts)} · v{term.leadRevision}</b>
          <div className="small">{new Date(term.startedAt).toLocaleString()} 至 {term.endedAt?new Date(term.endedAt).toLocaleString():'今'}</div></div>
          {term.postId&&<button className="btn" disabled={form.busy||!term.readable}
            aria-label={'查看第'+term.leadRevision+'次任职'} onClick={()=>inspect(term.termId)}>{term.readable?'查看原稿':'任职已失效'}</button>}
        </div>
        {selected?.termId===term.termId&&<div className="orgHistory">
          <b>已保存草稿 · 只读</b><p>{selected.draft||'暂无草稿'}</p>
          {local&&<><b>本窗口未保存的编辑</b><p>{local.body}</p></>}
        </div>}
      </div>)}
    </div>
  </DecisionPanel>
}

/** 组织页的每项决定只有一个模态入口，取消或 Esc 都只关闭当前选择。 */
function Editor({panel,form}:{panel:Panel,form:Form}){
  switch(panel.kind){
    case 'lead':return <LeadEditor form={form} candidate={panel.candidate}/>
    case 'history':return <History form={form}/>
    case 'configure':return <Configure post={panel.post} form={form}/>
    case 'remove':
    case 'withdraw':return <Confirmation panel={panel} form={form}/>
    default:return <NewEntry kind={panel.kind} form={form}/>
  }
}

type Actions={desk:Desk,show:(panel:Panel)=>void,check:(target:Target,name:string)=>void}

/** 项目按真实目录展示，重名加短编号。原生刷新按资源号分开，不把其他仓的旧分工一起更新。 */
function Resources({desk,show,check,browse}:Actions&{browse?:(id:string)=>void}){
  const {view,busy,request}=desk
  const native=nativeProject()
  return <section className="reviewBox">
    <div className="spread"><h3>项目目录 · {view.resources.length}</h3><div className="row">
      {!native&&!!view.resources.length&&<button className="link row" disabled={busy} onClick={()=>request({op:'refresh'})}><RefreshCw/>刷新索引</button>}
      <button className="btn" disabled={busy||view.resources.length>=24} onClick={()=>show({kind:'bind'})}><FolderPlus/>关联目录</button>
    </div></div>
    {!view.resources.length&&<p className="explain">暂无关联目录，仍可管理成员和草稿。</p>}
    {desk.pending==='refresh'&&<p className="small" role="status">正在核对原目录并刷新索引…</p>}
    {view.resources.length>=24&&<p className="explain">已关联 24 个目录。若要换用其他目录，请先解除不再使用的关联。</p>}
    {native&&!!view.resources.length&&<p className="explain">在成员的「配置」中逐个授权。刷新会暂停依赖已变化目录的步骤，需重新核对分工。
      有待测或待复核的写入时，请先等本轮结束。</p>}
    {view.resources.map(item=><div className="source" key={item.id}>
      <div className="spread orgResourceActions"><b className="flex">{orgLabel(item,view.resources)}</b>
        {native&&<button className="link row" disabled={busy} aria-label={'刷新索引 '+item.path}
          onClick={()=>request({op:'refresh',resourceId:item.id})}><RefreshCw/>刷新索引</button>}
        {browse&&<button className="link" disabled={busy||!(item.available||native&&item.needsRefresh)} aria-label={'查看'+orgLabel(item,view.resources)+'的文件'}
          onClick={()=>browse(item.id)}>查看文件</button>}
        <button className="link" aria-label={'解绑'+orgLabel(item,view.resources)} disabled={busy} onClick={()=>check({resourceId:item.id},item.path)}>解除关联</button></div>
      <small>{item.path}</small><IndexSummary resource={item}/>
    </div>)}
  </section>
}

/** 从当前范围挑选任职。查看工作只筛选原列表，联系成员时另向服务重新确认该入口。 */
function Members({desk,show,check,contact,filter}:Actions&{contact:(post:Post)=>void,filter:(post:Post)=>void}){
  const {view,busy}=desk
  const personal=view.scope.kind==='personal'
  return <section className="reviewBox">
    <div className="spread"><h3>当前成员 · {view.posts.length}</h3>
      {!personal&&<button className="btn primary" disabled={busy} onClick={()=>show({kind:'appoint'})}><Plus/>添加任职</button>}</div>
    {!view.posts.length&&<p className="explain">暂无成员，请先添加任职。</p>}
    {view.posts.map(post=>{
      const lead=post.id===view.scope.leadId
      // 同名成员可能分别拥有不同工作目录，联系方式、配置和撤销前的确认都应显示本次选中的任职。
      const name=orgLabel(post,view.posts)
      const role=lead?(personal?'默认总管':'项目负责人'):(post.exclusive?'项目专属':'公共 Bot')
      return <div className="orgStep row" key={post.id}>
        <Face post={post} lead={lead}/><div className="flex"><b>{name}</b> · {role}
          <p className="small">{post.skills.join('、')} · {post.engine}{lead&&post.exclusive&&' · 项目专属'}</p></div>
        <button className="btn" disabled={busy} aria-label={'联系'+name} onClick={()=>contact(post)}>联系</button>
        <button className="btn" disabled={busy} aria-label={'查看'+name+'的相关工作'} onClick={()=>filter(post)}>查看工作</button>
        <button className="btn" disabled={busy} aria-label={'配置'+name} onClick={()=>show({kind:'configure',post})}>配置</button>
        {!personal&&<button className="link" disabled={busy} aria-label={'撤销'+name+'的任职'}
          onClick={()=>check({postId:post.id},name)}>撤销任职</button>}
      </div>
    })}
  </section>
}

/** 个人空间中的公共名单只是身份列表。创建后仍须在目标范围逐个授予任职。 */
function Personal({desk,show}:Pick<Actions,'desk'|'show'>){
  return <><div className="row">
    <button className="btn primary" disabled={desk.busy} onClick={()=>show({kind:'project'})}><FolderPlus/>新建项目</button>
    <button className="btn" disabled={desk.busy} onClick={()=>show({kind:'team'})}><Plus/>新建团队</button>
    <button className="btn" disabled={desk.busy} onClick={()=>show({kind:'public'})}><Plus/>新建公共 Bot</button></div>
    <div className="reviewBox"><h3>公共 Bot</h3>
      <div className="row orgChoices">{desk.view.bots.map(bot=><span className="pill" key={bot.id}>{orgLabel(bot,desk.view.bots)}</span>)}</div>
      <small>公共身份可在项目和团队分别任职。资料 Bot 的个人对话请从个人聊天进入。</small></div>
  </>
}

/** 现任变动只更新项目入口。过期候选必须重新预览，不让旧决定直接切换任职。 */
function LeadBar({desk,show,comparison}:Pick<Actions,'desk'|'show'>&{comparison?:Comparison}){
  const {scope,terms}=desk.view
  const lead=terms[0]
  return <>
    {comparison&&<div role="alert" className="warning spread orgCompare">
      <div className="flex">任职已变化，未提交原决定。<div>原选择 · {comparison.name}（v{comparison.revision}）</div>
        现任 · {orgPostLabel(lead,desk.view.posts)}（v{scope.leadRevision}）</div>
      <button className="btn" disabled={desk.busy} onClick={()=>show({kind:'lead',candidate:comparison.postId})}>重新核对</button>
    </div>}
    <div className="orgLead spread"><div className="flex">
      {scope.leadId?<button className="link" disabled={desk.busy} aria-label="进入负责人对话"
        onClick={()=>desk.request({op:'select',targetId:scope.id})}>项目负责人 · {orgPostLabel(lead,desk.view.posts)} · v{scope.leadRevision}</button>:
        <p className="warm">项目负责人待指定，其他成员仍可独立工作。</p>}
    </div>
      <button className="btn" disabled={desk.busy} onClick={()=>show({kind:'history'})}>任期历史</button>
      <button className={'btn'+(scope.leadId?'':' primary')} disabled={desk.busy} onClick={()=>show({kind:'lead'})}>
        {scope.leadId?'更换负责人':'补任负责人'}</button>
    </div>
  </>
}

type OrgPage={
  back:()=>void,entry?:Entry,initialScope?:string,nav:RenderNav,jump?:Jump,proof?:BriefProof,restore?:ProjectPlace,
  drafts:ReturnType<typeof useOrganizationEdits>,onScope?:(scope:string)=>void,createProject?:boolean,tools?:ToolSettings
}

/** 主窗口按入口切换项目和详情。切换时撤下旧资料，简报回跳不额外取得项目任职的规则。 */
export function Organization(props:OrgPage){
  const {back,nav,proof,drafts,onScope}=props
  const state=useOrganization(props)
  const {taskEdits,edits,places}=drafts
  const {view,busy,request,error,check,panel,setPanel:show,stale}=state
  const stepId=state.destination?.target.page==='work'?state.destination.target.stepId:state.task?.stepId
  // 只在本窗完成核权后记位置。切换中的空白和暂时失联不是主动离开，也不登记旧简报及决定的上下文。
  useLayoutEffect(()=>{
    if (!view||stale) return
    const fromBrief=proof?.scopeId===view.scope.id
    const place=projectPlace(view,{contact:state.contact,taskId:state.task?.card.taskId,stepId,fromBrief})
    // 简报回跳不会覆盖同一项目的普通对话入口，也不持久化临时查看资格、查询内容和审批弹窗。
    if(nativeProject()&&place&&!fromBrief)places.current.set(place.scopeId,place)
    rememberProject(place)
  },[view,stale,state.contact,state.task,stepId,proof,places])
  // 统一标题由已经核准的范围决定。创建项目和换任也在原窗口内更新，不借旧名称推断新归属。
  useLayoutEffect(()=>{
    if(view)onScope?.(view.scope.kind==='personal'?'AI 组织':view.scope.name)
    else onScope?.(error?'AI 组织':'正在核对范围…')
  },[view?.scope.id,error,onScope])
  const [collapsed,setCollapsed]=useState(false)
  // 切换后筛选只保留编号，不能在旧筛选对象中保留其他任职的草稿与规则。
  const [filter,setFilter]=useState<string>()
  const [files,browse]=useState<{scopeId:string,initial?:string}>()
  const drawer=useRef<HTMLDialogElement>(null)
  const work=useRef<HTMLElement>(null)
  // 与个人聊天使用相同的断点。恢复宽屏必须释放模态焦点。
  useEffect(()=>{
    const media=matchMedia('(max-width:1120px)')
    /** 窗口跨越三栏断点时恢复默认详情位置，防止不可见抽屉拦截键盘。 */
    function resize(){drawer.current?.close();setCollapsed(false)}
    media.addEventListener('change',resize)
    return ()=>media.removeEventListener('change',resize)
  },[])
  // 旧项目失权后不能在重新选择或刷新时恢复原文件入口，需回项目明确打开。
  useEffect(()=>{if (stale||!view) browse(undefined)},[stale,view?.scope.id])
  if(!view) return <div className="frame organization">{nav()}<main className="center col flex">
    {error?<><p role="alert">{error}</p>
      <button className="btn" disabled={busy} onClick={()=>request({op:'open'})}>重新选择范围</button>
      <button className="link" onClick={back}>返回个人聊天</button></>:<p role="status">正在核对任职…</p>}
  </main></div>
  // 成员失去任职后不显示旧详情。筛选和草稿均以精确的任职编号定位。
  const desk={view,busy,request,pending:state.pending}
  const {scope}=view
  const current=view.posts.find(post=>post.id===state.contact?.postId)
  const term=state.contact?.termId&&view.terms[0]?.termId===state.contact.termId?view.terms[0]:undefined
  const selected=view.posts.find(post=>post.id===filter)
  const task=state.task?.card.scopeId===scope.id?state.task:undefined
  const focused=task&&view.cards.find(item=>item.taskId===task.card.taskId)
  const title={personal:'AI 组织',project:'项目团队',team:'团队成员'}[scope.kind]
  const rows=selected?view.work.filter(item=>item.postId===selected.id):view.work
  // 原先 Windows 文件页只认演练标识，导致组织项目有多仓档案却打不开。主窗仍须按项目修订和绑定逐项重验。
  const native=nativeProject()
  const canBrowse=(native||!!window.fileTrial)&&!!window.checkout&&scope.kind==='project'&&!stale
  // 文件演练中目录或草稿变化也可能使旧查看失效，不能把每次修订都说成任职变化。
  const staleText=(window.fileTrial||native)&&scope.kind==='project'?'项目已更新，请刷新后重新核对目录和联系人。旧草稿不会转交。':
    '任职已变化，请刷新后重新选择联系人。旧草稿不会转交。'
  /** 沿用同一个三栏断点，窄窗详情必须留在本窗，归还焦点后再处理其他目录。 */
  function toggleDetails(){
    if (matchMedia('(max-width:1120px)').matches) drawer.current?.showModal()
    else setCollapsed(!collapsed)
  }
  const navigation=nav({view,busy,select:targetId=>{
    browse(undefined)
    // 只有明确从侧栏重选项目才复位原位置。点击负责人、成员或原任务按钮不套用缓存。
    const place=native&&!stale?places.current.get(targetId):undefined
    void request({op:'select',targetId},false,place)
  }})
  if (canBrowse&&files?.scopeId===scope.id) return <div className={'frame organization'+(collapsed?' collapsed':'')}>
    {navigation}
    <Suspense fallback={<main className="center" role="status">正在打开文件…</main>}>
      <CheckoutPage key={scope.id} view={view} initial={files.initial} drawer={drawer} details={toggleDetails}
        bind={native?()=>{browse(undefined);show({kind:'bind'})}:undefined} back={()=>browse(undefined)}/>
    </Suspense>
  </div>
  return <div className={'frame organization'+(collapsed?' collapsed':'')}>
    {navigation}
    <main className="chat col">
      <div className="top spread"><div className="row flex"><h2>{title}</h2><span className="tag">{scope.name}</span></div>
        {canBrowse&&<button className="btn" disabled={busy} onClick={()=>browse({scopeId:scope.id})}><FolderOpen/>文件与终端</button>}
        {/* 检测只读当前项目，不走会替换联系人和工作区的通用操作。切换范围、失权或换版时撤下旧弹窗。 */}
        {scope.kind==='project'&&!stale&&<EngineCheck key={scope.id+':'+scope.revision} view={view} busy={busy}/>}
        <button className="row" disabled={stale} aria-label="切换详情" onClick={toggleDetails}><PanelRight/>详情</button></div>
      {(error&&!panel||stale)&&<div className="warning spread" role="alert">{stale?staleText:error}
        <button className="link" disabled={busy} onClick={state.refresh}>刷新</button></div>}
      {/* 简报不提供规则，失效即卸载决定。普通入口只投影本次已核权的项目规则，撤权时仅保留本人文字。 */}
      {!(proof&&stale)&&<PlanSpace key={scope.id} entry={focused?'detail':'project'} scopeId={scope.id} jump={state.destination}
        ruleSource={!proof&&!stale&&!busy?projectRules(scope,view.posts):undefined}
        disabled={busy||stale} changed={()=>void request({op:'sync'})}>
      {!stale&&<section className="feed" key={scope.id}><div className="review">
        {scope.kind==='personal'&&<Personal desk={desk} show={show}/>}
        {scope.kind==='project'&&<LeadBar desk={desk} show={show} comparison={state.comparison}/>}
        {current&&(!state.contact?.termId||term)&&<Contact key={term?.termId??current.id} member={current} term={term}
          desk={desk} edits={edits} leave={()=>state.setContact(undefined)}/>}
        {scope.kind!=='team'&&<PlanTools/>}
        <Members desk={desk} show={show} check={check}
          filter={post=>{setFilter(post.id);work.current?.scrollIntoView({block:'start'})}}
          contact={post=>request({op:'select',targetId:scope.id,postId:post.id})}/>
        {scope.kind!=='team'&&<LeadTasks cards={view.cards} request={request} busy={busy} edits={taskEdits}
          focusId={task?.card.taskId} initialTarget={task?.target}
          initialStepId={stepId}/>}
        {scope.kind==='project'&&<Resources desk={desk} show={show} check={check}
          browse={canBrowse?initial=>browse({scopeId:scope.id,initial}):undefined}/>}
        <section ref={work} className="reviewBox"><div className="spread">
          <h3>{selected&&selected.name+' · '}相关工作 · {rows.length}</h3>
          {selected&&<button className="link" onClick={()=>setFilter(undefined)}>查看全部</button>}</div>
          <WorkList rows={rows} withdraw={row=>show({kind:'withdraw',work:row})}/>
        </section>
      </div></section>}
      </PlanSpace>}
    </main>
    {!stale&&<><aside className="right"><Profile view={view} post={current} task={focused}/></aside>
      <div role="toolbar" aria-orientation="vertical" className="utilRail" aria-label="右侧工具栏">
        <button className={'railBtn'+(!collapsed?' active':'')} title="展开或收起详情" aria-label="右侧工具：切换详情" onClick={toggleDetails}>
          <PanelRight/>
        </button>
        {canBrowse&&<button className="railBtn" title="文件与终端" aria-label="右侧工具：打开文件" disabled={busy}
          onClick={()=>browse({scopeId:scope.id})}><FolderOpen/></button>}
      </div>
      <dialog ref={drawer} aria-label={focused?'任务详情':'任职详情'}>
        <Profile view={view} post={current} task={focused} close={()=>drawer.current?.close()}/></dialog></>}
    {panel&&<Editor panel={panel} form={{...desk,close:state.close,error,edits,stale,tools:props.tools}}/>}
  </div>
}
