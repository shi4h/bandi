import {useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {X} from 'lucide-react'
import type {HistoryItem} from '../desktop/history'
import type {useWorkspace} from './useWorkspace'

export type Workspace=ReturnType<typeof useWorkspace>
export type CardProps={workspace:Workspace;item:HistoryItem;close:()=>void}
type Props={title:string;close:()=>void;busy:boolean;children:ReactNode;error?:string}

/** 每次只呈现一个独立决定。关闭与 Esc 都只离开当前卡，绝不代替用户确认。 */
export function DecisionPanel({title,busy,error,close,children}:Props) {
  const ref=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const modal=ref.current!
    modal.showModal()
    // 卸载即归还焦点，重连后不自动重开旧决定。
    return ()=>modal.close()
  },[])
  return <dialog className="picker decision col" ref={ref} aria-label={title}
    onCancel={event=>{event.preventDefault();if (!busy) close()}}>
    <div className="spread"><h2>{title}</h2>
      <button className="center" aria-label={'关闭'+title} disabled={busy} onClick={close}><X/></button></div>
    {error&&<p role="alert" className="warm">{error}</p>}
    {children}
  </dialog>
}

/** 本地决定独立于编辑框修订，业务冲突只留在卡内，失败后不得进入确认态。 */
export function useDecision(w:Workspace) {
  const [error,setError]=useState('')
  /** 保留界面可解释的错误，主进程不会把资料路径和数据库明细传到这里。 */
  async function request(operation:Parameters<Workspace['card']>[0]) {
    setError('')
    try {return await w.card(operation)}
    catch (cause) {setError(cause instanceof Error?cause.message:'请重新核对本地记录')}
  }
  return {error,request}
}
