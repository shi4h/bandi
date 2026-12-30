import {useLayoutEffect,useRef,useState} from 'react'
import {GitBranch,GitCommitHorizontal,Upload,X} from 'lucide-react'
import type {AgentTask} from '../shared/agent'

type Props={
  task:AgentTask
  projectName:string
  hasDraft:boolean
  onSubmit:(opts:{push:boolean;branch?:string})=>Promise<boolean>
  onFillDraft:()=>void
  close:()=>void
}

/** 快捷交付确认弹窗：直接发起宿主受控交付预检，不覆盖也不依赖输入框草稿。 */
export function DeliverDialog({task,projectName,hasDraft,onSubmit,onFillDraft,close}:Props) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [push,setPush]=useState(false)
  const [branch,setBranch]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')

  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])

  async function submit() {
    if(busy)return
    setBusy(true)
    setError('')
    try {
      const cleaned=branch.trim()
      const ok=await onSubmit({push,branch:cleaned||undefined})
      if(ok)close()
      else setError('交付预检未能发起，请查看工作台提示后重试。')
    } catch(cause) {
      setError(cause instanceof Error?cause.message:'交付预检失败，请重试。')
    } finally {setBusy(false)}
  }

  return <dialog ref={dialog} className="engineSettings deliverDialog" aria-label="快捷交付确认"
    onCancel={event=>{event.preventDefault();if(!busy)close()}}>
    <div className="spread">
      <h2 className="row"><GitCommitHorizontal size={18}/>提交代码</h2>
      <button className="center" aria-label="关闭交付确认" disabled={busy} onClick={close}><X/></button>
    </div>
    <section className="deliverSummary">
      <div className="spread">
        <b>{projectName}</b>
        {(task.added!==undefined||task.removed!==undefined)&&<small className="diffBadge">+{task.added??0} −{task.removed??0}</small>}
      </div>
      <p>{task.displayTitle??task.title}</p>
      {task.tree&&<small>独立工作树 · {task.tree.slice(0,8)}</small>}
      {hasDraft&&<small className="deliverHint">将直接发起本任务的受控预检，保留你正在编辑的草稿。</small>}
    </section>
    <div className="deliverChoices" role="radiogroup" aria-label="交付方式">
      <button type="button" role="radio" aria-checked={!push} className={'deliverOption'+(push?'':' active')} disabled={busy} onClick={()=>setPush(false)}>
        <GitCommitHorizontal size={16}/>
        <div><b>仅本地提交</b><small>核对分支与改动范围后执行本地 commit</small></div>
      </button>
      <button type="button" role="radio" aria-checked={push} className={'deliverOption'+(push?' active':'')} disabled={busy} onClick={()=>setPush(true)}>
        <Upload size={16}/>
        <div><b>提交并推送</b><small>本地提交并推送至目标远端分支</small></div>
      </button>
    </div>
    <label className="deliverBranch">
      <span className="row"><GitBranch size={14}/>目标分支（可选）</span>
      <input value={branch} disabled={busy} maxLength={128} spellCheck={false} placeholder="留空则使用当前分支"
        onChange={event=>{setBranch(event.target.value);setError('')}}/>
    </label>
    <p className="deliverNote">点击后将由工作台核验当前任务版本与本地 Git 变更范围，再按你本次选择的动作执行。</p>
    {error&&<p role="alert" className="warm">{error}</p>}
    <div className="engineDone row">
      <button type="button" className="link" disabled={busy} onClick={()=>{close();onFillDraft()}}>改用草稿自定义</button>
      <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
      <button type="button" className="btn primary" disabled={busy} onClick={()=>void submit()}>
        {busy?'正在发起预检…':push?'开始预检并提交推送':'开始预检并提交'}
      </button>
    </div>
  </dialog>
}
