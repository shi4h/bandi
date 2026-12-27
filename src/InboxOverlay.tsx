import {useEffect,useState} from 'react'
import {inboxLabels,type InboxItem,type InboxLocation,type InboxRef} from '../shared/inbox'
import {DecisionPanel} from './DecisionPanel'
import {ask,type InboxDesk} from './useInbox'

type Reading=InboxLocation&{ref?:InboxRef}
export type Overlay=Reading|'notices'
type Props={panel:Overlay,desk:InboxDesk,notices:InboxItem[],close:()=>void}

/** 列表和历史均仅传服务签发的原引用。点旧提醒不会把旧标题、版本或其他范围的参数交给业务入口。 */
function Notices({desk,notices}:Pick<Props,'desk'|'notices'>) {
  const history=desk.view?.history??[]
  /** 不把包含摘要的整行传到严格校验的接口里，服务只接受原编号和有效性印记。 */
  function open({key,stamp}:InboxRef){desk.locate({key,stamp})}
  return <div className="choices inboxRecords">
    <h3>未读提醒</h3>
    {notices.map(item=><div key={item.stamp} className="spread inboxRecord">
      <div className="flex"><b>{item.title}</b>
        <p className="small">{item.scopeName} · {inboxLabels[item.kind]}</p></div>
      <button className="link" disabled={desk.busy} onClick={()=>open(item)}>查看原项</button>
    </div>)}
    {!notices.length&&<p className="mute">没有未读提醒。已读事项仍可在工作总览中处理。</p>}
    {!!history.length&&<><div className="line"/><h3>已处理或已失效</h3>
      {history.map(note=><div className="spread inboxRecord" key={note.stamp}>
        <span>{inboxLabels[note.kind]} · 原通知</span>
        <button className="link" disabled={desk.busy} onClick={()=>open(note)}>查看结果</button>
      </div>)}</>}
  </div>
}

/** 切回窗口或收到本机变化时先收起原件，再按原印记重查。撤权、失联和换版均不能继续显示旧正文。 */
function useVerifiedRecord(initial:Reading) {
  const [location,show]=useState<InboxLocation|undefined>(initial)
  useEffect(()=>{
    // 已打开的历史也可能在别处撤权。只暂存不透明引用，权限变化后连原验收结论都必须收起。
    const ref=initial.state==='live'?initial.item:initial.ref
    if (!ref) return
    const {key,stamp}=ref
    let serial=0
    /** 同一原件的重查不改变当前选择。仅最后一次回执能恢复正文，不能跳转到新版本。 */
    function refresh(){
      const latest=++serial
      show(undefined)
      const invalid={state:'denied',reason:'无法核实原件，请返回工作总览。'} as const
      void ask({kind:'locate',ref:{key,stamp}}).then(({location:result})=>{
        if (latest!==serial) return
        // 旧通知只核对结果，不能因相同原件重新生效就在历史框中展开正文。
        show(initial.state!=='live'&&result?.state==='live'?invalid:result??invalid)
      }).catch(()=>{if (latest===serial) show(invalid)})
    }
    const release=window.onInboxChange?.(refresh)
    window.addEventListener('focus',refresh)
    return ()=>{serial++;release?.();window.removeEventListener('focus',refresh)}
  },[initial])
  return location
}

/** 原件只读展示服务已核对的一个版本。没有原件时只展示结论，不能在总览代替验收、授权或重试。 */
function Record({initial,close}:{initial:Reading,close:()=>void}) {
  const result=useVerifiedRecord(initial)
  const original=result?.state==='live'?result:undefined
  const detail=original?.detail
  return <DecisionPanel title={(result??initial).state==='live'?'原始记录':'通知结果'} busy={false} close={close}>
    <div className="choices inboxRecords" data-inbox-stamp={original?.item.stamp}>
      {!result?<p role="status">正在核对原件…</p>:result.state!=='live'?<p>{result.reason}</p>:
        detail?<><p className="small">{result.item.scopeName} · {result.item.botName} · {detail.status}
          {detail.version!==undefined&&' · v'+detail.version}</p>
          <h3>{detail.title}</h3><div className="reviewBox recordBody">{detail.body}</div>
          {detail.evidence.map((text,index)=><p key={index} className="small">{text}</p>)}
          <p className="explain">只读核对，不会重新执行或提交决定。</p></>:<p>未能核对原件，请返回总览。</p>}
    </div>
  </DecisionPanel>
}

/** 通知仅由用户打开。空状态、旧结果与原件共享原生对话框，关闭后焦点回到原触发位置。 */
export function InboxOverlay(props:Props) {
  const {panel,desk,close}=props
  if (panel!=='notices') return <Record initial={panel} close={close}/>
  return <DecisionPanel title="通知记录" busy={desk.busy} error={desk.error} close={close}>
    <Notices {...props}/>
  </DecisionPanel>
}
