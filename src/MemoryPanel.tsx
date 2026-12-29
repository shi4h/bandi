import {useState} from 'react'
import {containsWindowsPath} from '../shared/agent'
import {useExitDrafts} from './useExitDrafts'
import type {MemoryItem} from '../desktop/memory'
import {DecisionPanel,useDecision,type CardProps,type Workspace} from './DecisionPanel'

const kinds={preference:'用户偏好',experience:'Bot 通用经验'}
const nativeWindows=!!window.bandi.tools&&!window.bandi.nativeWindowControls

/** 按当前工作区 w 和来源 entry 解释本机选择受限的原因。仅决定显示，服务仍重查来源、任职和原版。 */
function selectionIssue(w:Workspace,entry:MemoryItem) {
  if(!nativeWindows)return ''
  // 本机项目聊天和个人聊天共享资料 Bot。不可把未关联、已移除或尚在项目中的来源当个人问答。
  if(w.data?.project||!w.data?.chats.some(chat=>chat.chatId===entry.chatId&&!chat.project))
    return '项目来源仅在本机保留，不能选入个人问答。'
  if(containsWindowsPath(entry.body))return '记忆含本机路径，不能选入本题。'
  // 主会话跟随当前默认值；资料整理还可能有单题覆盖。设置缺失或换到别的客户端都要停下。
  if(w.clientIssue||w.pathIssue)return w.clientIssue||w.pathIssue
  if(!w.memorySelection||w.tools?.choice!=='Codex'||(!w.mainChat&&w.draft?.engine&&w.draft.engine!=='Codex'))
    return '只可在已选本机 Codex 的个人问答中选入。'
  return ''
}

/** 单独展示最终文字和来源。用户选择的规则与提问、回答、引用原文各自独立。 */
function Entry({entry}:{entry:MemoryItem}) {
  return <div className="reviewBox">
    <div className="spread"><b>{kinds[entry.kind]}</b>
      <span className="pill">{entry.state==='confirmed'?'已确认':'待确认'} · v{entry.revision}</span></div>
    <p className="msg">{entry.body}</p>
    <div className="pair"><span className="field">回答来源</span><span className="excerpt">{entry.source}</span></div>
  </div>
}

/** 仅列出本范围已确认项。另行选入本次核对只准备一题，不修改原决定、自动发送或跨项目复用。 */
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
  /** 本题只提交 entry 的版号和标识。先保存文字，再由服务重查原决定，用户仍须核实接收方和实际投影后主动确认。 */
  async function select(entry:MemoryItem) {
    if (!w.memorySelection||!w.data||!w.draft?.body.trim()||selectionIssue(w,entry)) return
    const {id,revision}=entry
    setEntries(undefined)
    const {permission,skillRevision}=w.data
    try {await w.run({op:'chat.check',permission,skillRevision,memory:{id,revision}})}
    catch {w.setReason('本次记忆未能核对，请检查草稿与本地连接。')}
  }
  return <>
    {/* 新建对话与原验收宿主绑定。Windows 只在当前资料问答选择记忆，不因此创建另一份历史。 */}
    {w.memorySelection&&!nativeWindows&&<button className="row" disabled={!w.data||!!w.error||w.busy}
      onClick={()=>void w.newChat()}>新建对话</button>}
    <button className="row" disabled={!w.data||!!w.error||w.busy} onClick={show}>查看记忆</button>
    {entries&&!w.error&&<DecisionPanel title="已确认记忆" close={()=>setEntries(undefined)} busy={w.busy} error={error}>
      <div className="choices">
        <b>{w.data?.scope} · {w.data?.bot}</b>
        {entries.length?entries.map(entry=>{
          // 无权发送的条目仍可由本人撤销；不能用一项受限状态封住整份本机清单。
          const issue=selectionIssue(w,entry)
          return <section key={entry.id}>
          <Entry entry={entry}/>
          {selected===entry.id?<div className="spread">
            <span className="warm">撤销后不再使用，无法追回已发送的内容。</span>
            <div className="row"><button className="btn" disabled={w.busy} onClick={()=>setSelected(undefined)}>保留</button>
              <button className="btn" disabled={w.busy} onClick={()=>revoke(entry)}>确认撤销</button></div>
          </div>:<div className="spread">
            <button className="link" disabled={w.busy} onClick={()=>setSelected(entry.id)}>撤销记忆</button>
            {issue?<span className="small">{issue}</span>:w.memorySelection&&<button className="btn" disabled={w.busy||!w.draft?.body.trim()||nativeWindows&&w.running}
              onClick={()=>void select(entry)}>选入本题核对</button>}
          </div>}
        </section>}):<p className="explain">暂无已确认的记忆</p>}
        <p className="explain">{nativeWindows?'先写虚构问题。每题最多选一条，核对原文并确认发送后才交给本机 Codex。总管和项目任务不会自动带入。':
          w.memorySelection?'只在本机保存。先写虚构问题，再选择一条记忆核对。确认发送仅对本题生效。':'仅在本机保存，尚未用于模型问答。'}</p>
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
      <div className="spread"><span>仅{d.scope} · {d.bot}</span><span className="small">{nativeWindows?'本机保存，不自动选入':'原生跨会话记忆关闭'}</span></div>
      {editing?<fieldset disabled={w.busy}>
        <label>记忆类型<select aria-label="记忆类型" value={kind} onChange={e=>setKind(e.target.value as MemoryItem['kind'])}>
          <option value="preference">用户偏好</option><option value="experience">Bot 通用经验</option>
        </select></label>
        <label>记忆内容<textarea aria-label="记忆内容" value={body} maxLength={2000}
          placeholder="只填写希望长期保留的内容" onChange={e=>setBody(e.target.value)}/></label>
        <div className="source"><b>回答来源</b><p className="excerpt">{item.text}</p></div>
      </fieldset>:proposal&&<Entry entry={proposal}/>}
      <p className="explain">{w.memorySelection?'确认只保存在本机，另行选入本题并确认发送才会交给模型。':'确认后保存在本机，尚未用于模型问答。'}项目规则和本次任务的临时要求请留在原范围。</p>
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
