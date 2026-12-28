import {useLayoutEffect,useRef,useState} from 'react'
import {ArrowDown,ArrowUp,ChevronRight} from 'lucide-react'
import {inboxLabels,type InboxKind} from '../shared/inbox'
import {briefLevels,type BriefCard,type BriefDue,type BriefDuration,type BriefImpact,
  type BriefItem,type BriefLevel,type BriefRisk,type BriefTask,type BriefWait} from '../shared/brief'
import {deadlineTime,elapsed,explainOrder} from '../shared/briefOrder'
import {DecisionPanel} from './DecisionPanel'
import type {BriefDesk} from './briefModel'

type Props={desk:BriefDesk,card:BriefCard,name:string,index:number,count:number}
const statuses={unknown:'未知',partial:'仅可见部分',full:'完整可见'}
const risks:Record<BriefRisk,string>={...inboxLabels,external:'等待外部确认',queued:'排队中',paused:'已暂停',
  stopped:'已核实停止',dependency:'等待前序'}
const waits:Record<BriefWait,string>={user:'等我',ai:'AI 执行中',external:'等外部',unknown:'等待方未知'}

/** 仅展示明确记录的本地日历时间和原偏移。缺时区或日期无效与从未设置须分开，不借本机时钟推测。 */
function dueText(due?:BriefDue) {
  if (due?.state==='unset') return '未设置'
  if (due?.state!=='known'||deadlineTime(due)===undefined) return '未知'
  return due.at.replace('T',' ').replace(/(\d\d:\d\d):00(?:\.0+)?(?=Z|[+-])/,'$1')
    .replace(/(Z|[+-]\d\d:\d\d)$/u,offset=>offset==='Z'?' UTC':' UTC'+offset)
}

/** 等待只取快照的本轮累计值，不在窗口中继续增加。不到一分钟保留短等待，执行中不能误报零分钟。 */
function durationText(duration?:BriefDuration) {
  if (duration?.state==='none') return '未在等待'
  const ms=elapsed(duration)
  if (ms===undefined) return '等待时长未知'
  if (ms<60000) return ms===0?'刚开始等待':'已等不到 1 分钟'
  const minutes=Math.floor(ms/60000)
  // 分钟以下不做时长承诺，跨日仍保留余下小时与分钟，避免两个时长看似相同却顺序不同。
  const units=[Math.floor(minutes/1440)+' 天',Math.floor(minutes/60)%24+' 小时',minutes%60+' 分钟']
  return '已等 '+units.filter(part=>!part.startsWith('0 ')).join(' ')
}

/** 将已指定、已确认与纯建议分别标注。用户未明确确认时，建议不能被理解成排序依据。 */
function impactText(impact?:BriefImpact) {
  if (!impact||!('level' in impact)) return impact?.source==='unset'?'影响未设置':'影响未知'
  const source={user:'用户指定',confirmed:'用户已确认',suggested:'Bot 建议，未确认'}[impact.source]
  return briefLevels[impact.level]+'（'+source+'）'
}

/** 统计只针对本项目可见部分，分类沿用工作总览。权限不全时无法把没有可见决定表述为全项目零项。 */
function totals(card:BriefCard) {
  if (card.state==='partial'&&!card.todo) return '可见范围内暂无待决定项'
  if (card.todo===undefined) return '待决定数未知'
  // 总览将失败、主动停止和可恢复的暂停归为同一类。只选数量时须涵盖三者，不能把主动停止误报为执行错误。
  const details=Object.entries(card.counts??{}).filter(([,n])=>n>0)
    .map(([kind,n])=>(kind==='failure'?'异常、暂停或停止':inboxLabels[kind as InboxKind])+' '+n)
  return (card.state==='partial'?'可见范围内 ':'')+card.todo+' 项待决定'+(details.length?'（'+details.join('、')+'）':'')
}

/** 项目最近期限与排序代表项可属于不同任务。只有明确相同时才合并显示，不把其他任务的期限配给代表项。 */
function facts(card:BriefCard,item?:BriefItem) {
  const summary=[],basis=[]
  const has=(field:BriefCard['fields'][number])=>card.fields.includes(field)
  if (has('todo')) summary.push(totals(card))
  // 两处都未设期限时只显示一次。项目最近期限与代表项不同时仍各自标明，不能把早期截止拼到高影响事项。
  const same=card.nearest?.state==='known'&&item?.due?.state==='known'&&card.nearest.at===item.due.at||
    card.nearest?.state==='unset'&&item?.due?.state==='unset'
  if (has('due')&&!same) summary.push('项目最近截止时间 '+dueText(card.nearest))
  // 一组依据严格来自同一引用，按授权逐项取用。没有代表项时不拼出假想的任务或阻塞状态。
  if (item) {
    if (has('risk')) basis.push(item.risk?risks[item.risk]:'阻塞原因未知')
    if (has('wait')) basis.push(waits[item.wait??'unknown'])
    if (has('impact')) basis.push(impactText(item.impact))
    if (has('due')) basis.push((same&&item.due?.state==='known'?'最近截止时间 ':'截止时间 ')+dueText(item.due))
    if (has('duration')) basis.push(durationText(item.duration))
  }
  return {summary:summary.join(' · '),basis:basis.join(' · ')}
}

/** 只调整当前代表任务的影响。项目内编号和版本让用户核对对象，选择等级与最终确认明确分开。 */
function Impact({name,task,current,confirm,close}:{
  name:string,task:BriefTask,current?:BriefImpact,confirm:(level:BriefLevel)=>void,close:()=>void
}) {
  const [level,change]=useState<BriefLevel|''>('')
  return <DecisionPanel title="调整任务影响" busy={false} close={close}>
    <div className="choices briefImpact">
      <h3>{name} · 任务 #{task.number} · v{task.version}</h3>
      <p className="explain">当前影响　{impactText(current)}</p>
      <label>任务影响级别
        <select value={level} onChange={event=>change(event.target.value as BriefLevel|'')}>
          <option value="">请选择</option>
          {Object.entries(briefLevels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <p className="scopeNote">确认后只更新这项任务的影响，供简报比较。不改变执行顺序、任务依赖或审批状态。</p>
    </div>
    <div className="row footer">
      <button className="btn" onClick={close}>取消</button>
      <button className="btn primary" disabled={!level} onClick={()=>level&&confirm(level)}>确认影响</button>
    </div>
  </DecisionPanel>
}

/** 每行只绑定本次查看的单项目快照。没有原任务和授权依据时不能调整影响，原请求必须走重新核验的入口。 */
export function BriefRow({desk,card,name,index,count}:Props) {
  const root=useRef<HTMLElement>(null)
  const [editing,edit]=useState(false)
  const {state,scopeId}=card
  const item=state==='unknown'?undefined:card.item
  // 即便服务带有额外任务标识，未选择影响也不展示任务编号或调整按钮。
  const task=card.fields.includes('impact')?item?.task:undefined
  const {summary,basis}=facts(card,item)
  const showRule=item&&card.fields.some(field=>field!=='todo'&&field!=='risk')
  const at=new Date(card.at)
  const returning=desk.focusId===scopeId
  useLayoutEffect(()=>{
    if (!returning) return
    // 只在从原项目返回到仍有查看权的卡片时恢复焦点，不能再次打开原请求。
    root.current?.focus({preventScroll:true})
    root.current?.scrollIntoView({block:'center'})
  },[returning])
  /** 使用当前行原有的查看凭据确认，重排或跳转不能触发此动作。服务重验失败后由页面提示重新查询。 */
  function confirm(level:BriefLevel) {
    if (!task) return
    edit(false)
    desk.impact(card,level)
  }
  return <article className="briefRow" data-brief-scope={scopeId} ref={root} tabIndex={-1} aria-label={name}>
    <div className="spread">
      <div className="row flex"><h3>{name}</h3><span className={state==='full'?'pill':'pill a'}>{statuses[state]}</span></div>
      <small>统计于 {Number.isNaN(at.getTime())?'未知时间':at.toLocaleString('zh-CN')}</small>
    </div>
    {state!=='unknown'&&<>
      {summary&&<p>{summary}</p>}
      {basis&&<p><b>代表事项{task&&' · 任务 #'+task.number+' v'+task.version}</b>　{basis}</p>}
      {!item&&!summary&&<p>暂无可见事项。</p>}
      {showRule&&<p className="small">建议依据　{explainOrder(card,card.fields)}</p>}
    </>}
    <div className="spread briefTools">
      <div className="row">
        {item?.ref&&<button className="link row" onClick={()=>desk.open(card,true)}>查看原请求<ChevronRight/></button>}
        {state!=='unknown'&&<button className="link" onClick={()=>desk.open(card,false)}>进入项目</button>}
        {task&&<button className="link" onClick={()=>edit(true)}>调整影响</button>}
        <button className="link" onClick={()=>desk.revoke(scopeId)}>移除本次授权</button>
      </div>
      <div className="row">
        <button className="btn" disabled={!index} aria-label={name+'上移'} onClick={()=>desk.move(scopeId,-1)}><ArrowUp/>上移</button>
        <button className="btn" disabled={index===count-1} aria-label={name+'下移'} onClick={()=>desk.move(scopeId,1)}><ArrowDown/>下移</button>
      </div>
    </div>
    {editing&&task&&<Impact name={name} task={task} current={item?.impact} confirm={confirm} close={()=>edit(false)}/>}
  </article>
}
