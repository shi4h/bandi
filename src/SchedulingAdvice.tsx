import {useState} from 'react'
import {agentRoles} from '../shared/agent'
import {adviceMinimum,adviceWindow,scheduleKinds,type ScheduleAdvice} from '../shared/schedulingAdvice'

/** 在项目负责人下展示 advice（ScheduleAdvice[]，当前项目的调度建议）。clear（异步回调）
 * 由宿主清除本项目建议并刷新快照，返回是否成功。组件只展示统计与建议。 */
export function ScheduleHints({advice,clear}:{advice:ScheduleAdvice[];clear:()=>Promise<boolean>}) {
  const [status,setStatus]=useState<'idle'|'busy'|'failed'|'cleared'>('idle')
  /** 请求清除并反馈结果，返回 Promise<void>。等待回执期间锁定按钮，失败时保留重试入口。 */
  async function reset() {
    if(status==='busy')return
    setStatus('busy')
    try {setStatus(await clear()?'cleared':'failed')}
    catch {setStatus('failed')}
  }
  return <details style={{overflowWrap:'anywhere'}}>
    <summary style={{listStyle:'revert'}}>调度建议{advice.length?' · '+advice.length:''}</summary>
    {advice.length?<>
      {advice.map(item=><div key={item.kind} style={{marginBlock:6}}>
        <b>{scheduleKinds[item.kind]}</b>
        <p>{agentRoles[item.role]} · {item.engine} / {item.model||'默认模型'}</p>
        <p>{item.passed} 次通过，{item.failed} 次未通过。{item.reason}</p>
      </div>)}
      <p>按本项目最近 {adviceWindow} 个核验回合统计，手动分工优先。</p>
      <button type="button" className="link" disabled={status==='busy'} onClick={reset}>
        {status==='busy'?'正在清除…':'清除本项目调度建议'}
      </button>
      {status==='failed'&&<p role="alert" className="warm">清除失败，请重试。</p>}
    </>:<p role="status">{status==='cleared'?'已清除。':''}当前模型下，同类任务满 {adviceMinimum} 个可核实回合后显示建议。</p>}
  </details>
}
