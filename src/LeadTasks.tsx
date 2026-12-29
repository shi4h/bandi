import {Fragment,useEffect,useRef,useState,type MutableRefObject} from 'react'
import {ChevronRight,MessageSquare} from 'lucide-react'
import type {OrgAnswer} from '../shared/org'
import {taskRecipient,type TaskCard,type TaskContact,type TaskDraft,type TaskTarget} from '../shared/leadTasks'
import {DecisionPanel} from './DecisionPanel'
import type {PlanAnswer} from '../shared/plan'
import {ContactPlan,PlanLinks,useHub} from './PlanSpace'
import {TaskDeadline,type DeadlineIntent} from './TaskDeadline'
import {ActionPanel} from './ActionPanel'
import {ReviewPanel} from './DeliveryReviewPanel'
import {stages} from './ReviewPanelEvidence'
import './leadTasks.css'
import {NativeDeliveryPanel} from './NativeDeliveryPanel'

type Intent={op:'taskContact',target:TaskTarget}|{op:'taskDraft',draft:TaskDraft}|DeadlineIntent
type LocalEdits=MutableRefObject<Map<string,TaskDraft>>
type Props={
  cards:TaskCard[],busy:boolean,focusId?:string,initialStepId?:string,initialTarget?:TaskTarget,edits?:LocalEdits
  enter?:(card:TaskCard,target?:TaskTarget)=>void,request?:(intent:Intent)=>Promise<OrgAnswer|undefined>
}
type Open={scopeId:string,contact:TaskContact}
const modes={discuss:'仅讨论',new:'拟独立任务',change:'拟原方案变更'} as const

/** 任务卡和项目详情共用同一种编号缩写，鼠标停留可查看完整值。旧任务的可读编号和请求目标保持原样。 */
export function TaskNumber({id}:{id:string}) {
  return <span title={id}>{/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)?id.slice(0,8):id}</span>
}

/** 草稿和迟到响应都绑定原项目、任务版本与目标角色，同一 Bot 复任不得继承旧任期草稿。 */
function draftKey(scopeId:string,target:TaskTarget) {
  const {taskId,version,role,postId,leadRevision,permission}=target
  return JSON.stringify([scopeId,taskId,version,role,postId,leadRevision,permission])
}

/** 首屏按当前仍需处理的步骤展示状态，详情逐项列出，避免把单项暂停误报为整项停工。 */
function currentStep(card:TaskCard) {
  if(card.queueStatus)return {title:'本版',status:card.queueStatus}
  // 队列中的“已完成”只证明执行已结束。交付阶段在工作卡上须另以用户对具体成果版的决定为准。
  if (card.review) return {title:'交付 v'+card.review.version,status:stages[card.review.stage]}
  return card.steps.find(step=>!['已完成','已撤回'].includes(step.status))??card.steps.at(-1)!
}

/** 从原项目复核步骤在当前窗口查看，不让主会话摘要或已换版的卡片携带可操作的交付核对号。 */
function Delivery({card,busy}:{card:TaskCard,busy:boolean}) {
  const [open,setOpen]=useState(false)
  const {scopeId,taskId,version,review}=card
  if (!window.reviewDelivery) return null
  return <div className="spread">
    <span className={review?'pill':undefined}>{review?'交付 v'+review.version+' · '+stages[review.stage]:'交付前需核对本版测试'}</span>
    <button type="button" className="btn" disabled={busy} onClick={()=>setOpen(true)}>查看交付</button>
    {open&&<ReviewPanel target={{scopeId,taskId,version}} onClose={()=>setOpen(false)}/>}
  </div>
}

/** 已确认分工及原申请人只读。只有原项目步骤可核对操作，工作卡忙时阻止冲突的决定。
 * 进行中的操作曾因不再待批丢失定位版本，保留原步骤和分工版供总览复核，不让旧待办沿用新申请。
 */
function Steps({card,busy}:{card:TaskCard,busy:boolean}) {
  return <div className="taskSteps">
    <div className="small">原提议人　{card.proposer}　·　已确认分工 v{card.version} · 只读</div>
    {card.steps.map(step=><div key={step.id} className="source" data-work-id={step.id}
      data-inbox-scope={card.scopeId} data-inbox-revision={step.approval==='待授权'||step.actionLabel||
        card.review?.stepId===step.id?card.version:undefined}>
      {/* 退回后旧复核回合仍是已完成，不能与新版待测试并列。仅原复核步骤改由下方交付入口显示本版进度。 */}
      <div className="spread"><b className="flex">{step.title}</b>
        {card.review?.stepId!==step.id&&<span className="pill">{step.status}</span>}</div>
      <p>执行者　{step.executor}</p>
      {step.applicant&&<p className="warm">操作申请人　{step.applicant} · {step.approval}</p>}
      {step.reason&&<p className="small">{step.reason}</p>}
      {/* 队列刷新会替换卡片对象，不能按摘要或状态重建弹窗。换项目、任务、步骤或分工版本才撤下原申请。 */}
      {card.leadRevision>0&&step.actionLabel&&<ActionPanel key={JSON.stringify([card.scopeId,card.taskId,step.id,card.version])}
        target={{scopeId:card.scopeId,taskId:card.taskId,stepId:step.id,version:card.version}} label={step.actionLabel} busy={busy}/>}
      {card.reviewStepId===step.id&&<Delivery key={card.version} card={card} busy={busy}/>}
    </div>)}
    {window.bandi?.nativeDelivery&&<div className="spread">
      {/* 状态与单步相同时只保留步骤旁的标识和原因，避免把同一个暂停误读为两处阻塞。 */}
      <span className="small">{card.queueStatus&&!card.steps.some(step=>step.status===card.queueStatus)?
        card.queueStatus:'按本版进度核对成果'}</span>
      <NativeDeliveryPanel key={card.version} scopeId={card.scopeId} taskId={card.taskId} version={card.version} busy={busy}/>
    </div>}
  </div>
}

/** 窄侧栏与项目页使用完全相同的工作卡。点选后按任务号回到原项目，不把其他项目资料放进个人聊天。 */
export function HubTasks({cards,busy,enter}:Required<Pick<Props,'cards'|'busy'|'enter'>>){
  const hub=useHub()
  const [original,view]=useState<PlanAnswer['original']>()
  const sources=new Set(hub?.list.originTasks)
  /** 回看只向主会话取本机原问答。分工、执行和引用操作仍需另行进入原入口。 */
  async function openOriginal(taskId:string){
    if(busy||!hub||hub.busy||!sources.has(taskId))return
    const result=await hub.request({kind:'original',taskId})
    if(result?.original)view(result.original)
  }
  return <section className="detailCard taskList" aria-label="项目任务">
    <h3>已确认任务 · {cards.length}</h3>
    {!cards.length&&<p className="explain">确认分工后，可在这里查看进度、审批操作和接收成果。</p>}
    {cards.map(card=><Fragment key={card.scopeId+card.taskId}><button className="jobLink" disabled={busy}
      data-task-id={card.taskId} data-task-status={currentStep(card).status}
      onClick={()=>enter(card)} title={card.title}>
      <b>{card.scopeName} · {currentStep(card).status}</b><span>{card.title}</span>
      <small>交付人 {card.delivery.name} · v{card.version}</small>
    </button>
      {sources.has(card.taskId)&&<button className="link" disabled={busy||hub?.busy}
        onClick={()=>void openOriginal(card.taskId)}>回看原问答</button>}
    </Fragment>)}
    {original&&<DecisionPanel title="原问答" busy={false} close={()=>view(undefined)}>
      <div className="choices"><p className="small">个人主会话 · {original.engine} · 仅供回看</p>
        <h3>原问题</h3><p className="excerpt">{original.question}</p>
        <h3>原答复</h3><p className="excerpt">{original.answer}</p></div>
    </DecisionPanel>}
  </section>
}

/** 联系只记本机意图。关闭和切换收件人保留各自的未保存文字，不重开任务或改变分工。 */
function Contact({card,contact,busy,edits,request,close}:{
  card:TaskCard,contact:TaskContact,busy:boolean,edits:LocalEdits,request:NonNullable<Props['request']>,close:()=>void
}) {
  const {scopeId}=card
  const {target,name}=contact
  const key=draftKey(scopeId,target)
  const [original,setOriginal]=useState(contact)
  // 保存时若已有更新，保留本文供复制和比较，不能套用对方最新修订直接覆盖。
  const [draft,setDraft]=useState<TaskDraft>(()=>edits.current.get(key)??{
    target,body:contact.body,revision:contact.revision,mode:contact.mode})
  const [error,setError]=useState('')
  const conflict=draft.revision!==original.revision
  const dirty=conflict||draft.body!==original.body||draft.mode!==original.mode
  /** 编辑只改当前目标的文字和用途。完全还原时释放本窗口未保存标记。 */
  function edit(patch:Partial<Pick<TaskDraft,'body'|'mode'>>) {
    const next={...draft,...patch}
    if (!conflict && next.body===original.body && next.mode===original.mode) edits.current.delete(key)
    else edits.current.set(key,next)
    setDraft(next)
  }
  /** 需要用户主动放弃本地冲突稿后，才能按重新核对的版本继续编辑。 */
  function reset() {
    edits.current.delete(key)
    setDraft({target,body:original.body,mode:original.mode,revision:original.revision})
    setError('')
  }
  /** 服务重新核验原角色和版本。只有同一目标的确切回执才能清除本窗口未保存标记。 */
  async function save() {
    const saved=(await request({op:'taskDraft',draft}))?.contact
    if (!saved || draftKey(scopeId,saved.target)!==key || saved.revision!==draft.revision+1 ||
        saved.body!==draft.body || saved.mode!==draft.mode) {
      setError('没有核实保存结果，请关闭后重新核对。')
      return
    }
    // 迟到回执不能丢弃更新的本地编辑。保存没有对应的模型调用或排队动作。
    if (edits.current.get(key)!==draft) return
    edits.current.delete(key)
    setOriginal(saved)
    setDraft({...draft,revision:saved.revision})
    setError('')
  }
  const role=target.role==='lead'?'项目负责人':'交付人'
  return <DecisionPanel title="联系任务成员" busy={busy} error={error} close={close}>
    <div className="choices">
      <p className="small">{card.scopeName} · <TaskNumber id={card.taskId}/> · 方案 v{target.version}</p>
      <h3>{card.title} · {currentStep(card).status}</h3>
      <p>收件人　<b>{name}</b> · {card.leadRevision>0&&card.lead?.postId===card.delivery.postId?'项目负责人兼交付人':role}</p>
      <div className="row taskModes" role="group" aria-label="联系目的">
        {(Object.keys(modes) as TaskDraft['mode'][]).map(mode=><button className="btn" key={mode} disabled={busy}
          aria-pressed={draft.mode===mode} onClick={()=>edit({mode})}>{modes[mode]}</button>)}
      </div>
      <textarea aria-label="任务联系草稿" placeholder="写下想和这位成员核对的内容…" rows={4} maxLength={8000}
        disabled={busy} value={draft.body} onChange={event=>edit({body:event.target.value})}/>
      {conflict&&<div className="warm">已有更新的版本，你的输入仍在上方。
        <p className="excerpt">{modes[original.mode]} · {original.body}</p>
        <button className="link" onClick={reset}>放弃本地编辑，使用已保存版</button></div>}
      <p className="explain">仅保存本地草稿，不会发送、派发或恢复步骤。</p>
    </div>
    <div className="spread"><small role="status">{dirty?'尚未保存':original.revision?'草稿已保存':'未发送'}</small>
      {/* 联系草稿先按原任务和目标保存，只有该份已核对的文字可以由用户另行转成方案。 */}
      <div className="row taskContactActions">
        <ContactPlan card={card} draft={draft} close={close} disabled={busy||dirty||conflict}/>
        <button className="btn primary" disabled={!dirty||conflict||busy} onClick={save}>保存草稿</button>
      </div>
    </div>
  </DecisionPanel>
}

/** 兼任按任职编号判定，重名成员仍分别展示。空缺或失权时保留说明，不尝试替换收件人。 */
function Roles({card,busy,open}:{card:TaskCard,busy:boolean,open:(target:TaskTarget)=>void}) {
  // 个人空间的任期固定为零，没有项目负责人。项目空缺仍需展示“待指定”，不可与个人空间混淆。
  const personal=card.leadRevision===0
  const same=!personal&&card.lead?.postId===card.delivery.postId
  const roles:TaskTarget['role'][]=personal?['delivery']:same?['lead']:['lead','delivery']
  return <div className="taskRoles">{roles.map(role=>{
    const person=card[role]
    const target=taskRecipient(card,role)
    const label=role==='lead'?'项目负责人':'交付人'
    return <div key={role} className="spread">
      <div className="flex"><span className="mute">{same?'项目负责人兼交付人':label}　</span>
        <b>{person?.name??'待指定'}</b>{person&&!target&&' · 已撤任'}</div>
      {target&&<button className="btn" disabled={busy} onClick={()=>open(target)}>
        <MessageSquare/>{same?'联系负责人兼交付人':'联系'+label}</button>}
    </div>
  })}</div>
}

/** 主会话只展示本机摘要，直达后在原项目重验联系方式。窗口收到新卡时不自动重开旧对话。 */
export function LeadTasks({cards,enter,request,focusId,initialStepId,initialTarget,busy,edits}:Props) {
  const local=useRef(new Map<string,TaskDraft>())
  const [opened,setOpened]=useState<Open>()
  const [notice,setNotice]=useState('')
  const initial=useRef(false)
  const focused=useRef<HTMLElement>(null)
  /** 主会话只转交显式目标。进入项目后回查同一任职和方案，失效时保留在该任务。 */
  async function open(card:TaskCard,target:TaskTarget) {
    if (enter) return enter(card,target)
    const current=taskRecipient(card,target.role)
    const key=draftKey(card.scopeId,target)
    if (!current||draftKey(card.scopeId,current)!==key) return setNotice('联系人或分工已更新，请重新选择。')
    // 未核实目标时不展示本窗口先前的草稿，避免临时弹层带入旧项目内容。
    const contact=(await request?.({op:'taskContact',target}))?.contact
    if (!contact||draftKey(card.scopeId,contact.target)!==key) return setNotice('无法核实任务收件人，请刷新后重选。')
    setNotice('')
    setOpened({scopeId:card.scopeId,contact})
  }
  // 只在主动进入指定任务时定位。保存和消息到达不应反复抢走焦点。
  useEffect(()=>{
    const card=focused.current
    // 部分宿主滚动会返回异步结果。若当成副作用清理函数，离开任务时 React 会调用非函数，导致主会话空白。
    if (!initialStepId) {
      card?.scrollIntoView({block:'nearest'})
      return
    }
    // 申请只能落在指定任务的原步骤。不能因其过期而把同名步骤或另一份申请带入视野。
    const row=card?.querySelector<HTMLElement>('[data-work-id="'+CSS.escape(initialStepId)+'"]')
    if (!row) return setNotice('原步骤已变化，请返回总览重新核对。')
    row.tabIndex=-1
    row.focus({preventScroll:true})
    row.scrollIntoView({block:'center'})
  },[focusId,initialStepId])
  useEffect(()=>{
    if (initial.current||!initialTarget||busy||!request) return
    const card=cards.find(item=>item.taskId===initialTarget.taskId)
    if (!card) return
    initial.current=true
    void open(card,initialTarget)
  },[busy,initialTarget,cards,request])
  // 详情始终来自有效卡片，不按显示名、标题或最近一项任务猜测。
  const target=opened?.contact.target
  const active=cards.find(item=>item.scopeId===opened?.scopeId&&item.taskId===target?.taskId)
  const recipient=active&&target&&taskRecipient(active,target.role)
  if (!cards.length) return null
  return <div className="leadTasks">
    {notice&&<p className="warm" role="alert">{notice}</p>}
    {cards.map(card=><article key={JSON.stringify([card.scopeId,card.taskId])} className="reviewBox leadTask"
      ref={focusId===card.taskId?focused:undefined} data-task-id={card.taskId}>
      <div className="spread"><div className="flex"><p className="small">{card.scopeName} · <TaskNumber id={card.taskId}/></p>
        <h3>{card.title}</h3></div>
        {enter&&<button className="link row" disabled={busy} onClick={()=>enter(card)}>查看任务<ChevronRight/></button>}
      </div>
      <Roles card={card} busy={busy} open={target=>open(card,target)}/>
      {/* 只有原项目工作卡可编辑当版期限。个人任务与主会话即使误收时间字段，也不能展示或提交。 */}
      {!enter&&request&&card.leadRevision>0&&card.schedule&&
        <TaskDeadline card={card} schedule={card.schedule} busy={busy} request={request}/>}
      {enter?<p className="small">当前步骤　{currentStep(card).title} · {currentStep(card).status}</p>:<Steps card={card} busy={busy}/>}
      {/* 分工和追加都从这张卡的精确任务及版本进入，旧版只能通过历史回看。 */}
      <PlanLinks card={card}/>
    </article>)}
    {request&&active&&opened&&target&&recipient&&draftKey(active.scopeId,target)===draftKey(active.scopeId,recipient)&&
      <Contact key={draftKey(active.scopeId,target)} busy={busy} close={()=>setOpened(undefined)} edits={edits??local}
        card={active} contact={opened.contact} request={request}/>}
  </div>
}
