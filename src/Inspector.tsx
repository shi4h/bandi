import {useEffect,useState,type ReactNode} from 'react'
import {ExternalLink,FolderOpen,PanelRightClose} from 'lucide-react'
import {agentRoles,verificationStepPrefix,type Job} from '../shared/agent'
import {MessageBody} from './MessageBody'
import {DiffViewer} from './DiffViewer'
import './inspector.css'

export type TerminalAccess={projects:{id:string;name:string}[];open:(id:string)=>void}
export type InspectorTab='差异'|'成果'|'终端'|'复核'|'任务'

/** 以 job（可选 Job）渲染检查栏，details（ReactNode）保留任务操作，terminal（TerminalAccess）只列宿主授权项目。
 * collapse（无参回调）折叠宽窗检查栏，close（可选无参回调）关闭窄窗抽屉，返回 React 元素。 */
export function Inspector({job,details,terminal,file,onReveal,preferredTab,collapse,close}:{job?:Job;details:ReactNode;terminal:TerminalAccess;file?:(path:string)=>void;onReveal?:(app:'finder'|'editor',path?:string)=>void;preferredTab?:{tab:InspectorTab;seq:number};collapse:()=>void;close?:()=>void}) {
  const tabs:InspectorTab[]=terminal.projects.length?['差异','成果','终端','复核','任务']:['差异','成果','复核','任务']
  const [tab,select]=useState<InspectorTab>(()=>(job?.diff?'差异':job?.output?'成果':'差异'))
  useEffect(()=>{
    if(preferredTab&&tabs.includes(preferredTab.tab))select(preferredTab.tab)
  },[preferredTab?.seq])
  const activeTab=tabs.includes(tab)?tab:tabs[0]
  const reports=job?.steps.filter(step=>step.id.startsWith(verificationStepPrefix))??[]
  // 标题可由客户端任意填写。仅宿主编号能生成正式结论，其余按记录来源展示。
  const steps=job?.steps.filter(step=>!step.id.startsWith(verificationStepPrefix))??[]
  const decisions=steps.filter(step=>step.source==='approval'||step.source==='answer')
  const detailsOnly=steps.filter(step=>step.source!=='approval'&&step.source!=='answer')
  const approvals=job?.approvals??[]
  // 旧记录和直接审核可能只有回合正文。保留原文供用户核对，避免从模型正文推断宿主结论。
  const showOriginal=!reports.length&&job?.output&&(job.role===agentRoles.test||job.role===agentRoles.review||
    /\n\n---\n\n\*\*(测试验证|代码审核) · /.test(job.output))
  return <aside id="task-inspector" className="inspector agentAside col" aria-label="任务检查栏">
    <div className="inspectorTop row" role="group" aria-label="检查内容">
      {tabs.map(name=><button key={name} aria-pressed={activeTab===name} onClick={()=>select(name)}>{name}</button>)}
      {onReveal&&<>
        <button className="boardIcon" title="在编辑器中打开当前项目" aria-label="在编辑器中打开项目" onClick={()=>onReveal('editor')}><ExternalLink size={14}/></button>
        <button className="boardIcon" title="在 Finder 中打开当前项目" aria-label="在 Finder 中打开项目" onClick={()=>onReveal('finder')}><FolderOpen size={14}/></button>
      </>}
      <button className="collapseInspector center" title="收起任务检查栏" aria-expanded={true}
        aria-controls="task-inspector" onClick={collapse}><PanelRightClose/></button>
      {close&&<button className="closePane" onClick={close}>关闭任务</button>}
    </div>
    <div className="inspectorBody" key={activeTab}>
      {activeTab==='差异'&&(job?.diff?<DiffViewer source={job.diff} onReveal={onReveal?(path,app)=>onReveal(app,path):undefined}/>:<p className="mute">当前回合暂无代码差异</p>)}
      {activeTab==='成果'&&(job?.output?<MessageBody text={job.output} file={job.manager?undefined:file}/>:<p className="mute">暂无成果</p>)}
      {activeTab==='终端'&&(terminal.projects.length?<><h3>选择组织项目</h3>
        {terminal.projects.map(project=><button key={project.id} className="jobLink" onClick={()=>terminal.open(project.id)}>
          {project.name} · 文件与终端</button>)}</>:<p className="mute">当前没有可打开终端的组织项目。</p>)}
      {activeTab==='复核'&&<>{reports.map(row=><section className="detailCard" key={row.id}>
        <h3>{row.title}</h3>{row.detail&&<pre>{row.detail}</pre>}</section>)}
        {showOriginal&&<section className="detailCard"><h3>回合原文 · 待核对</h3><pre>{job.output}</pre></section>}
        {decisions.map(row=><section className="detailCard" key={row.id}>
          <small>{row.source==='approval'?'操作审批':'业务答复'}</small><p>{row.title}</p>{row.detail&&<pre>{row.detail}</pre>}</section>)}
        {approvals.map(row=><section className="detailCard" key={row.id}>
          <small>{row.input?'待答复':'待审批'}</small><p>{row.title}</p>{row.detail&&<pre>{row.detail}</pre>}</section>)}
        {!!detailsOnly.length&&<details className="detailCard"><summary>其他操作记录（{detailsOnly.length}）</summary>
          {detailsOnly.map(row=><details key={row.id}><summary>
            {row.source==='tool'?'工具调用':row.source==='host'?'工作台操作':'历史步骤 · 来源待核对'} · {row.title}
          </summary>{row.detail&&<pre>{row.detail}</pre>}</details>)}</details>}
        {!reports.length&&!showOriginal&&!steps.length&&!approvals.length&&<p className="mute">暂无复核记录</p>}</>}
      {activeTab==='任务'&&details}
    </div>
  </aside>
}
