import {useRef,useState} from 'react'
import {AtSign,FileText,FolderOpen,X} from 'lucide-react'
import type {Preview,Reference} from '../desktop/sources'
import type {useWorkspace} from './useWorkspace'

type Workspace=ReturnType<typeof useWorkspace>
type Choice={id:string;location:string}

/** 只按资源标识选择，允许回查旧位置或换选位置。取消弹窗不会修改引用。 */
function Options({file,selected,change}:{file:Preview;selected?:string;change:(value:string)=>void}) {
  const uncertain=file.parts.some(p=>p.uncertain)
  return <section className="source">
    <div className="spread"><b>{file.name}</b><small>{file.version.slice(0,10)}</small></div>
    {file.error?<p className="warm">{file.error}</p>:<>
      <label><input type="radio" name={file.id} checked={!selected} onChange={()=>change('')}/>不引用</label>
      <label><input type="radio" name={file.id} disabled={uncertain} checked={selected==='整个文件'}
        onChange={()=>change('整个文件')}/>整个文件</label>
      {uncertain&&<p className="warm">含公式或无法确认的值，只能选取已核实的行。</p>}
      {file.parts.map(p=><label className="part" key={p.location}>
        <input type="radio" name={file.id} checked={selected===p.location} disabled={p.uncertain}
          onChange={()=>change(p.location)}/><span>{p.location}</span><p>{p.text}</p>
      </label>)}
    </>}
  </section>
}

/** 按 workspace（Workspace）返回选材和预览面板。projectEnabled（boolean）只在本机主会话开启项目选框。 */
export function Materials({workspace:w,projectEnabled}:{workspace:Workspace;projectEnabled:boolean}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [files,setFiles]=useState<Preview[]>([])
  const [picked,setPicked]=useState<Choice[]>([])
  const [message,setMessage]=useState('')
  const refs=w.data?.references??[]
  const disabled=w.busy||!!w.error
  // 失效来源回查时不应允许原样确认。只在实际增删或改变选区后才提交修订。
  const changed=refs.length!==picked.length || picked.some(({id,location})=>
    !refs.some(ref=>ref.id===id && ref.location===location))
  /** 预览已有 ref（可选 Reference）或新选文件。project（boolean）切换项目目录选框，返回 Promise<void>。 */
  async function show(ref?:Reference,project=false) {
    setMessage('')
    try {
      const result=await w.run(ref?{op:'source.preview',id:ref.id}:{op:'source.pick',project:project?true:undefined})
      if (!result.length) return
      setFiles(result)
      setPicked(refs.map(({id,location})=>({id,location})))
      dialog.current?.showModal()
      // 长文件回查时让原选区直接进入视口，避免只显示文件开头。
      if (ref) requestAnimationFrame(()=>dialog.current?.querySelector('input:checked')?.scrollIntoView({block:'center'}))
    } catch (e) {setMessage((e as Error).message)}
  }
  /** 撤销当前视图临时获得的预览权限。系统 Esc 与按钮执行相同处理。 */
  function cancel() {
    dialog.current?.close()
    setMessage('')
    void w.run({op:'source.cancel'}).catch(()=>setMessage('请重新连接本地服务'))
  }
  /** 仅提交位置，正文来自服务重新解析的版本，失败保留弹窗供取消。 */
  async function save(items:Choice[]) {
    if (items.length>8) return setMessage('最多引用 8 份，请先移除部分资料')
    try {
      await w.run({op:'source.replace',items:items.map(({id,location})=>({id,location}))})
      setMessage('')
      dialog.current?.close()
    } catch (e) {setMessage((e as Error).message)}
  }
  return <>
    <div className="attachments">
      <button className="link row" aria-label="选择资料" disabled={disabled} onClick={()=>show()}><AtSign/>选择资料</button>
      {projectEnabled&&<button className="link row" disabled={disabled}
        title="预览根目录 README 和项目清单，选择要引用的内容" onClick={()=>show(undefined,true)}><FolderOpen/>引用项目</button>}
      {refs.map(ref=><span className="chip row" key={ref.id}>
        <button disabled={disabled} className={ref.error?'warm':''} onClick={()=>show(ref)}>
          {ref.name} · {ref.error??ref.location}</button>
        <button disabled={disabled} aria-label={'移除'+ref.name} onClick={()=>save(refs.filter(r=>r.id!==ref.id))}><X/></button>
      </span>)}
    </div>
    {message&&!files.length&&<p role="alert" className="warm">{message}</p>}
    <dialog className="picker col" aria-label="资料预览" ref={dialog} onCancel={e=>{e.preventDefault();cancel()}} onClose={()=>setFiles([])}>
      <div className="spread"><h2 className="row"><FileText/>核对引用</h2><span>{w.data?.scope} · {w.mainChat?w.data?.title:w.data?.bot}</span></div>
      <p className="explain">每份资料可选整个文件或一处片段。表格只读静态值。</p>
      <div className="choices">{files.map(file=><Options file={file} key={file.id}
        selected={picked.find(row=>row.id===file.id)?.location}
        change={location=>setPicked([...picked.filter(row=>row.id!==file.id),...location?[{id:file.id,location}]:[]])}/>)}</div>
      {message&&<p role="alert" className="warm">{message}</p>}
      <div className="spread footer"><small>草稿共引用 {picked.length} 份</small>
        <div className="row"><button className="btn" onClick={cancel}>取消</button>
        <button disabled={disabled||!changed} className="btn primary" onClick={()=>save(picked)}>确认引用</button></div></div>
    </dialog>
  </>
}
