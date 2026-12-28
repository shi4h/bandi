import {useRef,useState} from 'react'
import {CheckCircle2,FileText} from 'lucide-react'
import type {TaskDraft,TaskInput} from '../desktop/task'
import type {Snapshot,TaskStatus} from '../shared/local'
import {DecisionPanel,useDecision,type CardProps} from './DecisionPanel'
import {WorkPanel} from './WorkPanel'
import {useExitDrafts} from './useExitDrafts'

type Props=CardProps & {initial:TaskStatus}
type Source=TaskDraft['sources'][number]

/** 逐一核实原件和选区。相同名称不能替代同一版本，也不能沿用顺序被替换的引用。 */
function sameSource(shown:Source,actual?:Source) {
  return actual?.id===shown.id&&actual.version===shown.version&&actual.name===shown.name&&actual.location===shown.location
}

/** 仅在用户打开一条定稿时检查服务给出的临时提议。无完整提议则继续原表单，不从问答推断任务内容。 */
function shortcut(status:TaskStatus,item:CardProps['item'],data:Snapshot) {
  const {quick,offer}=status
  if (status.work||status.draft||status.revision!==0||!quick||quick.revision!==0||
      !offer?.model||offer.allowance<=0||offer.reviewId) return
  // 原回答与现任职必须仍然对应。展示和提交均用这次提议明确列出的部分。
  if (item.state!=='completed'||quick.attemptId!==item.attemptId||quick.message!==item.text||quick.engine!==item.engine||
      quick.owner!==data.botId||quick.permission!==data.permission||data.skill!=='organize'||
      quick.skillRevision!==data.skillRevision||!quick.goal.trim()||!quick.criteria.trim()) return
  // 下标和原件一一对应，拒绝空集、重复或另一条回答中的同名材料。
  if (!quick.indices.length||quick.indices.length!==quick.sources.length||
      new Set(quick.indices).size!==quick.indices.length||
      !quick.indices.every((index,i)=>sameSource(quick.sources[i],item.sources[index]))) return
  return quick
}

/** 首次保存只允许修订号由 0 升至 1。选择器返回后再逐项复查，禁止把旧核对号绑到新材料或配置上。 */
function sameDraft(shown:TaskDraft,status:TaskStatus,revision:number) {
  const actual=status.draft
  if (!actual||status.revision!==revision||actual.revision!==revision||actual.attemptId!==shown.attemptId||
      actual.message!==shown.message||actual.goal!==shown.goal||actual.criteria!==shown.criteria) return false
  // 确认范围也包含负责人、能力、权限和引擎，不只比较正文。
  if (actual.owner!==shown.owner||actual.permission!==shown.permission||actual.skillRevision!==shown.skillRevision||
      actual.engine!==shown.engine||actual.indices.length!==shown.indices.length||
      actual.sources.length!==shown.sources.length) return false
  return shown.indices.every((index,i)=>actual.indices[i]===index&&sameSource(shown.sources[i],actual.sources[i]))
}

/** 用服务核验的单条答复还原可编辑字段。保存只提交选区下标，不能把历史正文作为新授权。 */
export function TaskPanel({workspace:w,item,initial,close}:Props) {
  const {error,request}=useDecision(w)
  const d=w.data!
  const [status,setStatus]=useState(initial)
  const {draft:saved,offer,work}=status
  const quick=shortcut(status,item,d)
  const shown=saved??quick
  // 关闭或重新打开卡片都要重选原件。核对编号仅接受本次主动复核返回的值。
  const [reviewId,setReviewId]=useState<string>()
  const [notice,setNotice]=useState('')
  const [changed,setChanged]=useState(false)
  const confirming=useRef(false)
  const [editing,setEditing]=useState(!shown)
  const [goal,setGoal]=useState(shown?.goal??'')
  const [criteria,setCriteria]=useState(shown?.criteria??'')
  const [owner,setOwner]=useState(shown?.owner??d.botId)
  // Gemini 仅为个人问答引擎。新建任务草稿需在现有任务引擎中单独选择。
  const initialEngine=shown?.engine??(item.engine==='Gemini'?'Codex':item.engine)
  const [engine,setEngine]=useState<TaskInput['engine']>(initialEngine)
  const [indices,setIndices]=useState(shown?.indices??item.sources.map((_,index)=>index))
  const attemptId=item.attemptId
  const revision=saved?.revision??initial.revision
  // 展开快捷草案没有改变内容。仅相对原草案的实际改动需要离开提醒，保存成功后不再计入。
  useExitDrafts('plan',()=>Number(editing&&(goal!==(shown?.goal??'')||criteria!==(shown?.criteria??'')||
    owner!==(shown?.owner??d.botId)||engine!==initialEngine||
    JSON.stringify(indices)!==JSON.stringify(shown?.indices??item.sources.map((_,index)=>index)))))

  /** 主动退回编辑即撤下旧核对。即使最后没有修改文字，也不复用之前的原件校验。 */
  function edit() {
    setReviewId(undefined)
    setNotice('')
    setEditing(true)
  }

  /** 编辑后的核对重新绑定草案版本，不保留删减前的摘要或引用。 */
  async function prepare() {
    const result=await request({op:'task.prepare',input:{attemptId,revision,goal,criteria,owner,engine,indices}})
    if (result?.status) {
      setStatus(result.status)
      setEditing(false)
    }
  }

  /** 逐次对照核对时的草案和接收方。试验与本机模拟的外发范围不同，不能凭相同模型别名互换。 */
  function checked(next:TaskStatus,expected:number,preparation?:{task?:TaskDraft}) {
    if (next.work) {setStatus(next);return false}
    // 直接保存回执与重新读取的状态必须指向同一版本。准备草案不能附送核对号，重复重选也不能复用旧号。
    const id=next.offer?.reviewId
    // 两步在同一次点击内完成，闭包里 quick 始终存在。必须从当前步骤判断能否接收新的核对号。
    const invalidId=id&&(!!preparation||id===offer?.reviewId)
    if (!shown||!offer||!sameDraft(shown,next,expected)||next.offer?.model!==offer.model||
        next.offer.trial!==offer.trial||next.offer.allowance!==offer.allowance||invalidId||
        (preparation?.task&&!sameDraft(shown,{revision:expected,draft:preparation.task},expected))) {
      // 对方更新后的方案必须重新打开核实，不能继续沿用当前窗口的核对结果或取消别人的修订。
      setNotice('核对内容已变化，请关闭后重新打开。')
      setChanged(true)
      return false
    }
    setStatus(next)
    return true
  }

  /** 快捷摘要只在主动核实原件时落入草案表。白名单字段与完整编辑入口相同，不提交原回答或文件内容。 */
  async function saveShortcut(draft:TaskDraft) {
    const {goal,criteria,owner,engine,indices}=draft
    const result=await request({op:'task.prepare',input:{attemptId,revision,goal,criteria,owner,engine,indices}})
    if (result?.status&&checked(result.status,revision+1,result)) return result.status.revision
  }

  /** 核实流程串行覆盖准备与原生选框。每次先废止旧核对号，只有本次选框返回的对应回执可以开启确认。 */
  async function review() {
    if (!shown||!offer||!offer.allowance||changed||editing||w.busy||confirming.current) return
    confirming.current=true
    setReviewId(undefined)
    setNotice('')
    try {
      // 临时提议没有可供重选的版本号。未获可靠的保存回执时不得打开系统选择器。
      const expected=quick?await saveShortcut(quick):saved?.revision
      if (!expected) return
      const {status:next}=await request({op:'task.review',input:{attemptId,revision:expected}})??{}
      if (!next||!checked(next,expected)) return
      // 取消重选保留一份可编辑草案，不能将之前选过的原件当作本次授权。
      if (next.offer?.reviewId) setReviewId(next.offer.reviewId)
      else setNotice('未核实原件，未生成初稿。')
    } finally {confirming.current=false}
  }

  /** 确认只提交本次核对编号，双击不能创建第二个任务。失去回执时不重发，重新打开会查询原任务。 */
  async function confirm() {
    if (changed || editing || !saved || !offer || !reviewId || reviewId!==offer.reviewId || offer.allowance<=0 ||
        w.busy || confirming.current) return
    confirming.current=true
    setReviewId(undefined)
    setNotice('正在确认任务…')
    try {
      const result=await request({op:'task.confirm',input:{attemptId,revision,reviewId}})
      if (result?.status) setStatus(result.status)
      setNotice(result?.status&&!result.status.work?'未取得任务状态，请关闭后重新查看。':'')
    } finally {confirming.current=false}
  }

  /** 取消只清当前回答上已保存的版本；首次填写尚未保存时直接返回。 */
  async function cancel() {
    if (!saved||await request({op:'task.cancel',input:{attemptId,revision}})) close()
  }
  // 已消费的版本仅能查看任务。保存失败也不退回可派发的旧草案。
  if (work) return <WorkPanel workspace={w} work={work} close={close} update={setStatus}/>
  return <DecisionPanel title="单步任务草案" close={close} busy={w.busy} error={error}>
    <div className="choices">
      <div className="spread"><span>{d.scope} · 资料整理 v{d.skillRevision}</span>
        <span className="pill a">{changed?'需重新核对':editing?'编辑中':quick?'快捷核对 · 未保存':'草案 v'+revision+' · 未派发'}</span></div>
      {editing?<fieldset disabled={w.busy}>
        <label>任务目标<textarea aria-label="任务目标" maxLength={2000} placeholder="希望交付什么？" value={goal}
          onChange={e=>setGoal(e.target.value)}/></label>
        <div className="spread">
          <label>交付负责人<select aria-label="交付负责人" value={owner} onChange={e=>setOwner(e.target.value)}>
            <option value="">请选择</option><option value={d.botId}>{d.bot}</option></select></label>
          <label>任务引擎<select aria-label="任务引擎" value={engine} onChange={e=>setEngine(e.target.value as TaskInput['engine'])}>
            <option>Codex</option><option>Antigravity</option></select></label>
        </div>
        <label>验收条件<textarea aria-label="验收条件" maxLength={2000} placeholder="怎样判断初稿符合要求？" value={criteria}
          onChange={e=>setCriteria(e.target.value)}/></label>
        <div className="source"><b>仅带入这条回答</b><p className="excerpt">{item.text}</p>
          {item.sources.map((source,index)=><label key={index} className="part">
            <input type="checkbox" checked={indices.includes(index)} onChange={e=>setIndices(e.target.checked?
              [...indices,index].sort((a,b)=>a-b):indices.filter(value=>value!==index))}/>
            {source.name} · {source.location} · {source.version.slice(0,10)}</label>)}
        </div>
      </fieldset>:shown&&<Summary draft={shown} bot={d.bot}/>}
      {!editing&&shown&&offer?<div className="taskOffer">
        <div className="spread"><b>{offer.trial?'第三方 HTTP 中转':'本机模拟'} · {offer.model}</b>
          <span>任务额度 {offer.allowance} 次</span></div>
        {/* 试验仅收取虚构选区，不能沿用模拟器的离线承诺。接收方与限制须在最后一次确认前可见。 */}
        {offer.trial?<div className="delivery">
          <p className="warm">仅限虚构资料验证。HTTP 明文传输可能暴露密钥和内容。</p>
          <p className="explain">仅发送任务目标、验收条件、选中回答和三处引用。原生只读，保留本人审批。未验证系统级隔离。</p>
        </div>:<p className="explain">仅核实本次所选原件。模拟生成不连接外部引擎，不修改文件或执行命令。</p>}
        <div className="spread">
          <button className="link row" disabled={w.busy||changed||!offer.allowance} onClick={review}>
            <FileText/>{shown.sources.length?'重选并核实原件':'核实任务输入'}</button>
          <span role="status">{reviewId?<span className="row verified"><CheckCircle2/>
            {shown.sources.length?'原件已核实':'输入已核实'}</span>:notice||(!offer.allowance?'任务额度不足':'')}</span>
        </div>
      </div>:<p className="explain">仅保存本地草案。引擎尚未通过验证，派发前还需核实所选原件。</p>}
    </div>
    <div className="footer row">
      {changed?<button className="link" disabled={w.busy} onClick={close}>关闭</button>:
        <button className="link" disabled={w.busy} onClick={cancel}>取消草案</button>}<span className="flex"/>
      {editing?<button className="btn primary" disabled={w.busy||!goal.trim()||!criteria.trim()||!owner}
        onClick={prepare}>核对草案</button>:<>
        <button className="btn" disabled={w.busy||changed} onClick={edit}>{quick?'展开完整草案':'修改草案'}</button>
        <button className="btn primary" disabled={w.busy||changed||!saved||!reviewId||reviewId!==offer?.reviewId||!offer.allowance}
          onClick={confirm}>确认并生成初稿</button>
      </>}
    </div>
  </DecisionPanel>
}

/** 快捷提议与已存草案显示相同的目标和引用，不能用聊天的临时引擎选择覆盖任务选择。 */
function Summary({draft,bot}:{draft:TaskDraft;bot:string}) {
  return <section className="reviewBox" aria-label="任务摘要">
    <h3 className="excerpt">{draft.goal}</h3>
    <div className="pair"><span className="field">交付负责人</span>{bot} · {draft.engine}</div>
    <div className="pair"><span className="field">验收条件</span><span className="excerpt">{draft.criteria}</span></div>
    <div className="pair"><span className="field">选中回答</span><span className="excerpt">{draft.message}</span></div>
    <div className="pair"><span className="field">本次引用</span>{draft.sources.length} 处</div>
    {draft.sources.map((ref,index)=><div className="pair" key={index}><FileText/>
      <span className="flex">{ref.name} · {ref.location}</span><small>{ref.version.slice(0,10)}</small></div>)}
  </section>
}
