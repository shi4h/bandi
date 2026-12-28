import {useState} from 'react'
import {useExitDrafts} from './useExitDrafts'
import {CalendarClock} from 'lucide-react'
import type {OrgAction,OrgAnswer} from '../shared/org'
import type {TaskCard} from '../shared/leadTasks'
import {deadlineTime} from '../shared/briefOrder'
import {DecisionPanel} from './DecisionPanel'

export type DeadlineIntent=Omit<Extract<OrgAction,{op:'deadline'}>,'requestId'|'scopeId'|'revision'>
type Schedule=NonNullable<TaskCard['schedule']>
type Props={card:TaskCard,schedule:Schedule,busy:boolean,request:(intent:DeadlineIntent)=>Promise<OrgAnswer|undefined>}

/** 取目标日期在本地日历上的时间与实际偏移。未来或过去可能适用另一套夏令时，不能套用今天的偏移。 */
function wallClock(date:Date) {
  const offset=-date.getTimezoneOffset()
  const local=new Date(date.getTime()+offset*60000).toISOString().slice(0,19)
  const magnitude=Math.abs(offset)
  const sign=offset<0?'-':'+'
  const zone=sign+String(Math.floor(magnitude/60)).padStart(2,'0')+':'+String(magnitude%60).padStart(2,'0')
  return {local,zone}
}

/** 原生输入没有时区。以本机时区解析后回读年月日和时分秒，拒绝日期溢出和夏令时跳过的本地时刻。 */
function parseDeadline(value:string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(value)) return
  const date=new Date(value)
  if (!Number.isFinite(date.getTime())) return
  // 回拨时重复的本地时刻可能有两个偏移。展示解析得到的明确偏移，用户确认的就是这一刻。
  const {local,zone}=wallClock(date)
  if (local!==(value.length===16?value+':00':value)) return
  const at=local+zone
  if (deadlineTime({state:'known',at})===date.getTime()) return at
}

/** 将原记录和即将确认的新时间按同一口径展示。区分尚未填写和无法核实，避免把未知当成可清除的空值。 */
function currentTime({due}:Schedule) {
  const instant=deadlineTime(due)
  if (instant===undefined) return {value:'',label:due.state==='unset'?'未设置':'未知'}
  const {local,zone}=wallClock(new Date(instant))
  return {value:local,label:local.replace('T',' ')+' UTC'+zone}
}

/** 打开时固定原任务和期限修订。只有当前版本未变化且用户另行确认，才能保存输入或明确清除原有日期。 */
function DeadlineEditor({card,schedule,busy,request,close}:Props&{close:()=>void}) {
  const [base]=useState({scopeId:card.scopeId,taskId:card.taskId,version:card.version,schedule})
  const original=currentTime(base.schedule)
  const [input,change]=useState(original.value)
  const [clearing,clear]=useState(false)
  // 仅比较本次输入和原版期限。关窗不能把清除意图当作已生效的决定。
  useExitDrafts('decision',()=>Number(input!==original.value||clearing))
  const [error,fail]=useState('')
  // 新快照改变了原版或期限时，不能让正在核对的表单自动取得新修订并覆盖另一窗口。
  const stale=base.scopeId!==card.scopeId||base.taskId!==card.taskId||base.version!==card.version||
    base.schedule.number!==schedule.number||base.schedule.revision!==schedule.revision
  const locked=busy||stale||!!error
  const at=parseDeadline(input)
  const unchanged=at?.slice(0,19)===original.value
  const canSave=clearing?base.schedule.due.state==='known':!!at&&!unchanged
  /** 清除只发送明确的空值。回执未明时关闭重查，禁止在原表单重发或根据后来版本推测成功。 */
  async function save() {
    if (locked||!canSave) return
    if (!clearing&&(!at||parseDeadline(input)!==at)) {
      fail('本地时间或时区已变化，请取消后重新核对。')
      return
    }
    // 仅提交当前任务的版本和期限修订，不能改分工、交付人或队列状态。
    const {taskId,scopeId,version}=base
    const value=clearing?null:at!
    const result=await request({op:'deadline',taskId,version,dueRevision:base.schedule.revision,at:value})
    const saved=result?.view?.cards.find(item=>item.scopeId===scopeId&&item.taskId===taskId&&item.version===version)?.schedule
    // 期限虽随项目一起返回，仍需逐项核对任务号、修订和该次决定的确切时间。
    if (!saved||saved.number!==base.schedule.number||saved.revision!==base.schedule.revision+1||
      (value===null?saved.due.state!=='unset':saved.due.state!=='known'||saved.due.at!==value)) {
      fail('无法核实本次保存，请取消并刷新原项目后核对。')
      return
    }
    close()
  }
  return <DecisionPanel title="任务截止时间" close={close} busy={busy}
    error={stale?'任务版本或截止时间已更新，请取消并刷新原项目。':error}>
    <div className="choices taskDeadlineEdit">
      <p className="small">{card.scopeName} · 任务 #{base.schedule.number} · 分工 v{base.version}</p>
      <h3>{card.title}</h3>
      <p>当前截止时间　{original.label}</p>
      <label>本地截止时间
        <input type="datetime-local" step="1" value={input} disabled={locked||clearing}
          onChange={event=>change(event.target.value)}/>
      </label>
      <p className="small">按本机时区 {Intl.DateTimeFormat().resolvedOptions().timeZone} 转换，保存所选时刻的时区偏移。</p>
      {clearing?<p className="warm">确认后清除此版任务的截止时间。</p>:
        at?<p>本次设置　{currentTime({...base.schedule,due:{state:'known',at}}).label}</p>:
          <p className="warm">请填写有效的本地日期和时间。留空不会清除原值。</p>}
      <p className="scopeNote">只记录本项目当前版本的期限，供简报比较。不改变任务版本、调度或审批。</p>
    </div>
    <div className="spread footer">
      <div>{base.schedule.due.state==='known'&&<button className="link" disabled={locked}
        onClick={()=>clear(!clearing)}>{clearing?'继续编辑':'清除截止时间'}</button>}</div>
      <div className="row">
        <button className="btn" disabled={busy} onClick={close}>取消</button>
        <button className="btn primary" disabled={locked||!canSave} onClick={save}>{clearing?'确认清除':'确认设置'}</button>
      </div>
    </div>
  </DecisionPanel>
}

/** 项目内序号与简报代表任务使用同一来源，便于返回原卡核对。只在用户点开后创建本地时间输入。 */
export function TaskDeadline(props:Props) {
  const [editing,edit]=useState(false)
  return <div className="spread taskDeadline">
    <span>任务 #{props.schedule.number}　·　截止时间　{currentTime(props.schedule).label}</span>
    <button className="link row" disabled={props.busy} onClick={()=>edit(true)}><CalendarClock/>截止时间</button>
    {editing&&<DeadlineEditor {...props} close={()=>edit(false)}/>}
  </div>
}
