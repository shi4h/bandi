import {useState,type RefObject} from 'react'
import {ArrowLeft,Folder,FolderOpen,PanelRight,ShieldCheck,X} from 'lucide-react'
import type {Scope} from '../shared/org'
import type {CheckoutResource as Resource} from '../shared/checkout'
import {CheckoutBrowser} from './CheckoutBrowser'
import {CheckoutPath} from './CheckoutPath'
import {orgLabel} from '../shared/orgLabels'
import {ManualTerminal} from './ManualTerminal'
import {useCheckout} from './useCheckout'
import './checkoutPage.css'

type Props={
  view:{scope:Pick<Scope,'id'|'name'|'revision'>;resources:Resource[]},initial?:string,back:()=>void,details:()=>void,
  drawer:RefObject<HTMLDialogElement|null>,bind?:()=>void
}
type Selection={resources:Resource[],resource?:Resource,choose:(id:string)=>void}

/** 目录名可以相同。重名时追加原绑定的短编号，完整检出位置由下方及右栏提供，不用别名拼路径。 */
function title(row:Resource,resources:Resource[]) {
  return orgLabel(row,resources)+(row.available?'':' · 不可用')
}

/** 项目内的已绑定目录供用户独立选择，显示真实物理位置和重叠提示。切换文件不影响已经运行的手动进程。 */
function Roots({resources,resource,choose}:Selection) {
  return <div className="fileRoots">
    {resources.map(row=><button key={row.id} disabled={!row.available} aria-pressed={row.id===resource?.id}
      className="fileRoot row" onClick={()=>choose(row.id)}>
      {row.id===resource?.id?<FolderOpen/>:<Folder/>}
      <span className="flex"><b>{title(row,resources)}</b>
        <small className="checkoutPath"><CheckoutPath path={row.path}/></small>
        {row.overlap&&<small className="warm">与另一绑定重叠</small>}
      </span>
    </button>)}
  </div>
}

/** 复用项目的常驻详情和窄屏原生抽屉。目录、检查状态和权限各自说明，手动输入不会自动成为测试证据。 */
function Details({selection,close}:{selection:Selection,close?:()=>void}) {
  const available=selection.resources.filter(row=>row.available).length
  return <>
    <div className="tabs spread"><b className="on">检出位置</b>
      {close&&<button aria-label="关闭检出详情" onClick={close}><X/></button>}</div>
    <div className="details">
      <h3>已关联目录 · {selection.resources.length}</h3>
      {/* 尚未选择时主区域已经列出全部位置，详情栏只汇总可用数，避免两组同名按钮重复出现。 */}
      {selection.resource?<Roots {...selection}/>:
        <div className="pair"><span className="field">可用目录</span>{available} 个</div>}
      <div className="line"/>
      <h3>本次核对</h3>
      <div className="pair"><span className="field">变更来源</span>{selection.resource?'工作区':'尚未选择目录'}</div>
      <div className="pair"><span className="field">任务基线</span>未关联</div>
      <div className="pair"><span className="field">自动测试</span>未执行</div>
      <p className="scopeNote"><ShieldCheck/>只预览可见文件。手动输入和文件内容不会交给 Bot，也不会自动记作任务成果。</p>
      <p className="explain">链接、密钥、依赖与构建产物不列出。嵌套仓库需回项目单独关联。</p>
    </div>
  </>
}

/** 按 initial 绑定号进入文件页。bind 只返回组织页的选框，目录身份由服务复核；即时文件查看不替代 Bot 索引刷新。 */
export default function CheckoutPage({view,initial,back,details,drawer,bind}:Props) {
  const {scope}=view
  const [selected,choose]=useState(initial)
  const [missing,hide]=useState<string[]>([])
  // 原项目快照可能早于目录移动。核实错误后禁用旧位置，不能切走再回来就自动信任同名替身。
  const resources=view.resources.map(row=>missing.includes(row.id)?{...row,available:false}:
    bind&&row.needsRefresh?{...row,available:true}:row)
  const {origin,error}=useCheckout(scope.id,scope.revision)
  const resource=resources.find(row=>row.id===selected&&row.available)
  const selection={resources,resource,choose}
  const available=resources.some(row=>row.available)
  return <>
    <main className="chat col checkoutPage">
      <div className="top spread">
        <div className="row flex"><h2>文件与终端</h2><span className="tag">{scope.name}</span></div>
        <button className="link row" onClick={back}><ArrowLeft/>返回项目</button>
        <button className="row" aria-label="切换检出详情" onClick={details}><PanelRight/>详情</button>
      </div>
      {!origin?<div className="fileEmpty center col">
        {error?<p role="alert" className="warm">{error}</p>:<p role="status">正在核对项目权限…</p>}
      </div>:<>
        <div className="fileToolbar">
          <div className="row"><label htmlFor="checkout-root"><b>当前目录</b></label>
            <select id="checkout-root" value={resource?.id??''} disabled={!available} onChange={e=>choose(e.target.value)}>
              <option disabled value="">选择已关联目录</option>
              {resources.map(row=><option key={row.id} value={row.id} disabled={!row.available}>{title(row,resources)}</option>)}
            </select>
            <span className="pill">只读预览</span>
            {bind&&<button className="link" disabled={resources.length>=24} onClick={bind}>关联目录</button>}
          </div>
          {resource&&<small className="checkoutPath"><CheckoutPath path={resource.path}/></small>}
          {resource?.needsRefresh&&<small className="warm">显示当前文件。用于新分工前，请回项目刷新本目录索引。</small>}
        </div>
        {resource?<CheckoutBrowser key={resource.id} origin={origin} resource={resource}
          unavailable={()=>hide(list=>list.includes(resource.id)?list:[...list,resource.id])}/>:
          <section className="fileChooser col">
            {/* 原项目仍持有旧位置，直接重选会冲突。就地说明核对与重新关联的顺序，不自动转用同名替身。 */}
            {selected&&<p className="warm" role="alert">原目录已移动、被替换或不可访问，原终端不可继续使用。请返回项目刷新索引，核对后解除旧关联，再关联新位置。</p>}
            <h2>{available?'选择要查看的目录':resources.length?'关联目录暂不可用':'项目还没有关联目录'}</h2>
            <p className="explain">{available?'每次只打开一份检出，切换不会改变已打开终端的位置。':
              resources.length?'返回项目刷新索引。原目录如已移动，请解除旧关联，再选择新位置。':'返回项目后，在“项目目录”中选择“关联目录”。'}</p>
            <Roots {...selection}/>
          </section>}
        <ManualTerminal scopeId={scope.id} resource={resource} resources={resources}/>
      </>}
    </main>
    <aside className="right checkoutDetails"><Details selection={selection}/></aside>
    <dialog ref={drawer} className="checkoutDetails" aria-label="检出详情">
      <Details selection={{...selection,choose:id=>{choose(id);drawer.current?.close()}}} close={()=>drawer.current?.close()}/>
    </dialog>
  </>
}
