import {useState} from 'react'
import type {QueueAction,QueueGroup,QueueRow,QueueSignal} from '../shared/queue'
import type {Mutation} from './useQueue'

export type Controls={scopeId?:string,disabled:boolean,submit:(command:Mutation,lane?:string)=>void}
export type Choice={action:QueueAction|'follow',row:QueueRow,group:QueueGroup}|{action:'taskPause',group:QueueGroup}
type GroupProps=Controls&{group:QueueGroup,choose:(choice:Choice)=>void,selected?:Choice,
  hasDraft:(scopeId:string|undefined,lane:string)=>boolean,read?:(itemId:string)=>void,opened?:string}
export const actionNames={pause:'暂停',stop:'打断',resume:'恢复',retry:'重试',withdraw:'撤回',taskPause:'暂停任务',reconcile:'核对本机回执'}
const results:Record<QueueSignal,string>={done:'模拟完成',failed:'模拟失败',stopped:'模拟已停止',unknown:'模拟待核实',
  received:'模拟已接收',started:'模拟已启动',notStarted:'模拟未启动'}

/** 返回正整数输入框。确认后由 apply 按所见修订设置名额总数或追加任务次数，不预设上限。 */
export function Quantity({label,button,disabled,apply}:{
  label:string,button:string,disabled:boolean,apply:(value:number)=>void
}){
  const [text,change]=useState('')
  const count=Number(text)
  const valid=Number.isSafeInteger(count)&&count>0
  return <div className="row queueQuantity">
    <input type="number" aria-label={label} value={text} min={1} step={1} placeholder="填写" disabled={disabled}
      onChange={event=>change(event.target.value)}/>
    <button className="btn" disabled={disabled||!valid} onClick={()=>apply(count)}>{button}</button>
  </div>
}

/** 按 group 展示跨成员共享的任务额度。预留尚无确切结论，不能再次使用，普通问答只展示说明。 */
function Allowance({group,scopeId,submit,disabled}:GroupProps){
  const {budget,taskId,version}=group
  if(!taskId)return <p className="small">普通问答 · 单独受理，不计任务额度</p>
  return <div className="spread queueAllowance">
    <span>已用 {budget.used} / {budget.limit} 次　预留 {budget.held} 次</span>
    <Quantity key={budget.revision} label="追加调用数" button="追加额度" disabled={disabled}
      apply={amount=>submit({kind:'budget',scopeId,taskId,version,amount,revision:budget.revision})}/>
  </div>
}

/** 只为 row.signals 允许的模拟回执生成按钮。提交时绑定原条目和修订，不能把打断请求当作停止回执。 */
function Samples({row,scopeId,submit,disabled}:Controls&{row:QueueRow}){
  if(!row.signals.length)return null
  return <div className="row queueSignals">
    <small>模拟回执</small>
    {row.signals.map(signal=><button className="link" key={signal} disabled={disabled}
      onClick={()=>submit({kind:'sample',scopeId,itemId:row.itemId,token:row.token,signal})}>{results[signal]}</button>)}
  </div>
}

/** 同一会话共用一份未发稿。返回会话到展示条目的映射，让同一入口下每份旧稿只出现一次。 */
function draftAnchors({group,scopeId,hasDraft}:GroupProps){
  const targets=new Map<string,QueueRow>()
  if(!group.taskId)return targets
  for(const item of group.rows){
    if(!hasDraft(scopeId,item.lane))continue
    // 优先选可续发项，否则保留首个未决或需重试的回合。全部完成或撤回时在最后一条提供只读入口。
    const prior=targets.get(item.lane)
    if(!prior||item.canFollow||['已完成','已撤回'].includes(prior.status))targets.set(item.lane,item)
  }
  return targets
}

/** 入口随服务核验后的本步状态变化。等待名额时只查看已排队信息，审批和提问仍须进入实际回合。 */
function nativeLabel(row:QueueRow){
  if(row.native==='preview')return '核对执行'
  if(row.native==='armed')return '查看排队'
  if(row.status==='等待授权')return '核对授权'
  if(row.status==='等待用户')return '回答问题'
  return '查看回报'
}

/** 依照 row 的实际位置和可用动作展示回合。saved 只决定旧稿入口，可否续发仍由服务核定。 */
function QueueItem(props:GroupProps&{row:QueueRow,saved:boolean}){
  const {row,group,disabled,choose,selected,saved}=props
  const focused=props.opened===row.itemId||selected&&'row' in selected&&selected.row.itemId===row.itemId
  // 仅展示服务当前允许的短原文，不能从历史草稿补齐失权项或重复呈现首步已有目标。
  const preview=row.inputPreview
  const repeated=group.rows[0]===row&&(preview===row.title||preview===group.goal)
  return <section className="queueItem" data-queue-item={row.itemId} data-selected={!!focused} data-state={row.status}
    data-inbox-scope={group.scopeId} data-inbox-revision={row.revision}>
    <div className="spread"><b className="flex">{row.title}</b><span className="pill">{row.status}</span></div>
    <p>{row.executor} · {row.engine} · 尝试 {row.attempts} 次
      {row.position>0&&<span className="queuePlace">同会话第 {row.position} 位</span>}</p>
    {preview&&!repeated&&<p className="excerpt queueExcerpt">{preview}</p>}
    {row.reason&&<p className="queueReason">{row.reason}</p>}
    <div className="spread">
      <small>{row.since&&new Date(row.since).toLocaleString('zh-CN')}</small>
      <div className="row queueButtons">
        {row.native&&props.read&&<button className="link" disabled={disabled}
          onClick={()=>props.read!(row.itemId)}>{nativeLabel(row)}</button>}
        {row.reading&&props.read&&<button className="link" disabled={disabled}
          onClick={()=>props.read!(row.itemId)}>{row.reading==='receipt'?'核对只读签收':row.reading==='result'?'查看答复':group.taskId?'核对只读步骤':'核对普通问题'}</button>}
        {row.canFollow&&<button className="link" disabled={disabled}
          onClick={()=>choose({action:'follow',row,group})}>下一条</button>}
        {saved&&!row.canFollow&&<button className="link" disabled={disabled}
          onClick={()=>choose({action:'follow',row,group})}>查看未发稿</button>}
        {row.actions.map(action=><button className="link" disabled={disabled} key={action}
          onClick={()=>choose({action,row,group})}>{actionNames[action]}</button>)}
      </div>
    </div>
    <Samples {...props}/>
  </section>
}

/** 沿用已确认的任务卡层级。普通问答无交付人和追加额度，角色身份不能通过相同显示名推断。 */
export function QueueCard(props:GroupProps){
  const {group,choose,disabled}=props
  const {taskId,lead,delivery}=group
  const anchors=draftAnchors(props)
  return <article className="reviewBox queueCard" data-queue-task={taskId??''}>
    <div className="spread">
      <small className="flex">{group.scope}{taskId&&<span title={taskId}> · {taskId.slice(0,8)} · v{group.version}</span>}</small>
      <span className="pill">{group.status}</span>
    </div>
    <div className="spread">
      <h3 className="flex">{group.goal}</h3>
      {taskId&&group.canPause&&<button className="link" disabled={disabled}
        onClick={()=>choose({action:'taskPause',group})}>暂停任务</button>}
    </div>
    {taskId&&<p className="queueOwner">{lead&&group.sameOwner?'项目跟进与交付　'+delivery:
      (lead?'项目跟进　'+lead+'　·　':'')+'交付人　'+delivery}</p>}
    <Allowance {...props}/>
    {group.rows.map(row=><QueueItem key={row.itemId} {...props} row={row} saved={anchors.get(row.lane)===row}/>)}
  </article>
}
