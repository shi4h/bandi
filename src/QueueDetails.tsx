import {useState} from 'react'
import type {QueueAnswer,QueueRow,QueueView} from '../shared/queue'
import {actionNames,type Choice,type Controls} from './QueueCards'
import {QueueNative} from './QueueNative'
import {NativeRunPanel} from './NativeRunPanel'

type Restored=NonNullable<QueueAnswer['restored']>
type Details=Controls&{view:QueueView,choice?:Choice,opened?:string,back:()=>void}
type Draft={body:string,returned?:string}
const drafts=new Map<string,Draft>()
const recovering=new Map<string,Restored>()

/** 关闭队列面板不会清空本窗草稿。退出时按会话分别统计，撤回正文与用户已有编辑冲突时两份都可能丢失。 */
export function unsavedQueue(){
  let count=drafts.size
  for(const draft of drafts.values())if(draft.returned)count++
  return count
}

/** 返回窗口内的草稿键。scopeId 缺省代表主会话入口，lane 缺省代表普通问题，二者分别隔离。 */
function key(scopeId?:string,lane?:string){
  return JSON.stringify([scopeId??null,lane??null])
}

/** 卡片只需知道当前入口的未发稿是否存在，不把草稿原文拼进服务返回的队列摘要。 */
export function hasDraft(scopeId:string|undefined,lane:string){
  return !!drafts.get(key(scopeId,lane))?.body
}

/** 按撤回回执 item 的会话找回原文。若入口已有未发稿，将原文单独暂存，等用户决定是否追加。 */
export function restore(scopeId:string|undefined,item:Restored){
  const address=key(scopeId,item.question?undefined:item.lane)
  const previous=drafts.get(address)?.body??''
  drafts.set(address,previous?{body:previous,returned:item.body}:{body:item.body})
  recovering.set(key(scopeId),item)
}

/** 用提交时的 body 比对同一入口和会话。回执到达前若用户已改稿，返回 false，保留新稿和编辑位置。 */
export function release(scopeId:string|undefined,lane:string|undefined,body:string){
  const address=key(scopeId,lane)
  if(drafts.get(address)?.body!==body)return false
  drafts.delete(address)
  return true
}

/** 返回当前入口尚待用户处理的撤回回执。面板重开后仍须先处理它，避免被下一条撤回覆盖。 */
export function recovery(scopeId?:string){
  return recovering.get(key(scopeId))
}

/** 只编辑本次识别的会话。reading 表明受控问题只先登记，任务后续使用原步骤的固定配置，不允许手填引擎。 */
function Compose({scopeId,row,disabled,submit,readOnly,reading}:Controls&{row?:QueueRow,readOnly?:boolean,reading?:true}){
  const address=key(scopeId,row?.lane)
  // 回执到达时重建输入框会打断继续输入。显示窗口内最新草稿，只有受理回执与原文匹配时才清空。
  const [,redraw]=useState(0)
  const body=drafts.get(address)?.body??''
  /** 每次编辑都保留在当前窗口。回车和输入法选词只编辑，不触发发送。 */
  function edit(text:string){
    if(text)drafts.set(address,{body:text})
    else drafts.delete(address)
    redraw(n=>n+1)
  }
  /** 提交只携带已选对象和所见修订。配置、占用和权限都由服务重新核对。 */
  function send(){
    if(readOnly||disabled||row&&!row.canFollow)return
    if(row)submit({kind:'follow',scopeId,itemId:row.itemId,token:row.token,body},row.lane)
    else if(!scopeId)submit({kind:'question',body})
  }
  return <div className="queueCompose">
    {!row&&<><h3>普通问答</h3><p className="small">{reading?
      '只在本机登记虚构问题，不建任务。选中原题核对后再发送。':'单独受理，申请并发名额，不建任务。'}</p></>}
    <textarea rows={3} aria-label={row?'下一条内容':'普通问题'} maxLength={8000} value={body} readOnly={readOnly}
      placeholder={row?'写给同一步骤的下一条…':'问一个独立的问题…'} onChange={e=>edit(e.target.value)}/>
    {readOnly?<small>仅可复制未发内容。不会随恢复或重试发出。</small>:<div className="spread"><small>本窗口保留未发稿</small>
      <button className="btn primary" disabled={disabled||!body.trim()} onClick={send}>{row?'加入队列':'受理问题'}</button>
    </div>}
  </div>
}

/** 原步骤已不可续发时只提供原文选取，绝不将撤回内容转发至另一任务或新任职。 */
function Returned({scopeId,view,item,finish}:{scopeId?:string,view:QueueView,item:Restored,finish:(next?:Choice)=>void}){
  const address=key(scopeId,item.question?undefined:item.lane)
  const draft=drafts.get(address)!
  const group=view.groups.find(g=>g.rows.some(r=>r.lane===item.lane&&r.canFollow))
  const row=group?.rows.find(r=>r.lane===item.lane&&r.canFollow)
  // 个人范围即使能看见原提问，只有主会话可以再次提出，不能把撤回内容自动带到另一入口。
  const orphan=item.question?!!scopeId:!row
  const merged=[draft.body,draft.returned].join('\n')
  /** append 由用户明确选择，超长时禁止追加。处理后仅返回原会话可续发的条目，否则退回队列。 */
  function resolve(append:boolean){
    drafts.set(address,{body:append?merged:draft.body})
    recovering.delete(key(scopeId))
    finish(group&&row?{action:'follow',group,row}:undefined)
  }
  return <>
    <h3>已撤回到草稿</h3>
    <p className="explain">点选原文后按 Ctrl+C 复制。</p>
    <textarea aria-label="撤回原文" value={item.body} readOnly rows={3} onFocus={event=>event.currentTarget.select()}/>
    {orphan&&<p className="warm">{item.question?'请复制原文，回到主会话重新提问。':
      '原步骤已不能接收下一条，请复制原文并回到分工重新拟定。'}</p>}
    {draft.returned?<><p>本会话已有未发草稿</p>
      <textarea aria-label="已有草稿" value={draft.body} readOnly rows={3} onFocus={event=>event.currentTarget.select()}/>
      {merged.length>8000&&<p className="warm">合并后超过 8000 字，请先复制原文。</p>}
      <div className="row queueButtons">
        <button className="btn" onClick={()=>resolve(false)}>保留原草稿</button>
        <button className="btn primary" disabled={merged.length>8000} onClick={()=>resolve(true)}>追加到草稿</button>
      </div></>:<button className="btn" onClick={()=>resolve(false)}>{orphan?'返回队列':'查看草稿'}</button>}
  </>
}

const effects={
  stop:'先请求打断。收到明确的停止回执前仍保留占用，后续工作暂停。',
  pause:'暂停此项，等待它的工作不能提前开始。',
  taskPause:'暂停本任务的等待项，向执行中各项申请停止。未核实前保留占用，其他任务不受影响。',
  reconcile:'只核对本机保存的原回执。仅有完整终态的只读回合可结算，缺证时仍保留占用。不会联系客户端、重新发送或恢复后续工作。',
  resume:'请核对原配置与权限。恢复后继续等待前序及名额，不自动重发失败的操作。',
  retry:'请核对原配置和已发生的影响。不会自动更换执行者或引擎。新尝试可能重复原操作，启动时另计一次调用。',
  withdraw:'只撤回尚未启动的内容，原文会回到本窗口的对应草稿。'
}

/** 用最新 view 核对原选择 choice 的范围、任务版本及修订，失效时移除确认入口，保留原会话未发稿。 */
function Preview({choice,scopeId,disabled,submit,back,view}:Details&{choice:Choice}){
  const {group,action}=choice
  const row='row' in choice?choice.row:undefined
  const current=view.groups.find(g=>g.taskId===group.taskId&&g.scopeId===group.scopeId&&
    (!row||g.rows.some(item=>item.itemId===row.itemId)))
  // 他窗已发出打断或更新配置时，应展示最近核实的状态，同时把本次查看的旧文字留在原会话。
  const latest=current?.rows.find(item=>item.itemId===row?.itemId)
  const stale=!current||group.version!==current.version||(row?
    latest?.token!==row.token:current.token!==group.token)
  // 即使旧稿仍在，已停止或待核实的条目也只允许查看，不能借恢复或重试把文字送出。
  const blocked=stale||!latest?.canFollow
  const title=action==='follow'?(blocked?'未发稿':'下一条'):actionNames[action]
  const unsent=group.taskId&&row&&drafts.get(key(scopeId,row.lane))?.body
  // 撤回一条排队文字并不一定暂停整步。服务明确给出空影响时保留空清单，不能误套打断的下游。
  const affected=action==='withdraw'?row?.withdrawImpact??row?.impact:row?.impact
  // 任务暂停只列本任务当前仍可暂停、打断或待核实的项，单项操作采用服务计算的后续影响。
  const impact=affected??group.rows.filter(r=>r.actions.includes('pause')||r.actions.includes('stop')||
    r.signals.some(signal=>signal!=='received')).map(r=>r.title+' · '+r.status)
  /** 确认整项暂停需提交原任务版本及整组修订，单项动作只提交原回合修订。打断不直接释放占用。 */
  function confirm(){
    if(action==='taskPause'&&group.taskId){
      submit({kind:'taskPause',scopeId,taskId:group.taskId,version:group.version,token:group.token})
    }else if(row&&action!=='taskPause'&&action!=='follow'){
      submit({kind:'act',scopeId,itemId:row.itemId,token:row.token,action})
    }
  }
  return <>
    <div className="spread"><h3>{title}</h3><button className="link" onClick={back}>返回队列</button></div>
    <small>{group.scope} · {group.goal}</small>
    {row&&<div className="queueTarget">
      <b>{row.title}</b><p>固定配置　{row.executor} · {row.engine}</p>
      {latest&&<p>{latest.status}{latest.position>0&&' · 同会话第 '+latest.position+' 位'}</p>}
      {latest?.reason&&<p className="explain">{latest.reason}</p>}</div>}
    {unsent&&action!=='follow'&&<details>
      <summary>本会话未发稿 · 不随此次操作发出</summary>
      <textarea rows={3} aria-label="本会话未发稿" readOnly value={unsent}/>
    </details>}
    {stale&&<p className="warm">原条目已变化，请返回队列重新选择。</p>}
    {view.native&&choice.action==='follow'&&!blocked&&<p className="explain">
      仅登记同一步骤的下一条只读问题。前序完成后，另行核对和确认发送。修改分工请回原任务追加要求。</p>}
    {view.native&&(choice.action==='resume'||choice.action==='retry')&&<p className="explain">
      本次只恢复排队，重新核对输入并确认后才会执行。</p>}
    {view.native&&choice.action==='reconcile'&&<p className="explain">
      本机并发已占用 {view.occupied} / {view.capacity}。其他独立任务可在主会话的执行队列调整名额，仍需避开占用中的目录。</p>}
    {/* 变更后保留本人正在编辑的文字和焦点，只禁止沿原修订发出。 */}
    {choice.action==='follow'?
      <Compose scopeId={scopeId} row={choice.row} readOnly={blocked} disabled={disabled} submit={submit}/>:!stale&&<>
        <p className="warm">{effects[choice.action]}</p>
        <h4>影响范围</h4>
        {impact.length?impact.map((text,i)=><p key={i}>{text}</p>):<p>仅当前条目</p>}
        <button className="btn primary" disabled={disabled} onClick={confirm}>确认{title}</button>
      </>}
  </>
}

/** 右栏优先处理撤回冲突，再显示用户选择的核对页。未选择时按服务序号回看事件，回报不改变收件对象。 */
export function QueueDetails(props:Details&{finish:(next?:Choice)=>void}){
  const {choice,scopeId,view,finish,opened,back}=props
  const removed=recovery(scopeId)
  if(removed)return <Returned scopeId={scopeId} view={view} item={removed} finish={finish}/>
  if(choice)return <Preview {...props} choice={choice}/>
  if(view.native&&opened){
    // 每次都从最新快照按工作号定位。改版、冻结或撤回时撤下正文和许可，不能用同名任务补位。
    const group=view.groups.find(item=>item.rows.some(row=>row.itemId===opened))
    const row=group?.rows.find(item=>item.itemId===opened)
    return <>
      <div className="spread"><h3>{row?.native==='preview'?'核对执行':'本步执行'}</h3>
        <button className="link" onClick={back}>返回队列</button></div>
      {group&&row?<><small>{group.scope} · {group.goal} · v{group.version}</small>
        {row.actions.includes('reconcile')&&<p className="warm">原回合待核实。可在左侧选择“核对本机回执”。仅刷新回报不会释放名额，请勿重复发送。</p>}
        {row.native==='activity'?<NativeRunPanel key={row.itemId} group={group} row={row}/>:
          row.native==='preview'?<QueueNative key={row.token} {...props} group={group} row={row}/>:
          <div className="queueTarget">
            <b>{row.title}</b><p>{row.executor} · {row.engine}</p>
            {row.native==='armed'&&row.status!=='等待调度'&&<p>已确认本步。在核对有效期内，条件满足后会按顺序领取。</p>}
            <p role="status">{row.status}　{row.reason}</p>
          </div>}
      </>:<p className="warm">原工作已变更，请返回队列重新选择。</p>}
    </>
  }
  return <>
    {/* 主会话可以单独受理纯文字，项目队列不能替主会话创建普通问题。 */}
    {!scopeId&&!view.native&&<Compose {...props} reading={view.reading}/>}
    {view.native&&<p className="explain">选择左侧步骤，核对本次发送或查看实际回报。未确认的工作不会启动。</p>}
    <h3>队列记录</h3>
    {!view.events.length&&<p className="explain">{view.reading||view.native?'暂无执行回执。':'暂无模拟回执。'}</p>}
    {view.events.slice().sort((a,b)=>b.seq-a.seq).map(event=><div key={event.seq} className="source">
      <b>{event.title} · {event.label}</b>
      <p>{event.detail}</p>
      <small>第 {event.seq} 条 · {new Date(event.at).toLocaleString('zh-CN')}</small>
    </div>)}
  </>
}
