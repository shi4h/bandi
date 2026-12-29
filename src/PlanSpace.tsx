import {createContext,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {GitBranch,MessageSquarePlus} from 'lucide-react'
import type {PlanAnswer,PlanCommand,PlanEdit,PlanEntry,PlanList,PlanModel,PlanProgress,PlanTask} from '../shared/plan'
import type {OrganizationQuestionAddress} from '../shared/organizationQuestion'
import type {TaskCard,TaskDraft} from '../shared/leadTasks'
import type {InboxTarget} from '../shared/inbox'
import type {QueueView} from '../shared/queue'
import {DecisionPanel} from './DecisionPanel'
import {PlanEditor} from './PlanEditor'
import type {RuleSource} from './PlanRuleReview'
import {PlanSplit} from './PlanSplit'
import {PlanRequests} from './planRequest'
import {QueuePanel} from './QueuePanel'
import './planSpace.css'

type Request=(cmd:PlanCommand)=>Promise<PlanAnswer|undefined>
type Target=Pick<PlanTask,'scopeId'|'taskId'|'version'>
type Panel={kind:'split',body:string,composer?:boolean,originJob?:string}|{kind:'append',body:string,target?:Target}|{kind:'queue',focusId?:string,view?:QueueView,
  focusTask?:Pick<Target,'scopeId'|'taskId'>}
type Hub={cards:TaskCard[],taskPosition:{current:{chat:string,task:string,offset:number}|undefined},enter:(card:TaskCard)=>void,overview:()=>void}
type Tools={
  hub?:Hub
  converted:string
  list:PlanList,entry:PlanEntry,busy:boolean,submitting:boolean,scopeId?:string,notice:string,error?:string,
  request:Request,show:(panel:Panel)=>void
}
const Desk=createContext<Tools|undefined>(undefined)

/** 只有主会话能用总管输入框打开分工、队列与全局进度；项目页始终保持自己的范围。 */
export function useHub(){
  const desk=useContext(Desk)
  return desk?.entry==='hub'&&desk.hub?{...desk,...desk.hub}:undefined
}
const empty:PlanList={drafts:[],scopes:[],tasks:[]}
const entries={hub:'主会话',project:'项目会话',detail:'任务详情'}
const messages:Record<string,string>={
  SCOPE_DENIED:'范围或任职已失效，请核对原任务和成员。',INVALID_REQUEST:'请核对目标、唯一交付人、输入长度与版本。',
  SOURCE_CHANGED:'原件或权限已变化，请返回原项目核实。未确认分工。',
  OUTCOME_UNKNOWN:'原操作尚未核实，不能按新版本继续。请先核实执行与停止回执。',
  REVISION_CONFLICT:'任务或草案已经变化，请重开并比较最新版。',REQUEST_CONFLICT:'本次请求与原记录不同，请先核对回执。'
}

// 只有本机当前窗口持有这些未发文字。入口、范围、任务和原版本分别定位，不能被其他角色取用。
const pending=new Map<string,string>()

/** 已展开补充在编辑器内核对，收起后仍须提醒本窗保存。只列原入口缓存的份数，不将正文交给退出流程。 */
export function unsavedReplies(){
  return pending.size
}
// 同窗口组件重挂后保留未核实的请求号。回执丢失时重新点同一决定不能再建一批任务。
const requests=new PlanRequests()
/** 未记录文字只能由同入口、同原任务版本的用户继续编辑。 */
function pendingKey(entry:PlanEntry,task:Target) {
  return JSON.stringify([entry,task.scopeId,task.taskId,task.version])
}

/** 二次调整补充时同步原入口的未发草稿。新旧版本、对话与详情不共用文本。 */
function remember(key:string,text:string) {
  if (text) pending.set(key,text)
  else pending.delete(key)
}

/** 三个入口只传明确选中的任务。未选时列出可选项，不默认为列表第一项或最近的任务。 */
function Append({panel,tools,close}:{panel:Extract<Panel,{kind:'append'}>,tools:Tools,close:()=>void}) {
  const {entry,list,request,busy,error}=tools
  const [target,select]=useState(panel.target)
  const task=list.tasks.find(t=>t.taskId===target?.taskId&&t.scopeId===target.scopeId&&t.version===target.version)
  const [body,write]=useState(target?pending.get(pendingKey(entry,target))??panel.body:panel.body)
  const [previous,compare]=useState<string>()
  const [revoked,revoke]=useState(false)
  // 旧目标可能来自任职消息而非用户的新输入。权限变动后不再展示这段正文和交付人，仅保留原任务的本人草稿。
  const scopeId=tools.scopeId??target?.scopeId
  useLayoutEffect(()=>window.onOrgChange?.((id,keepPlan)=>{
    if(id===scopeId&&!keepPlan) revoke(true)
  }),[scopeId])
  /** 跨项目可能出现同一任务号。重号选项连同所属项目定位，不能按列表顺序把补充投到另一项目。 */
  function identity(row:Target) {
    return list.tasks.some(other=>other.taskId===row.taskId&&other.scopeId!==row.scopeId)?
      JSON.stringify([row.scopeId,row.taskId]):row.taskId
  }
  /** 未明确目标的追问只在本次选择时带入。切换到其他候选不复制已编辑的上一份正文。 */
  function choose(value:string) {
    const next=list.tasks.find(row=>identity(row)===value)
    select(next)
    const stored=next?pending.get(pendingKey(entry,next)):undefined
    // 显式选中一条成员消息时，不能让旧草稿静默替代它。两份文字有差异时交由用户选择。
    compare(!target&&panel.body&&stored!==panel.body?stored:undefined)
    write(!target&&panel.body?panel.body:stored??'')
  }
  /** 已选任务后才按入口保存本窗口草稿。确认记录成功后方能清除，关闭不派发。 */
  function edit(text:string) {
    write(text)
    if (!task) return
    remember(pendingKey(entry,task),text)
  }
  if(revoked)return <DecisionPanel title="追加要求" busy={false} close={close}>
    <p className="warm">当前入口需要重新核对，请关闭后重新选择任务。未发回复仍在原入口。</p>
  </DecisionPanel>
  // 版本更新后，背景刷新会被模态框挡住。只有本次提交期间禁止关闭，入口失效仍可保留草稿后退出。
  return <DecisionPanel title="追加要求" busy={tools.submitting} error={error} close={close}>
    <div className="choices">
      <p className="explain">{entries[entry]} · 选择原任务，核对影响后再记录。</p>
      {busy&&!tools.submitting&&<p className="warm">当前入口需要重新核对，可先关闭并刷新。已填文字仍在本入口。</p>}
      <select aria-label="选择原任务" className="planTarget" value={task?identity(task):''} disabled={busy}
        onChange={event=>choose(event.target.value)}>
        <option value="" disabled>请先选择任务</option>
        {list.tasks.map(row=><option key={JSON.stringify([row.scopeId,row.taskId])} value={identity(row)}>
          {scopeName(list,row.scopeId)} · {row.goal} · v{row.version} · {row.taskId.slice(0,8)}
        </option>)}
      </select>
      {task?<p className="explain">交付人　{task.delivery} · 已确认分工 v{task.version}</p>:
        <p className="warm">{target?'原分工已更新，请重新选择。':'尚未指定目标，不会向任何项目提交。'}</p>}
      <textarea aria-label="追加草稿" rows={4} value={body} maxLength={8000} disabled={busy||!task||!!previous}
        placeholder="写下要补充的要求…" onChange={event=>edit(event.target.value)}/>
      {previous&&<div className="source">
        <p className="warm">这个入口已有未发草稿，请选择要保留的内容。</p>
        <p className="excerpt">{previous}</p>
        <div className="row"><button className="btn" onClick={()=>{write(previous);compare(undefined)}}>继续原草稿</button>
          <button className="btn" onClick={()=>{edit(body);compare(undefined)}}>用本条替换草稿</button></div>
      </div>}
    </div>
    <div className="spread"><small>仅本入口保留未发草稿</small>
      <button className="btn primary" disabled={busy||!task||!body.trim()||!!previous} onClick={()=>task&&request({
        kind:'append',entry,scopeId:task.scopeId,taskId:task.taskId,baseVersion:task.version,body
      })}>选择影响步骤</button></div>
  </DecisionPanel>
}

/** 项目入口只展示当前项目。主会话汇总摘要也不能根据重名目标替用户决定。 */
function scopeName(list:PlanList,id:string) {
  const item=list.scopes.find(s=>s.id===id)
  if (!item) return '范围已变更'
  return list.scopes.some(s=>s.name===item.name&&s.id!==id)?item.name+' · 编号 '+item.number:item.name
}

/** 同一范围可能连续刷新，只让最后一次请求替换摘要，避免旧任务在确认后回现。 */
function useList(scopeId:string|undefined,epoch:number) {
  const [list,setList]=useState(empty)
  useEffect(()=>{
    let active=''
    const query=window.organization
    if (!query) return
    /** 失去当前入口时清空派生摘要，不展示过期的缓存或身份。 */
    function load(id?:string) {
      if (id&&scopeId&&id!==scopeId) return
      const requestId=crypto.randomUUID()
      active=requestId
      void query!({op:'plan',requestId,command:{kind:'list',scopeId}}).then(reply=>{
        if (active===requestId) setList(reply.requestId===requestId&&reply.plan?.list||empty)
      }).catch(()=>{if (active===requestId) setList(empty)})
    }
    load()
    const release=window.onOrgChange?.(load)
    // 执行者接收或停止只触发队列通知。若只在重新进项目时读进度，当前卡会长期停留在登记状态。
    const releaseQueue=window.onQueueChange?.(()=>load())
    return ()=>{active='';release?.();releaseQueue?.()}
  },[scopeId,epoch])
  return list
}

export type Destination={target:InboxTarget,plan?:PlanModel,queue?:QueueView}
type Props={children:ReactNode,entry:PlanEntry,scopeId?:string,changed:()=>void,disabled:boolean,jump?:Destination,
  ruleSource?:RuleSource,hub?:Hub}

/** 只释放指定的本窗分工核对。旧响应晚到或已退出时不补发，不能取消用户此前已保存、已确认的工作。 */
function releasePlan(sessionId:string) {
  void window.organization?.({op:'plan',requestId:crypto.randomUUID(),command:{kind:'close',sessionId}}).catch(()=>{})
}

/** 每次会话只保留当前范围的一份编辑现场。以实际入口限定可用规则，入口改变后丢弃在途响应。 */
export function PlanSpace({children,entry,scopeId,changed,disabled,jump,ruleSource,hub}:Props) {
  // 仅在首次到达时使用随原引用核准的快照。关闭后即使后台刷新，也不会重新打开或替换用户的决定。
  const [panel,setPanel]=useState<Panel|undefined>(()=>jump?.target.page==='queue'&&jump.queue?
    {kind:'queue',focusId:jump.target.itemId,view:jump.queue}:undefined)
  const [model,setModel]=useState<PlanModel|undefined>(jump?.plan)
  const [epoch,advance]=useState(0)
  const [error,fail]=useState('')
  const [notice,report]=useState('')
  const [converted,markConverted]=useState('')
  const [busy,lock]=useState(false)
  const active=useRef('')
  const requesting=useRef<string|undefined>(undefined)
  const current=useRef(jump?.plan)
  const [revoked,revoke]=useState(false)
  // 联系草稿有独立收件人和版本。仅直接回复才沿用打开时的原键，重新比较后也不复制到下一版。
  const replyDraft=useRef<string|undefined>(undefined)
  const list=useList(scopeId,epoch)
  // 原先项目正文撤下后，外层弹窗仍保留旧资料和确认号。主会话亦可直达草案，故按实际请求和会话逐一核对范围。
  useLayoutEffect(()=>window.onOrgChange?.((id,keepPlan)=>{
    if(keepPlan) return
    // 先拦截在途响应，防止撤任恰好发生在服务核验与渲染之间。已受理的决定只能重查，不重新提交。
    if(id===requesting.current){
      active.current=''
      requesting.current=undefined
      lock(false)
    }
    // 后续计划、截止或工作进度变化只能继续原有冲突比较，绝不解除已发生的撤权。
    if(current.current?.context.scope.id!==id) return
    releasePlan(current.current.sessionId)
    current.current=undefined
    revoke(true)
  }),[])
  useEffect(()=>()=>{
    // 卸载时仅丢弃旧页应答，不从此处取消已提交的任务或恢复工作。
    active.current=''
  },[])
  /** 关闭只释放临时核对号，不为草案填入取消原因，也不接触已经登记的要求。 */
  function close() {
    if(current.current) releasePlan(current.current.sessionId)
    current.current=undefined
    replyDraft.current=undefined
    revoke(false)
    setPanel(undefined)
    setModel(undefined)
    fail('')
  }
  /** 原版本补充只有真正登记后才释放原入口草稿。失败、关闭、查看任务不改变其他入口。 */
  function receive(reply:PlanAnswer,cmd:PlanCommand) {
    if (reply.model) {
      // 服务重比时可能变更任务基线。原入口草稿只绑定最初提交的版本，不能随模型悄悄迁移。
      if (cmd.kind!=='edit') replyDraft.current=cmd.kind==='append'&&panel?.kind==='append'?
        pendingKey(cmd.entry,{scopeId:cmd.scopeId,taskId:cmd.taskId,version:cmd.baseVersion}):undefined
      current.current=reply.model
      setModel(reply.model)
      setPanel(undefined)
    }
    if (reply.problem) {fail(reply.problem);return}
    if (reply.notice) report(reply.notice)
    if (cmd.kind==='edit'&&cmd.edit.kind==='record'&&replyDraft.current){
      pending.delete(replyDraft.current)
      replyDraft.current=undefined
    }
    // 先使本窗口工作卡失效，再从服务读取核实后的版本。只保存草案时无需刷新整个项目。
    if (reply.changed) changed()
    if (reply.draftIds||reply.changed||cmd.kind==='edit') advance(value=>value+1)
    if (cmd.kind==='batch'||cmd.kind==='edit'&&['confirm','cancel'].includes(cmd.edit.kind)) close()
  }
  /** 未取得受理回执时先保留输入，不猜测任务已启动。旧窗口或不同请求的结果不能打开确认按钮。 */
  async function request(command:PlanCommand) {
    if (active.current||revoked||!window.organization) return
    const requestId=crypto.randomUUID()
    active.current=requestId
    requesting.current='scopeId' in command?command.scopeId:undefined
    lock(true)
    fail('')
    try {
      const reply=await requests.send(command,window.organization)
      if (active.current!==requestId) {
        // 迟到的打开请求也会建立服务会话。仅释放它自己的会话号，不能关掉后来重开的新卡。
        if (reply.plan?.model) releasePlan(reply.plan.model.sessionId)
        return
      }
      if (!reply.plan) {fail(messages[reply.error??'']??'未取得本地回执，请先核对原记录。');return}
      // 重查已保存的决定只返回原编号。重新打开当前仍有效的草案，不能从旧回执重新签发确认权。
      if (command.kind==='edit'&&reply.plan.draftIds?.length&&!reply.plan.model) {
        const cmd={kind:'open',scopeId:command.scopeId,draftId:command.draftId,entry} as const
        const restored=await requests.send(cmd,window.organization)
        if (active.current!==requestId) {
          if (restored.plan?.model) releasePlan(restored.plan.model.sessionId)
          return
        }
        if (!restored.plan?.model) {fail('已查到受理记录，原草案状态有变，请重开任务核对。');return}
        reply.plan.model=restored.plan.model
      }
      receive(reply.plan,command)
      return reply.plan.problem?undefined:reply.plan
    } catch {
      if (active.current===requestId) fail('无法核实本地回执，请重新连接后先查原记录。')
    } finally {
      if (active.current===requestId) {active.current='';requesting.current=undefined;lock(false)}
    }
  }
  /** 统一绑定最初打开的会话、草案号和版本。界面无法指定正式任务的下一版本。 */
  async function send(edit:PlanEdit) {
    if (!model||current.current?.sessionId!==model.sessionId) return false
    const {sessionId,draftId,revision,baseVersion,context}=model
    return !!await request({kind:'edit',sessionId,draftId,revision,baseVersion,scopeId:context.scope.id,edit})
  }
  const tools={list,entry,hub,busy:busy||disabled,submitting:busy,scopeId,notice,error,request,converted,
    show:(value:Panel)=>{fail('');report('');setPanel(value)}}
  // 已保存稿可能从主会话转到项目，按本次页面而非最初建稿入口判断。列表已出现新版时撤下旧对照。
  const currentRules=model&&ruleSource&&entry!=='hub'&&!disabled&&!revoked&&scopeId===ruleSource.scope.id&&
    !list.drafts.some(row=>row.scopeId===scopeId&&row.draftId===model.draftId&&row.revision>model.revision)&&
    !list.tasks.some(row=>row.scopeId===scopeId&&row.taskId===model.taskId&&row.version>model.baseVersion)?
    ruleSource:undefined
  return <Desk.Provider value={tools}>
    {children}
    {panel?.kind==='queue'&&<QueuePanel scopeId={scopeId} focusId={panel.focusId} focusTask={panel.focusTask} initial={panel.view}
      onClose={close} onChanged={changed}/>}
    {panel?.kind==='split'&&<PlanSplit initial={panel.body} originJob={panel.originJob} busy={busy} error={error} request={request} close={close}
      converted={panel.composer?markConverted:undefined}
      followUp={list.tasks.length?body=>tools.show({kind:'append',body}):undefined}/>}
    {panel?.kind==='append'&&<Append panel={panel} tools={tools} close={close}/>}
    {model&&<PlanEditor key={model.sessionId} model={{...model,error}} busy={busy} close={close} send={send}
      revoked={revoked} ruleSource={currentRules} countedReply={()=>!!replyDraft.current&&pending.has(replyDraft.current)}
      onSupplement={text=>{if(replyDraft.current) remember(replyDraft.current,text)}}/>}
  </Desk.Provider>
}

/** 主会话回查最近一批。只给该分句的原草案或已确认任务提供入口，已取消项与失效目标始终只读。 */
function LastBatch({desk}:{desk:Tools}){
  const {list,request,busy}=desk
  if(desk.entry!=='hub'||!list.batch?.length)return null
  return <details className="planBatch">
    <summary>最近一次拆单 · {list.batch.length} 项</summary>
    {list.batch.map(({scopeId,draftId,index,status,taskId})=>{
      const draft=status==='open'&&list.drafts.find(row=>row.scopeId===scopeId&&row.draftId===draftId)
      const task=status==='confirmed'&&list.tasks.find(row=>row.scopeId===scopeId&&row.taskId===taskId)
      const label=status==='cancelled'?'已取消':task?'已确认 · 当前 v'+task.version:draft?'待确认':'待核实'
      return <div key={draftId} className="source spread">
        <span className="flex">第{index+1}项 · {scopeName(list,scopeId)} · {label}</span>
        {draft&&<button className="link" disabled={busy} onClick={()=>request({kind:'open',entry:'hub',scopeId,draftId})}>
          继续第{index+1}项</button>}
        {task&&<button className="link" disabled={busy} onClick={()=>request({kind:'inspect',entry:'hub',scopeId,taskId:task.taskId})}>
          查看第{index+1}项分工</button>}
      </div>
    })}
  </details>
}

/** 主会话仅在用户选择拆单时带入当前文本。补充入口一律先选具体任务，普通问答仍走原聊天。 */
export function PlanTools({body=''}:{body?:string}) {
  const desk=useContext(Desk)
  if (!desk) return null
  const {entry,list,scopeId,busy,request,show,notice,error}=desk
  return <section className="planTools" aria-label="分工草案">
    <div className="spread">
      <div className="row"><GitBranch/><b>任务分工</b><small>{list.drafts.length} 份待确认</small></div>
      <div className="row">
        {entry==='hub'?<button className="btn" disabled={busy} onClick={()=>show({kind:'split',body,composer:true})}>拆分任务</button>:
          scopeId&&<button className="btn" disabled={busy} onClick={()=>request({kind:'new',entry,scopeId,body:''})}>拟定分工</button>}
        {!!list.tasks.length&&<button className="btn" disabled={busy} onClick={()=>show({kind:'append',body})}>追加要求</button>}
        {window.queueTrial&&<button className="btn" disabled={busy} onClick={()=>show({kind:'queue'})}>执行队列</button>}
      </div>
    </div>
    {notice&&<p className="explain" role="status">{notice}</p>}
    {error&&<p className="warm" role="alert">{error}</p>}
    <LastBatch desk={desk}/>
    {list.drafts.map(row=><div className="spread source" key={row.draftId} data-plan-draft={row.draftId}
      data-inbox-plan={row.draftId} data-inbox-scope={row.scopeId} data-inbox-revision={row.revision}>
      <div className="flex"><b>{row.goal}</b><p className="small">{scopeName(list,row.scopeId)}
        {row.taskId?' · 基于 v'+row.baseVersion:''}{row.recorded?' · 补充已记录':''}</p></div>
      <button className="link" disabled={busy} onClick={()=>request({kind:'open',scopeId:row.scopeId,entry,draftId:row.draftId})}>打开草案</button>
    </div>)}
  </section>
}

/** 在当前任职对话显式选择本条文字。负责人任期单独验证，提议角色不提供审批或执行权限。 */
export function MessagePlan({body,postId,leadRevision}:{body:string,postId:string,leadRevision?:number}) {
  const tools=useContext(Desk)
  if (!tools?.scopeId||!tools.list.scopes.length) return null
  const {entry,scopeId}=tools
  return <div className="row planMessage">
    <button className="link" disabled={tools.busy}
      onClick={()=>tools.request({kind:'new',scopeId,entry,body,postId,leadRevision})}>用本条拟定分工</button>
    {!!tools.list.tasks.length&&<button className="link" disabled={tools.busy}
      onClick={()=>tools.show({kind:'append',body})}>用本条追加要求</button>}
  </div>
}

/** 只有当前项目卡与原任职记录重合时才显示。待原分工服务消费后退出问答，避免空草稿的状态检查先使选择失效。 */
export function AnswerPlan({address,ticket,close}:{address:OrganizationQuestionAddress,ticket:string,close:()=>void}) {
  const tools=useContext(Desk)
  if(!tools||tools.entry!=='project'||tools.scopeId!==address.scopeId)return null
  return <div className="planMessage">
    <p className="small">只将这条答复放入首步输入。不附原问题、引用或权限，确认分工前不会建任务。</p>
    <button className="link" type="button" disabled={tools.busy} onClick={()=>
      void tools.request({kind:'answer',entry:'project',scopeId:address.scopeId,address,ticket}).finally(close)}>
      用这条答复拟定分工</button>
  </div>
}

/** 仅按各自回执展示最新补充。未启动时允许确认新版，不推断接收、验证、交付完成或审批成功。 */
function Progress({value}:{value:PlanProgress}){
  const {entry,version,started,received,stopped,included,rejected,verified}=value
  const labels=['已记录']
  if(started)labels.push(stopped?'已核实停止':'原执行待核实')
  if(received)labels.push(received==='sample'?'已接收（模拟）':received==='readonly'?'已接收（只读签收）':'已接收')
  else if(!included&&!rejected)labels.push(started?'等待接收':'原步骤未启动，等待接收')
  if(rejected)labels.push('补充已拒绝')
  // 文字逐行一致不验证程序行为、审批状态或交付完成，卡片也须保留这一边界。
  if(included)labels.push('已纳入计划 v'+included,verified==='sample'?'已验证（仅模拟）':
    verified==='readonly'?'已验证（仅规则原文）':verified==='native'?'本版已验收':'尚未验证')
  return <div className="small planProgress" aria-label="最新补充进度">
    最新补充 · {entries[entry]} · 原 v{version} · {labels.join(' · ')}
  </div>
}

/** 当前卡片目标优先于外层会话。仅对拥有完整分工记录的任务开放版本与追加入口。 */
export function PlanLinks({card}:{card:TaskCard}) {
  const tools=useContext(Desk)
  const task=tools?.list.tasks.find(item=>item.taskId===card.taskId&&item.scopeId===card.scopeId&&item.version===card.version)
  if (!tools||!task) return null
  const {scopeId,taskId}=card
  const trial=task.progress?.loginTrial
  const ticket=trial?.ticket
  return <div className="taskPlanLinks">
    {task.progress&&<Progress value={task.progress}/>}
    {/* 方案确认不授权任何测试。只为原任务的本机表单另开明确选择，命令、短信与人工验收仍各自独立。 */}
    {ticket&&<details className="source">
      <summary>核对本版模拟登录</summary>
      <p>按已写入的三列表头，在内存中检查虚构输入、5 分钟有效期和重发失效。仅保存模拟结果，不执行命令或发送短信。</p>
      <button className="btn" disabled={tools.busy} onClick={()=>tools.request({kind:'checkLoginForm',
        entry:tools.entry,scopeId,taskId,version:task.version,ticket})}>运行并保存模拟检查</button>
    </details>}
    {trial?.passed&&<span className="small">本版表单与验证码 {trial.passed} 项模拟检查通过，未发送短信。</span>}
    <button className="link" disabled={tools.busy} onClick={()=>tools.request({kind:'inspect',entry:tools.entry,scopeId,taskId})}>查看分工</button>
    {window.bandi?.nativeRun&&<button className="link" disabled={tools.busy}
      onClick={()=>tools.show({kind:'queue',focusTask:{scopeId,taskId}})}>执行与回报</button>}
    <button className="link" disabled={tools.busy} onClick={()=>tools.show({kind:'append',target:card,body:''})}>
      <MessageSquarePlus/>回复任务</button>
  </div>
}

/** 只把用户明确选中的已保存文字转成草案。普通讨论和旧版任务不提供变更入口。 */
export function ContactPlan({card,draft,close,disabled}:{card:TaskCard,draft:TaskDraft,close:()=>void,disabled:boolean}) {
  const tools=useContext(Desk)
  if (!tools||draft.mode==='discuss'||!draft.body.trim()||!draft.revision) return null
  const {scopeId,taskId}=card
  const change=draft.mode==='change'
  if (change&&!tools.list.tasks.some(row=>row.scopeId===scopeId&&row.taskId===taskId)) return null
  /** 在目标任务仍是此版时才移交当前选定文字，不把前任的会话、操作许可作为方案输入。 */
  async function prepare() {
    const input={body:draft.body,entry:tools!.entry,scopeId}
    const reply=await tools!.request(change?{kind:'append',taskId,baseVersion:draft.target.version,...input}:{kind:'new',...input})
    if (reply?.model) close()
  }
  return <button className="btn" disabled={disabled||tools.busy} onClick={prepare}>{change?'核对变更':'转为独立草案'}</button>
}
