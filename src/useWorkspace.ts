import {useEffect,useRef,useState} from 'react'
import {matches} from '../shared/view'
import {cliEngines,containsWindowsPath,type AgentCommand,type AgentReply,type AgentStart} from '../shared/agent'
import {useExitDrafts} from './useExitDrafts'
import type {Review} from '../desktop/question'
import type {Action,HistoryPage,LocalBridge,Snapshot,ToolSettings,View} from '../shared/local'

declare global {interface Window {bandi:LocalBridge}}
type Draft=Snapshot['draft']
type Payload<T>=T extends Action?Omit<T,Exclude<keyof View,'op'>>:never
type Operation=Payload<Extract<Action,{op:`source.${string}`|'chat.check'|'draft.save'}>>
type Send=Payload<Extract<Action,{op:'chat.send'}>>
type CardOperation=Payload<Extract<Action,{op:`task.${string}`|`memory.${string}`}>>
type Edit={draft:Draft;scopeId:string;chatId:string;revision:number}
const incompatible='此库版本不适用于本轮测试，未修改原库'
const offline='本地服务失联，当前内容可能已过期'
const expired='核对已过期，请重新核对发送内容'
// 文档冲突须就地保留未提交的人工输入，不能沿用普通卡片要求先关闭的处理。
export class VersionConflict extends Error {}
// 可能已经写入但没有可靠回执。已验收的文档继续可读，窗口禁止再次覆盖同一目标。
export class UnconfirmedExport extends Error {}
/** 目标已经确认后，失联或不匹配的回执均可能伴随真实写入。验收异常只允许先回查原版决定。 */
function checkReleaseFailure(op:CardOperation['op'],code:string) {
  // 定位不写文件。即使目标消失，也不把以前已核实的导出改成失败，撤权仍走统一清理。
  if (op==='task.exportReveal'&&code!=='SCOPE_DENIED'&&code!=='DATABASE_CONFLICT')
    throw Error('文件或位置不可用')
  if (op==='task.accept' && ['REQUEST_CONFLICT','OUTCOME_UNKNOWN','UNAVAILABLE','OFFLINE'].includes(code))
    throw new VersionConflict('验收状态待核实，请先查看最新版。')
  if (!op.startsWith('task.export')) return
  // 预览阶段即使选框关闭也不授权写入。确认阶段则必须按原导出编号核实，不能再覆盖一次。
  if (op==='task.exportConfirm'&&['OUTCOME_UNKNOWN','UNAVAILABLE','OFFLINE'].includes(code))
    throw new UnconfirmedExport('导出结果待核实，请重新打开文档查看记录。')
  if (code==='REQUEST_CONFLICT') throw new VersionConflict('导出核对已失效，请先查看最新版。')
  if (code==='OUTCOME_UNKNOWN') throw new VersionConflict('导出结果待核实，请先查看最新版。')
  if (code==='EXPORT_FAILED') throw Error('导出失败，请重新选择目标。')
  if (code==='SOURCE_CHANGED') throw Error('目标已变化，请重新选择。')
}
// 任务材料与草稿资料分开。原件、额度或核对失效时保留当前卡片，不把业务拒绝当作服务断线。
const taskErrors:Record<string,string>={
  SOURCE_CHANGED:'原件已变化或不可用，请重新选择并核实。',
  SOURCE_LIMIT:'一次最多核实 8 份原件。',
  CAPABILITY_UNVERIFIED:'任务配置不可用，请关闭后重新核对。',
  REQUEST_CONFLICT:'本次核对已失效，请关闭后查看最新状态。',
  BUDGET_EXHAUSTED:'任务额度已用完，未启动新的执行。',
  OUTCOME_UNKNOWN:'任务结果待核实，请关闭后查看原任务。'
}

/** 只识别 Windows 的本机工作台。旧验证桥与本机客户端互斥，不能用同名模型或系统平台猜测发送路径。 */
export function nativeDocumentWindow() {
  const bridge=window.bandi
  return !!bridge.tools&&!bridge.nativeWindowControls&&!bridge.documentCheck&&!bridge.codex&&!bridge.projectRun
}

/** 原答复 item 须由服务证明来自可成文的本机问答。两种个人入口共用资料整理任职，不按会话标题筛选。 */
export function nativeDocumentSource(item:HistoryPage['items'][number],data?:Snapshot) {
  return nativeDocumentWindow()&&item.nativeDocument===true&&item.state==='completed'&&item.engine==='Codex'&&
    !!item.text.trim()&&!!item.sources.length&&!item.projectFiles?.length&&data?.skill==='organize'&&
    !data.project&&data.isolation!=='system'
}

/** 模型可用性与旧文档的阅读权分开。要求 tools 和 data 同时指向本人已选的 Codex，给定 model 时另核成文角色。 */
export function nativeDocumentReady(tools?:ToolSettings,data?:Snapshot,model?:string) {
  if(!nativeDocumentWindow()||tools?.choice!=='Codex'||!tools.versions.Codex||data?.defaultEngine!=='Codex'||
    data.target.engine!=='Codex'||data.skill!=='organize'||data.project||data.isolation==='system')return false
  // 对齐服务端的文档角色解析。不能拿问答时暂选的模型、调用失败的客户端或历史别名代填当前设置。
  const role=tools.roles.docs
  if(role?.engine&&role.engine!=='Codex')return false
  return model===undefined||model===(role?.engine==='Codex'&&role.model||'客户端默认')
}

/** 只展示同一草稿的完整四项结论。页面据此开放确认按钮，实际受理时仍由本地服务复验。 */
function destination(review?:Review,data?:Snapshot) {
  if (!data || data.isolation==='system' || data.pending || !review?.delivery || review.scopeId!==data.scopeId ||
    review.chatId!==data.chatId || review.revision!==data.revision) return
  // 原生桥只接受原生核对号，即使旧中转的核对结果仍有时效，也不能在当前入口继续使用。
  if(window.bandi.tools&&!review.delivery.cli)return
  // 缺项或重复的通过记录不能替代某个未核实的条件。
  const checks=review.checks
  if (checks.length===4 && new Set(checks.map(check=>check.id)).size===4 &&
      checks.every(check=>check.passed)) return review.delivery
}

/** 最新页覆盖同一尝试的连续进度，保留用户已加载的更早页。未找到交集时直接采用新页，避免拼接缺口。 */
function latestPage(previous:HistoryPage,page:HistoryPage):HistoryPage {
  const first=page.items[0]
  if (!first) return page
  const index=previous.items.findIndex(item=>item.attemptId===first.attemptId)
  if (index<0) return page
  // 旧序号不能回滚已收到的正文，同一序号仍可能从运行中变为待核实。
  const items=page.items.map((item,i)=>{
    const prior=previous.items[index+i]
    return prior?.attemptId===item.attemptId && prior.requestId===item.requestId && prior.seq>item.seq?prior:item
  })
  return {before:previous.before,items:[...previous.items.slice(0,index),...items]}
}

/** 对照工具设置 tools 和当前视图 data，返回原生发送受阻原因。普通工作台仍按原核对号受理。 */
function clientNotice(tools?:ToolSettings,data?:Snapshot) {
  if(!window.bandi.tools)return ''
  if(!tools)return '尚未取得客户端状态，请在右上角设置中重新检测。'
  // 旧偏好失效时，快照里的 Bot 默认值不能代表本人选好了客户端。只承认本机检测清单内的明确选择。
  const choice=cliEngines.find(name=>tools.choice===name)
  if(!choice)return '请在右上角设置中选择本机客户端。可继续保存草稿。'
  if(!tools.versions[choice])return '未检测到 '+choice+'，请重新检测或选择其他本机客户端。'
  if(data?.defaultEngine!==choice)return '当前对话尚未同步默认客户端，请重新打开对话。'
  return ''
}

/** 同一视图串行保存。服务不可用时只保留当前输入，恢复后先比对持久化的草稿与修订号。 */
export function useWorkspace() {
  const [data,setData]=useState<Snapshot>()
  const [tools,setTools]=useState<ToolSettings>()
  const clientIssue=clientNotice(tools,data)
  const [projectPaths,setProjectPaths]=useState<string[]>([])
  const [questions,setQuestions]=useState('')
  const [recentProject,setRecentProject]=useState('')
  const [history,setHistory]=useState<HistoryPage>({items:[]})
  const [error,setError]=useState('')
  const [reason,setReason]=useState('')
  const [review,setReview]=useState<Review>()
  const [memorySelection,enableSelection]=useState(false)
  const creating=useRef(false)
  const edited=useRef(0)
  const [switching,setSwitching]=useState(false)
  const [busy,setBusy]=useState(true)
  const [sending,setSending]=useState(false)
  const [queued,setQueued]=useState<{generation:number;edited:number;folder?:AgentStart}>()
  const saving=useRef(false)
  const submitting=useRef(false)
  const [edit,setEdit]=useState<Edit>()
  // 只跟踪尚未核实的本地写入，断线重连不推测其执行结果。
  const pending=useRef<string|undefined>(undefined)
  const active=useRef<View|undefined>(undefined)
  const generation=useRef(0)
  const draft=edit?.draft??data?.draft
  // 目录授权只走 Windows 原生选框。普通资料问答与任务板共用此提示，不能切到另一入口带出草稿中的路径。
  const pathIssue=window.bandi.tools&&!window.bandi.nativeWindowControls&&containsWindowsPath(draft?.body??'')
    ?'请移除绝对路径，从左侧“添加项目”选择目录，再用项目名或相对文件名提问。':''
  const delivery=destination(review,data)
  const running=history.items.some(item=>item.state==='running')

  /** 任职失效必须撤掉旧内容。服务失联保留原页并停止后续依赖操作。 */
  function failure(code?:string):never {
    if (code==='SCOPE_DENIED'||code==='DATABASE_CONFLICT') {
      active.current=undefined
      setBusy(false)
      setHistory({items:[]})
      setReview(undefined)
      setData(undefined)
      setEdit(undefined)
      setError(code==='DATABASE_CONFLICT'?incompatible:'范围不可用，请重新打开')
    } else if (code==='SOURCE_CHANGED') throw Error('资料已变化，请重新选择')
    else if (code==='SOURCE_LIMIT') throw Error('一次最多选择 8 份资料')
    else if (code==='REVISION_CONFLICT') setError('草稿版本已变化，请重新核对')
    else setError(offline)
    throw Error('操作未确认，请重新核对对话')
  }

  /** 对语义固定的本地操作统一校验归属。视图切换、失联和迟到回包都不能覆盖新草稿。 */
  async function submit(view:View,operation:Operation|Send) {
    const intent={...view,...operation,requestId:crypto.randomUUID()}
    if (operation.op==='draft.save'||operation.op==='source.replace'||operation.op==='chat.send')
      pending.current=intent.requestId
    const result=await window.bandi.request(intent).catch(()=>undefined)
    // 失联后即使已经重连到同一聊天，旧请求的异常也不应覆盖新视图。
    if (active.current!==view) throw Error('请重新核对当前对话')
    if (!result) return failure()
    // 已明确拒绝的提交没有待查回执。它仍可保留草稿并重新核对，失联则保留原请求编号。
    if (result.requestId===intent.requestId &&
        ((operation.op==='chat.send' && result.error==='REQUEST_CONFLICT') ||
          result.error==='SOURCE_CHANGED'||result.error==='SOURCE_LIMIT')) {
      pending.current=undefined
      if (result.error==='REQUEST_CONFLICT') throw Error('核对已失效，请重新核对发送内容')
    }
    if (result.error) return failure(result.error)
    if (result.requestId!==intent.requestId || !result.snapshot || !matches(view,result)) return failure()
    const current=result.snapshot
    if (operation.op==='chat.send') {
      // 只有对应的受理修订和原请求历史同时存在才能清稿。拒绝时服务必须保留原修订。
      const page=result.history
      if (result.accepted!==undefined) {
        if (result.accepted!==view.revision+1 || current.revision!==result.accepted ||
            !page?.items.some(item=>item.requestId===intent.requestId)) return failure()
      } else if (current.revision!==view.revision) return failure('REVISION_CONFLICT')
      if (page) setHistory(previous=>latestPage(previous,page))
    }
    pending.current=undefined
    // 下个写入必须携带服务实际受理的修订号。
    active.current={...view,revision:current.revision}
    // 空问题或未知尝试会提前返回，不应抹掉上一轮已知的来源失效提示。
    const skipped=operation.op==='draft.save'||(operation.op==='chat.check' && !result.review &&
      !current.references.some(item=>item.error))
    setData(previous=>skipped && previous?.chatId===current.chatId
      ?{...current,references:previous.references}:current)
    return {...result,snapshot:current}
  }

  /** 发送当前草稿，返回 Promise<void>。folder 只用于目录派发。Windows 资料问答仅消费用户刚确认的核对号。 */
  async function send(folder?:AgentStart) {
    // 原生任务和资料问答共用草稿。强隔离没有系统级证明时，仅允许保存，不能改走直接发送。
    if(data?.isolation==='system')return
    const direct=!!window.bandi.tools
    if (!active.current || !data || submitting.current || error || switching) return
    // Windows 原先确认时会再次自动核对，可能把第一次看到的收件方悄悄换掉。只用原号，失效即保稿。
    const reviewed=direct&&!window.bandi.nativeWindowControls
    if(reviewed&&(folder||edit||!delivery||saving.current))return
    if (direct) {
      // 保存期间排队的回车也须复核当前设置。失效即丢弃原发送意图，重新选择客户端后不补发。
      if(clientIssue||pathIssue)return setReason(clientIssue||pathIssue)
      if (running || data.pending || !draft?.body.trim()) return
      // 回车刚好落在自动保存期间时，等修订号更新再提交同一份草稿。
      if (saving.current) return setQueued({generation:generation.current,edited:edited.current,folder})
    } else if (edit || !delivery) return
    if (pending.current || busy) return
    if(direct&&folder) {
      const result=await agent(folder)
      if(result.error)setReason(result.error)
      return
    }
    submitting.current=true
    setSending(direct)
    setReview(undefined)
    const id=generation.current
    const before=edited.current
    setBusy(true)
    setReason('正在等待本地受理回执…')
    try {
      let target=delivery
      if (direct&&!reviewed) {
        await flush()
        if (id!==generation.current || before!==edited.current) return
        const checked=await submit(active.current,{op:'chat.check',permission:data.permission,skillRevision:data.skillRevision})
        if (id!==generation.current || before!==edited.current) return
        target=destination(checked.review,checked.snapshot)
        if (!target) return setReason(checked.reason||'发送条件未满足，已保留草稿')
      }
      if (!target || target.expiresAt<=Date.now()) return setReason(direct?'本次核对已过期，请重新发送':expired)
      const result=await submit(active.current,{op:'chat.send',reviewId:target.id})
      if (id!==generation.current) return
      // 受理只清掉已核对的版本。等候回执期间输入的下一题接续新修订，由自动保存处理。
      if (result.accepted!==undefined) {
        setEdit(latest=>latest&&{...latest,revision:result.snapshot.revision})
        setReason(direct?'':'已受理，请在对话记录中查看结果')
      } else setReason(result.reason||'未受理，已保留草稿')
    } catch (cause) {
      if (id===generation.current) setReason(cause instanceof Error?cause.message:'操作未确认，请重新核对对话')
    } finally {
      submitting.current=false
      setSending(false)
      if (id===generation.current) setBusy(false)
    }
  }

  /** 仅确认本次写入的文字。等待受理期间的新输入仍是待保存内容。 */
  async function flush() {
    const view=active.current
    if (!view || !edit) return
    if (edit.revision!==view.revision || edit.scopeId!==view.scopeId || edit.chatId!==view.chatId)
      return failure('REVISION_CONFLICT')
    const result=await submit(view,{op:'draft.save',...edit.draft})
    setEdit(latest=>latest===edit?undefined:latest&&{...latest,revision:result.snapshot.revision})
  }

  /** 创建空白个人对话。isolation 来自用户点选，只有明确要求才附加系统限制，失联不重试、不改建普通对话。 */
  async function createChat(isolation:'personal'|'system') {
    const view=active.current
    // 原入口把可选记忆当成建会话的许可，未选引擎或隔离模式下点击后误报断线。新库独立核验创建权。
    if (!view||!memorySelection&&!window.bandi.nativeRun||error) throw Error('请重新连接')
    const requestId=crypto.randomUUID()
    const policy=isolation==='system'?{requireSystemIsolation:true as const}:{}
    const result=await window.bandi.request({...view,op:'chat.create',requestId,...policy})
    // 旧聊天订阅仍在，不能把新编号与旧草稿合并。正式读取仍通过独立订阅。
    if (view!==active.current||result.error||result.viewId!==view.viewId||result.requestId!==requestId||
        !result.createdChatId||result.createdChatId===view.chatId) throw Error('新对话待核实')
    return {chatId:result.createdChatId,revision:0}
  }

  /** 首开和重连先读取有效范围。切换或新建均先保存原对话，只有本人主动新建才请求新的聊天编号。 */
  async function open(target?:Snapshot,chatId=target?.chatId,create?:'personal'|'system') {
    if (creating.current) return
    // 独立工作区允许在离线或受限对话旁建空白个人对话，不继承上一题、规则、选段或系统隔离决定。
    if (create&&(!target||!memorySelection&&!window.bandi.nativeRun||busy||error)) return
    creating.current=!!create
    setReview(undefined)
    setSwitching(true)
    const id=++generation.current
    setBusy(true)
    setReason('')
    try {
      if (!target || error) {
        const result=await window.bandi.request({op:'workspace.open',requestId:crypto.randomUUID()})
        if (!result.snapshot) return failure(result.error)
        if (target && target.scopeId!==result.snapshot.scopeId) return failure('SCOPE_DENIED')
        target=result.snapshot
      } else await flush()
      if (id!==generation.current) return
      const desired=chatId??target.chatId
      const chat=create?await createChat(create):target.chats.find(c=>c.chatId===desired)
      if (id!==generation.current) return
      if (!chat) return failure('SCOPE_DENIED')
      // 新标识防止切回后旧事件误入同名聊天。
      const view:View={op:'view.subscribe',viewId:crypto.randomUUID(),requestId:crypto.randomUUID(),
        scopeId:target.scopeId,chatId:chat.chatId,revision:chat.revision}
      const result=await window.bandi.request({...view,lookup:pending.current})
      if (id!==generation.current) return
      if (result.error || !result.snapshot || !matches(view,result)) return failure(result.error)
      const current=result.snapshot
      // 请求的系统要求只有在同一新编号上核对成功才切换。旧宿主或错误回包不允许回落成普通题。
      if(create==='system'&&current.isolation!=='system')return failure('SCOPE_DENIED')
      active.current={...view,revision:current.revision}
      enableSelection(result.memorySelection===true)
      // 草稿、历史和聊天地址必须来自同一次订阅，不能把上一聊天的正文带入空会话。
      setHistory(result.history??{items:[]})
      setProjectPaths(result.projectPaths??[])
      setReason(result.reason??'')
      setData(current)
      // 回执丢失后用户可能继续输入。仅当本聊天最近修订正是原请求时允许衔接。
      if (error && edit && edit.revision!==current.revision) {
        const same=edit.draft.body===current.draft.body && edit.draft.engine===current.draft.engine
        if (!same && result.accepted!==current.revision) return failure('REVISION_CONFLICT')
        setEdit(same?undefined:{...edit,revision:current.revision})
      }
      pending.current=undefined
      setError('')
    } catch {setError(previous=>previous||offline)}
    finally {creating.current=false;if (id===generation.current) {setBusy(false);setSwitching(false)}}
  }

  /** 保存当前草稿后添加本地目录，或移除 projectId（可选 string）对应的项目。
   * 返回 Promise<boolean>，仅在明确收到目标会话后重订阅，取消选框时保留原页面。 */
  async function changeProject(projectId?:string):Promise<boolean> {
    if(!active.current||busy||error||switching)return false
    setBusy(true)
    setSwitching(true)
    setReason('')
    const id=generation.current
    try {
      await flush()
      const view=active.current
      if(!view||generation.current!==id)return false
      const requestId=crypto.randomUUID()
      const result=await window.bandi.request(projectId?{...view,requestId,op:'project.remove',projectId}:
        {...view,requestId,op:'project.add'})
      if(active.current!==view||generation.current!==id||requestId!==result.requestId)return false
      if(result.error) {
        const messages:Record<string,string>={SOURCE_LIMIT:'目录中的条目过多，请选择具体的代码目录。',
          OUTCOME_UNKNOWN:'该项目仍在回答，结束后即可移除。',SOURCE_CHANGED:'无法读取此文件夹，请选择可访问的项目目录。'}
        throw Error(messages[result.error]??'项目操作失败，请重新打开工作台。')
      }
      if(!result.openChatId||result.viewId!==view.viewId)return false
      await open(undefined,result.openChatId)
      return true
    } finally {
      if(id===generation.current){setBusy(false);setSwitching(false)}
    }
  }

  /** 提交 command（项目智能体意图），返回 Promise<AgentReply>。只在派发和追加时锁定并保存同一份草稿，
   * 受理后的草稿版本以服务回执为准。后台轮询不能覆盖其他视图或打断输入。 */
  async function agent(command:AgentCommand):Promise<AgentReply> {
    if(!window.bandi.tools||!active.current||switching||error||data?.isolation==='system')return {error:'请重新打开项目。'}
    const consume=command.kind==='start'||command.kind==='steer'
    // 仅限制会发起调用的操作，不以当前草稿阻断查看原任务或停止已在执行的回合。
    if((consume||command.kind==='dispatch')&&clientIssue)return {error:clientIssue}
    if(consume&&pathIssue)return {error:pathIssue}
    if(consume&&(busy||submitting.current))return {error:'草稿同步中，请稍后再试。'}
    const id=generation.current
    try {
      if(consume) {
        submitting.current=true
        setBusy(true)
        setSending(true)
        await flush()
      }
      const view=active.current,requestId=crypto.randomUUID()
      if(!view||id!==generation.current)return {error:'视图已更新。'}
      const result=await window.bandi.request({...view,requestId,op:'agent',command})
      if(id!==generation.current||requestId!==result.requestId||view.viewId!==result.viewId||!result.agent)
        throw Error('OFFLINE')
      if(consume&&result.agent.accepted) {
        const next=result.snapshot
        if(!next||!matches(view,result)||next.revision!==view.revision+1)throw Error('OFFLINE')
        active.current={...view,revision:next.revision}
        setEdit(undefined)
        setData(next)
        if(command.kind==='start'&&result.agent.project&&!next.project) {
          setRecentProject(result.agent.project)
          setQuestions('')
        }
        setReview(undefined)
        setReason('')
      }
      return result.agent
    } catch {
      if(consume&&id===generation.current)setError('执行回执待核实，请重新连接检查任务。')
      return {error:'未取得工作台回执，请检查任务记录。'}
    } finally {
      if(consume){submitting.current=false;setSending(false);if(id===generation.current)setBusy(false)}
    }
  }

  /** 引用或检查前先同步输入。核对既不自动发送，也不代替后续受理时的授权检查。 */
  async function run(operation?:Operation) {
    if (!active.current || !data || busy || error) throw Error('请重新打开对话')
    const before=edited.current
    setBusy(true)
    setReason('')
    setReview(undefined)
    try {
      await flush()
      if (!operation) return []
      const result=await submit(active.current,operation)
      // 引用写入期间继续键入的文字基于刚受理的引用版本。
      if (operation.op==='source.replace') setEdit(latest=>latest&&{...latest,revision:result.snapshot.revision})
      // 核对期间仍可输入，迟到回执只描述旧草稿，不得与新文字混在一起。
      if (before===edited.current) {
        setReview(result.review)
        setReason(result.reason??'')
      }
      return result.previews??[]
    } finally {setBusy(false)}
  }

  /** 任务、出处与记忆只绑定当前订阅。撤销时立即撤下已显示的核对，回执丢失也不能再点击旧票。 */
  async function card(operation:CardOperation) {
    const view=active.current
    if (!view || busy || error) throw Error('请等待当前操作结束')
    // 只拦会取得文档许可或发起调用的动作。换客户端后仍可查看历史、保稿和处理已交付的文档。
    if(window.bandi.tools&&(operation.op==='task.review'||operation.op==='task.confirm'||operation.op==='task.redo')&&
      !nativeDocumentReady(tools,data))throw Error('请先在设置中选用本机 Codex，再打开原答复核对。')
    if (operation.op==='memory.revoke') setReview(undefined)
    const requestId=crypto.randomUUID()
    setBusy(true)
    try {
      const result=await window.bandi.request({...view,...operation,requestId}).catch(()=>undefined)
      // 失联或换窗后不展示旧卡上的任何正文。
      if (active.current!==view) throw Error('请重新核对当前对话')
      if (result?.error==='SCOPE_DENIED') return failure(result.error)
      // 丢失确认回执时不能沿用上次的成功状态，也不能把本次写入标成失败后重试。
      if (!result||result.requestId!==requestId) {
        checkReleaseFailure(operation.op,'OFFLINE')
        return failure()
      }
      if (result.error) checkReleaseFailure(operation.op,result.error)
      else if (result.viewId!==view.viewId) checkReleaseFailure(operation.op,'OFFLINE')
      if (result.error==='REVISION_CONFLICT') {
        if ('confirmationId' in operation && operation.op!=='task.publish')
          throw new VersionConflict('文档状态已变化，请先查看最新版。')
        throw Error('内容已更新，请关闭后重新核对')
      }
      // 人工编辑失败保留正文，不能提示重新选择已绑定的原件来绕过逐字引用校验。
      if (operation.op==='task.edit' && result.error==='SOURCE_CHANGED')
        throw Error('带编号的段落须与对应原文一致。请核对原文和段末编号。')
      if (result.error==='INVALID_REQUEST') throw Error('请检查填写内容与引用')
      if (operation.op.startsWith('task.') && result.error && Object.hasOwn(taskErrors,result.error))
        throw Error(taskErrors[result.error])
      // 来源失效时仍允许用户关闭卡片，撤权则连同原会话一起撤下。
      if (result.error||result.viewId!==view.viewId) return failure(result.error)
      // 只接收当前桥对应的交付模式。原生任务缺少实际接收方时，不得降为本机模拟或套用中转文案。
      const work=result.status?.work
      if(work&&(work.native?!nativeDocumentWindow()||!work.live||work.trial||!work.model?.trim():!!window.bandi.tools))
        throw Error('无法核实原任务的交付方式，请在原工作台查看。')
      return result
    } finally {if (active.current===view) setBusy(false)}
  }

  /** 只处理当前订阅下的原尝试。翻页、出处和停止跟踪都不能覆盖操作期间新输入的草稿。 */
  async function readHistory(operation:Payload<Extract<Action,{op:'chat.history'|'chat.source'|'chat.stopTracking'}>>) {
    const view=active.current
    if (!view || busy || error) return
    const requestId=crypto.randomUUID()
    setBusy(true)
    try {
      const result=await window.bandi.request({...view,...operation,requestId})
      // 失联后即使原窗口重连到同一聊天，旧视图也不得显示回包。
      if (active.current!==view) return
      if (result.error) return failure(result.error)
      if (result.requestId!==requestId||result.viewId!==view.viewId) return failure()
      if (operation.op==='chat.source') return result.previews?.[0]
      // 只接入与已显示首条连续的上一页，防止双击重复插入。
      const page=result.history
      if (!page) return failure()
      // 停止确认与完成可能交错，沿用服务最后一次核实的历史，不能从按钮点击推导远端已停止。
      if (operation.op==='chat.stopTracking') {
        // 停止和终态可能同一轮返回，此后轮询会退出。只同步占用数，保留下一题编辑。
        const snapshot=result.snapshot
        if (!snapshot || !matches(view,result) || snapshot.revision!==view.revision) return failure()
        setData(previous=>previous&&{...previous,pending:snapshot.pending})
        setHistory(current=>latestPage(current,page))
        return
      }
      setHistory(current=>current.before===operation.before && operation.before?
        {...page,items:[...page.items,...current.items]}:current)
    } catch {
      if (active.current===view) setError(previous=>previous||offline)
    } finally {if (active.current===view) setBusy(false)}
  }

  /** 合并当前聊天的正文或引擎选择。仅衔接本视图已经核实的修订，失联或冲突后仍保留编辑起点。 */
  function update(next:Partial<Draft>) {
    if (!data || !draft) return
    const {scopeId,chatId}=data
    const view=active.current
    // 移除引用的回执可能早于页面刷新。此时立即切换引擎若沿用旧渲染的版本，会把自己的提交误判为冲突。
    const same=!error && view?.scopeId===scopeId && view.chatId===chatId
    const accepted=same?view.revision:undefined
    edited.current++
    setReview(undefined)
    setReason('')
    // 合并排队中的同聊天输入，不能让迟到的选择覆盖已输入文字，或在有冲突时把旧稿附到另一份修订。
    setEdit(latest=>{
      if (latest && (latest.scopeId!==scopeId || latest.chatId!==chatId)) return latest
      const revision=accepted??latest?.revision??edit?.revision??data.revision
      return {scopeId,chatId,revision,draft:{...(latest?.draft??draft),...next}}
    })
  }

  useEffect(()=>{
    const off=window.bandi.listen(()=>{
      // 失联立即作废在途消息，禁止自动重连引发写入。
      setReview(undefined)
      setReason('')
      active.current=undefined
      generation.current++
      setSwitching(false)
      setError(offline)
      setBusy(false)
    })
    void open()
    // 关闭或重载页面只释放本视图的待选引用，不触碰工作记录。
    const detach=()=>{
      const view=active.current
      if (view) void window.bandi.request({...view,op:'view.detach',requestId:crypto.randomUUID()})
    }
    window.addEventListener('pagehide',detach)
    return ()=>{off();window.removeEventListener('pagehide',detach)}
  },[])
  useEffect(()=>{
    // 过期后撤下曾经可用的确认入口。窗口休眠可能推迟定时器，点击时还会独立核对时限。
    if (!delivery) return
    const timer=setTimeout(()=>{
      setReview(undefined)
      setReason(expired)
    },Math.max(0,delivery.expiresAt-Date.now()))
    return ()=>clearTimeout(timer)
  },[delivery])
  useEffect(()=>{
    // 只跟踪服务明确标为运行中的本地尝试。失联、未知、切换与终态均停止，不借刷新触发写入。
    if (!running || error || switching) return
    let stopped=false
    // 短回答常在首轮 800 毫秒轮询前完成。仅在专用问答有在途消息时加快读取原快照。
    const interval=window.bandi.tools?100:window.bandi.codex?220:800
    let timer=setTimeout(refresh,interval)
    /** 一次仅查询一页，等待回包后再计时。编辑产生新修订时丢弃旧页，下次用最新订阅补齐。 */
    async function refresh() {
      const view=active.current
      if (!view || stopped) return
      try {
        // 自动保存已提交但回执未到时，服务可能已切到下一修订。此时旧修订的轮询会误报版本冲突。
        if (pending.current) return
        const requestId=crypto.randomUUID()
        const result=await window.bandi.request({...view,requestId,op:'chat.history'})
        if (stopped || active.current!==view || pending.current) return
        if (result.error) return failure(result.error)
        // 历史回包只更新进度和待核实数，不能替换未保存的文字或已选资料。
        const page=result.history,current=result.snapshot
        if (!page || !current || result.requestId!==requestId || !matches(view,result)) return failure()
        if (current.revision!==view.revision) return failure('REVISION_CONFLICT')
        setHistory(previous=>latestPage(previous,page))
        setData(previous=>previous&&previous.pending!==current.pending?{...previous,pending:current.pending}:previous)
      } catch {
        if (!stopped && active.current===view) setError(previous=>previous||offline)
      } finally {
        if (!stopped) timer=setTimeout(refresh,interval)
      }
    }
    return ()=>{stopped=true;clearTimeout(timer)}
  },[running,error,switching,data?.chatId])
  useEffect(()=>{
    // 短暂合并连续编辑。失联、保存中或正切换时暂停计时。
    if (!edit || busy || error) return
    const timer=setTimeout(()=>{
      saving.current=true
      void run().catch(()=>setReason('草稿尚未保存')).finally(()=>{saving.current=false})
    },500)
    return ()=>clearTimeout(timer)
  },[edit,busy,error])
  useEffect(()=>{
    if (!queued || busy) return
    setQueued(undefined)
    if (!error && queued.generation===generation.current && queued.edited===edited.current) void send(queued.folder)
  },[queued,busy,error])
  // 受理前可能已送达，不能和未保存的个人编辑合成一句。已入库的未知尝试单独由服务计数。
  useExitDrafts('personal',()=>Number(!!edit))
  useExitDrafts('submitting',()=>Number(!!pending.current))
  useEffect(()=>{
    // 单纯重载不触发应用退出清单，仍须让用户核对上次未完的回合。
    if (!data?.pending) return
    const guard=(event:BeforeUnloadEvent)=>event.preventDefault()
    window.addEventListener('beforeunload',guard)
    return ()=>window.removeEventListener('beforeunload',guard)
  },[data?.pending])
  return {data,card,history,readHistory,error,incompatible:error===incompatible,busy,switching,open,run,draft,update,
    memorySelection,newChat:(mode:'personal'|'system'='personal')=>open(data,undefined,mode),
    agent,changeProject,projectPaths,questions,setQuestions,recentProject,tools,setTools,clientIssue,pathIssue,
    mainChat:!!window.bandi.tools && (!!data?.project||data?.title==='主会话'),
    sending:sending||!!queued,saving:saving.current,
    dirty:!!edit,reason,setReason,review,delivery,send,running,closeReview:()=>{setReview(undefined);setReason('')}}
}
