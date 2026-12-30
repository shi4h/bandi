import {useLayoutEffect,useRef,useState} from 'react'
import {ArrowDown,ArrowUp,FolderOpen,X} from 'lucide-react'
import {deskActions,deskBudget,deskLimits,type DeskAction,type DeskPreview,type DeskReply} from '../shared/personalDesk'
import './personalDesk.css'

const description={
  cleanup:'扫描所选文件夹顶层的系统缩略图、目录缓存和超过七天的临时下载文件。勾选后逐项核对，再移入回收站。',
  organize:'将勾选的文件按照片、音视频、文档、压缩包和其他类别复制到新的整理目录，保留原件。',
  video:'选择照片文件夹，按文件名顺序编排。镜头交替推进与拉远，淡入淡出串联，生成无声 MP4。'
}
export type PersonalResult={id:string;action:DeskAction;reply:DeskReply;editor?:string}

/** 将 bytes（number，文件或预估占用的字节数）转为可读的本机容量字符串。 */
function deskSize(bytes:number) {
  if(bytes<1024)return bytes+' B'
  if(bytes<1024*1024)return Math.ceil(bytes/1024)+' KiB'
  return (bytes/(1024*1024)).toLocaleString('zh-CN',{maximumFractionDigits:1})+' MiB'
}

/** 呈现 result（宿主给出的个人任务结果）及由产物编号限定的 Finder 和编辑器入口。 */
export function PersonalReceipt({result}:{result:PersonalResult}) {
  const [error,setError]=useState('')
  const {id,action,reply,editor}=result
  /** 用 kind（显示文件或使用编辑器打开）请求宿主再次核对原产物。 */
  async function visit(kind:'edit'|'reveal') {
    const response=await window.bandi.personalDesk?.({kind,id}).catch(()=>({error:'无法打开产物。'}))
    setError(response?.error??'')
  }
  return <section className="detailCard personalReceipt" aria-label="个人任务回报">
    <b>桌面助理 · {deskActions[action]}</b><p>{reply.result||reply.error}</p>
    {reply.output&&<><p>{reply.output}</p><button className="link" onClick={()=>visit('reveal')}>在 Finder 中查看</button>
      {editor&&reply.video&&<button className="link" onClick={()=>visit('edit')}>用 {editor} 打开</button>}</>}
    {error&&<p role="alert">{error}</p>}
  </section>
}

/** 返回个人任务弹窗。action（DeskAction）由本机入口选定，close（无参回调）丢弃未执行预览，
 * done（PersonalResult 回调）将本次回执带回主会话。文件选择、容量和工具状态由独立个人任务通道取得。 */
export function PersonalDesk({action,close,done}:{action:DeskAction;close:()=>void;done:(result:PersonalResult)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [preview,setPreview]=useState<DeskPreview>()
  const [indices,choose]=useState<number[]>([])
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [layout,format]=useState<'portrait'|'landscape'>('landscape')
  const [seconds,duration]=useState<2|3|5>(3)
  const video=action==='video'
  const budget=preview&&deskBudget(action,indices.map(index=>preview.files[index]),seconds,preview.space)
  const blocked=preview?.blocked||budget?.error
  useLayoutEffect(()=>{dialog.current?.showModal()},[])
  /** 调用本机选框并展示最新清单，返回 Promise<void>。清理默认不勾选，取消选框时不复用旧选择。 */
  async function pick() {
    if(busy||!window.bandi.personalDesk)return
    setBusy(true)
    setPreview(undefined)
    choose([])
    setError('')
    try {
      const result=await window.bandi.personalDesk({kind:'pick',action})
      const list=result.preview
      if(list){
        setPreview(list)
        choose(action==='cleanup'?[]:list.files.slice(0,video?deskLimits.photos:deskLimits.files).map((_,i)=>i))
      }
      if(result.error)setError(result.error)
    }catch {setError('读取失败，请重新选择。')}
    finally {setBusy(false)}
  }
  /** 只提交预览编号、序号和有限的分镜选择。取消时保留原话，未完成时展示可核实的部分结果。 */
  async function execute() {
    if(!preview||!window.bandi.personalDesk||busy||blocked||!indices.length)return
    setBusy(true)
    try {
      const reply=await window.bandi.personalDesk({kind:'execute',id:preview.id,indices,layout,seconds})
      if(reply.cancelled){close();return}
      if(reply.error){setError(reply.error);setPreview(undefined);return}
      done({action,id:preview.id,reply,editor:preview.editor})
    }catch {setError('无法核实操作结果，请检查所选目录。');setPreview(undefined)}
    finally {setBusy(false)}
  }
  /** 释放仅在本次选择中有效的令牌，执行期间由界面保持结果可见。 */
  function cancel() {
    if(busy)return
    if(preview)void window.bandi.personalDesk?.({kind:'discard',id:preview.id}).catch(()=>{})
    close()
  }
  return <dialog ref={dialog} className="engineSettings personalDesk" aria-label="个人任务" onCancel={event=>{event.preventDefault();cancel()}}>
    <header className="spread"><h2>桌面助理 · {deskActions[action]}</h2><button disabled={busy} aria-label="关闭个人任务" onClick={cancel}><X/></button></header>
    <p>{description[action]}</p>
    <button className="btn row" disabled={busy} onClick={pick}><FolderOpen size={16}/>{preview?'重新选择':'选择文件夹并预览'}</button>
    {preview&&<>
      <p>{preview.folder}</p>
      {video&&<><div className="row"><label>画幅 <select value={layout} disabled={busy} onChange={event=>format(event.target.value as typeof layout)}>
        <option value="landscape">横屏 16∶9</option><option value="portrait">竖屏 9∶16</option></select></label>
        <label>每张 <select value={seconds} disabled={busy} onChange={event=>duration(Number(event.target.value) as typeof seconds)}>
          {[2,3,5].map(s=><option key={s} value={s}>{s} 秒</option>)}</select></label></div>
        <p>最多 {deskLimits.photos} 张 JPG、PNG 或 WebP，预计 {indices.length*seconds} 秒。
          {!preview.blocked&&(preview.editor?'制作后可用 '+preview.editor+' 打开。':'可将成片手动导入剪映。')}</p></>}
      {preview.output&&!preview.blocked&&<p>保存到 <bdi>{preview.output}</bdi></p>}
      {preview.limited&&<p>本次只显示前 {deskLimits.files} 项，可选择更小的文件夹。</p>}
      {preview.files.length>1&&<div className="spread" style={{marginBlock:'4px 6px'}}>
        <small>共 {preview.files.length} 项（最多可选 {video?deskLimits.photos:deskLimits.files} 项）</small>
        <div className="row">
          {action==='cleanup'&&<button type="button" className="link" disabled={busy} onClick={()=>{
            choose(preview.files.map((f,i)=>f.size>=1024*1024?i:-1).filter(i=>i>=0).slice(0,deskLimits.files))
          }}>仅选 &gt;1 MB</button>}
          <button type="button" className="link" disabled={busy} onClick={()=>{
            const limit=video?deskLimits.photos:deskLimits.files
            choose(preview.files.slice(0,limit).map((_,i)=>i))
          }}>全选</button>
          <button type="button" className="link" disabled={busy||!indices.length} onClick={()=>choose([])}>清空选择</button>
        </div>
      </div>}
      {preview.files.length?<div className="deskSelection">{preview.files.map((file,i)=>{
        const pos=indices.indexOf(i)
        const selected=pos>=0
        function move(delta:-1|1) {
          const nextPos=pos+delta
          if(nextPos<0||nextPos>=indices.length)return
          const next=[...indices]
          ;[next[pos],next[nextPos]]=[next[nextPos],next[pos]]
          choose(next)
        }
        return <div key={i} className="row deskFileRow">
          <label className="row flex"><input type="checkbox" disabled={busy||video&&!selected&&indices.length>=deskLimits.photos} checked={selected}
            onChange={()=>choose(selected?indices.filter(index=>i!==index):video?[...indices,i]:[...indices,i].sort((a,b)=>a-b))}/>
            <span className="flex">{file.name}</span><small>{video&&selected?'镜头 '+(pos+1):action==='organize'?file.category:Math.ceil(file.size/1024)+' KB'}</small></label>
          {video&&selected&&indices.length>1&&<span className="row deskOrderBtns">
            <button type="button" className="boardIcon" aria-label={'上移镜头 '+file.name} title="上移镜头" disabled={busy||pos===0} onClick={()=>move(-1)}><ArrowUp size={12}/></button>
            <button type="button" className="boardIcon" aria-label={'下移镜头 '+file.name} title="下移镜头" disabled={busy||pos===indices.length-1} onClick={()=>move(1)}><ArrowDown size={12}/></button>
          </span>}
        </div>
      })}</div>:<p role="status">没有符合条件的文件。</p>}
      {blocked&&<p className="warm" role="alert">{blocked}</p>}
      <footer className="spread"><span>已选 {indices.length} 项{budget&&' · '+deskSize(budget.source)}
        {video&&budget&&!preview.blocked&&<small style={{display:'block'}}>预计占用 {deskSize(budget.estimated)}，含临时文件</small>}</span>
        <button className="btn primary" disabled={busy||!!blocked||!indices.length} onClick={execute}>
        {video?'确认分镜并制作':action==='cleanup'?'核对并移入回收站':'确认分类复制'}</button></footer>
    </>}
    {busy&&<p role="status">{preview?'正在执行并核对结果…':'正在读取清单…'}</p>}
    {error&&<p role="alert" className="warm">{error}</p>}
  </dialog>
}
