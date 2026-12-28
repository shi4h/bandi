import {useState} from 'react'
import {useExitDrafts} from './useExitDrafts'
import type {MemoryItem} from '../desktop/memory'
import {DecisionPanel,useDecision,type CardProps,type Workspace} from './DecisionPanel'

const kinds={preference:'用户偏好',experience:'Bot 通用经验'}

/** 单独展示最终文字和来源。用户选择的规则与提问、回答、引用原文各自独立。 */
function Entry({entry}:{entry:MemoryItem}) {
  return <div className="reviewBox">
    <div className="spread"><b>{kinds[entry.kind]}</b>
      <span className="pill">{entry.state==='confirmed'?'已确认':'待确认'} · v{entry.revision}</span></div>
    <p className="msg">{entry.body}</p>
    <div className="pair"><span className="field">回答来源</span><span className="excerpt">{entry.source}</span></div>
  </div>
}

/** 仅列出服务端重新核实的已确认项。当前不装配到引擎，也不允许跨项目复用。 */
export function MemoryList({workspace:w}:{workspace:Workspace}) {
  const [entries,setEntries]=useState<MemoryItem[]>()
  const [selected,setSelected]=useState<string>()
  const {request,error}=useDecision(w)
  /** 由用户主动查看才查询，关闭时释放结果，下次不沿用旧授权。 */
  async function show() {
    if (!w.data) return
    const result=await request({op:'memory.list',botId:w.data.botId})
    if (result) {setSelected(undefined);setEntries(result.memories)}
  }
  /** 仅撤销用户复核的同一条有效记忆。成功后替换整个范围列表，不在页面推测结果。 */
  async function revoke({id,revision}:MemoryItem) {
    const result=await request({op:'memory.revoke',input:{id,revision}})
    if (result?.memories) {
      setSelected(undefined)
      setEntries(result.memories)
    }
  }
  return <>
    <button className="row" disabled={!w.data||!!w.error||w.busy} onClick={show}>查看记忆</button>
    {entries&&!w.error&&<DecisionPanel title="已确认记忆" close={()=>setEntries(undefined)} busy={w.busy} error={error}>
      <div className="choices">
        <b>{w.data?.scope} · {w.data?.bot}</b>
        {entries.length?entries.map(entry=><section key={entry.id}>
          <Entry entry={entry}/>
          {selected===entry.id?<div className="spread">
            <span className="warm">撤销后不再使用，无法追回已发送的内容。</span>
            <div className="row"><button className="btn" disabled={w.busy} onClick={()=>setSelected(undefined)}>保留</button>
              <button className="btn" disabled={w.busy} onClick={()=>revoke(entry)}>确认撤销</button></div>
          </div>:<button className="link" disabled={w.busy} onClick={()=>setSelected(entry.id)}>撤销记忆</button>}
        </section>):<p className="explain">暂无已确认的记忆</p>}
        <p className="explain">仅在本机保存，尚未用于模型问答。</p>
      </div>
    </DecisionPanel>}
  </>
}

/** 独立决定卡只允许人工填写和核对。取消、关闭和其他工作完成都不能使提议生效。 */
export function MemoryPanel({workspace:w,item,close}:CardProps) {
  const d=w.data!
  const {request,error}=useDecision(w)
  const [proposal,setProposal]=useState<MemoryItem>()
  const [editing,setEditing]=useState(true)
  const [body,setBody]=useState('')
  const [kind,setKind]=useState<MemoryItem['kind']>('preference')
  // 仅点修改或改回原提议时没有未保存的变化。对照最近一次已核对版本，退出清单不替本人确认记忆。
  useExitDrafts('decision',()=>Number(editing&&(body!==(proposal?.body??'')||kind!==(proposal?.kind??'preference'))))
  /** 原回答只用于定位，重新核对后必须用最新修订作决定。 */
  async function preview() {
    const input={attemptId:item.attemptId,revision:proposal?.revision??0,botId:d.botId,kind,body}
    const result=await request({op:'memory.propose',input})
    if (!result?.memory) return
    setProposal(result.memory)
    setEditing(false)
  }
  /** 决定只带服务返回的标识与版本，不允许用编辑框中未经核对的内容替换。 */
  async function decide(op:'memory.confirm'|'memory.cancel') {
    if (!proposal) return close()
    const input={id:proposal.id,revision:proposal.revision}
    if (await request({op,input})) close()
  }
  return <DecisionPanel title="提议记忆" close={close} busy={w.busy} error={error}>
    <div className="choices">
      <div className="spread"><span>仅{d.scope} · {d.bot}</span><span className="small">原生跨会话记忆关闭</span></div>
      {editing?<fieldset disabled={w.busy}>
        <label>记忆类型<select aria-label="记忆类型" value={kind} onChange={e=>setKind(e.target.value as MemoryItem['kind'])}>
          <option value="preference">用户偏好</option><option value="experience">Bot 通用经验</option>
        </select></label>
        <label>记忆内容<textarea aria-label="记忆内容" value={body} maxLength={2000}
          placeholder="只填写希望长期保留的内容" onChange={e=>setBody(e.target.value)}/></label>
        <div className="source"><b>回答来源</b><p className="excerpt">{item.text}</p></div>
      </fieldset>:proposal&&<Entry entry={proposal}/>}
      <p className="explain">确认后保存在本机，尚未用于模型问答。项目规则和本次任务的临时要求请留在原范围。</p>
    </div>
    <div className="footer row">
      <button className="link" disabled={w.busy} onClick={()=>decide('memory.cancel')}>取消提议</button>
      <span className="flex"/>
      {editing?<button className="btn primary" disabled={w.busy||!body.trim()} onClick={preview}>核对记忆</button>:<>
        <button className="btn" disabled={w.busy} onClick={()=>setEditing(true)}>修改记忆</button>
        <button className="btn primary" disabled={w.busy} onClick={()=>decide('memory.confirm')}>确认记忆</button>
      </>}
    </div>
  </DecisionPanel>
}
