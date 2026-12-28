import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {ArrowLeft,ClipboardList,PanelRight,ShieldCheck,X} from 'lucide-react'
import {briefFields,type BriefField} from '../shared/brief'
import type {BriefDesk} from './briefModel'
import {BriefRow} from './BriefRow'
import avatar from './bot.svg'
import './briefPage.css'

const fields=Object.keys(briefFields) as BriefField[]
const criteria=[
  ['wait','等我、AI 执行中、等外部、未知'],
  ['impact','阻塞上线、重要、普通。建议需先确认'],
  ['due','明确期限从早到晚'],
  ['duration','本轮连续等待从长到短']
] as const
type Props={nav:ReactNode,desk:BriefDesk,back:()=>void}

/** 与工作空间导航使用同一份可见名称和重名后缀。勾选、移动、回跳都使用原项目编号。 */
function projectNames(projects:BriefDesk['projects']) {
  const seen=new Set<string>(),duplicates=new Set<string>()
  for (const {name} of projects) {
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  return new Map(projects.map(({id,name})=>[id,duplicates.has(name)?name+' · '+id.slice(-6):name]))
}

/** 只描述本轮选择的排序依据，顺序与共享规则一致。数量和阻塞原因可查看，不能充当优先级。 */
function Boundary({desk,close}:{desk:BriefDesk,close?:()=>void}) {
  const rules=criteria.filter(([key])=>desk.fields.includes(key))
  return <>
    <div className="tabs spread"><b className="on">查询边界</b>
      {close&&<button aria-label="关闭详情" onClick={close}><X/></button>}</div>
    <div className="details">
      <h3>仅本次查看</h3>
      <div className="pair"><span className="field">已选项目</span>{desk.selected.length} 个</div>
      <div className="pair"><span className="field">比较字段</span>{desk.fields.length} 项</div>
      <div className="pair"><span className="field">汇总方式</span>本机汇总</div>
      <p className="explain">只统计你和项目现任负责人都能查看的事项。没有现任或无法核实时显示未知。</p>
      <div className="line"/>
      <h3>建议顺序如何产生</h3>
      {rules.length?<ol>{rules.map(([key,rule])=><li key={key}><b>{briefFields[key]}</b>
        <p className="small">{rule}</p></li>)}</ol>:<p className="explain">未选排序字段，按项目原序显示。</p>}
      <p className="explain">每个项目用同一事项的依据比较。待办数量不代表影响程度，依据相同时保持原序。</p>
      <div className="scopeNote"><ShieldCheck/>不查询未选项目。简报不写入聊天、执行输入或记忆。</div>
    </div>
  </>
}

/** 选项仅表达本次意愿。勾选不发起查询，加载中仍允许换选，旧响应由当前查看标识隔离。 */
function Selection({desk,names,generate}:{desk:BriefDesk,names:Map<string,string>,generate:()=>void}) {
  const {selected,fields:chosen,phase}=desk
  const ready=selected.some(id=>names.has(id))&&chosen.length>0
  const busy=phase==='loading'
  return <section aria-label="本次范围" className="reviewBox briefSelection">
    <div className="row briefHeading"><ClipboardList/><h3>选择项目和比较依据</h3></div>
    {names.size?<div className="briefProjects" role="group" aria-label="本次项目">
      {Array.from(names,([id,label])=><label className="row" key={id}>
        <input type="checkbox" checked={selected.includes(id)} onChange={()=>desk.toggleProject(id)}/>
        <b>{label}</b>
      </label>)}
    </div>:<p className="explain">暂无可选项目。可在“AI 组织”中创建项目。</p>}
    <h4>本次比较字段</h4>
    <div className="briefFields row" role="group" aria-label="本次比较字段">
      {fields.map(field=><label className="row" key={field}>
        <input type="checkbox" name={field} checked={chosen.includes(field)} onChange={()=>desk.toggleField(field)}/>
        {briefFields[field]}
      </label>)}
    </div>
    <div className="spread briefActions">
      <small>{busy?'正在核对各项目的可见范围…':ready?'已选 '+selected.length+' 个项目、'+chosen.length+' 个字段':'请至少选择一个项目和一个字段。'}</small>
      <div className="row">
        <button className="btn" disabled={!selected.length&&!chosen.length} onClick={desk.clear}>清空</button>
        <button className="btn primary" disabled={!ready||busy} onClick={generate}>
          {phase==='expired'||phase==='error'||phase==='ready'?'刷新简报':'生成简报'}
        </button>
      </div>
    </div>
  </section>
}

/** 只能显示当前项目和当前字段的已核验快照。失效时一并卸载旧操作及未确认的影响选择。 */
function Report({desk,names}:{desk:BriefDesk,names:Map<string,string>}) {
  const {phase,message,manual,fields,selected}=desk
  const warn=phase==='expired'||phase==='error'
  const cards=phase==='ready'?desk.cards.filter(card=>names.has(card.scopeId)&&selected.includes(card.scopeId)&&
    fields.length===card.fields.length&&fields.every(field=>card.fields.includes(field))):[]
  // 只在这次有可比字段时解释建议。手动调整仅移动显示位置，原来的比较依据仍可逐行核对。
  const ranking=criteria.some(([field])=>fields.includes(field))
  return <>
    {message&&<p className={warn?'warning':'explain'} role={warn?'alert':'status'}>{message}</p>}
    {phase==='idle'&&!message&&<p className="explain">还没有查询任何项目。</p>}
    {warn&&!message&&<p className="warning" role="alert">当前简报已失效，请刷新后重新核对。</p>}
    {cards.length>0&&<>
      <div className="spread briefOrder">
        <h3>{manual?'手动顺序':ranking?'建议顺序':'项目原序'}</h3>
        <button className="btn" disabled={!manual} onClick={desk.restore}>恢复建议顺序</button>
      </div>
      <p className="small">{!ranking&&'未选排序字段。'}移动只改变本次查看顺序，不改变执行、审批或任务依赖。</p>
      {cards.map((card,index)=><BriefRow key={JSON.stringify([card.viewId,card.scopeId,card.stamp])}
        desk={desk} card={card} name={names.get(card.scopeId)!} index={index} count={cards.length}/>)}
    </>}
  </>
}

/** 工作总览同窗子页。只在主动生成或从原请求返回时调整视口，重排与普通更新不抢走键盘焦点。 */
export function BriefPage({nav,desk,back}:Props) {
  const drawer=useRef<HTMLDialogElement>(null)
  const report=useRef<HTMLElement>(null)
  const requested=useRef(false)
  const [folded,fold]=useState(false)
  const names=projectNames(desk.projects)
  useEffect(()=>{
    const query=matchMedia('(max-width:1120px)')
    // 退出窄屏时先释放抽屉焦点，否则已显示右栏却仍不能操作列表。
    const resize=()=>{drawer.current?.close();fold(false)}
    query.addEventListener('change',resize)
    return ()=>query.removeEventListener('change',resize)
  },[])
  useLayoutEffect(()=>{
    if (!requested.current||desk.phase==='loading') return
    requested.current=false
    // 范围已切换时停在选择区。新结果出现在折叠线以下时，把第一张卡带入视野。
    if (desk.phase==='ready') report.current?.scrollIntoView({block:'start'})
  },[desk.phase,desk.cards])
  /** 宽屏原地收合，窄屏复用详情抽屉，关闭时原生对话框将焦点交还触发按钮。 */
  function toggle(){
    if (matchMedia('(max-width:1120px)').matches) drawer.current?.showModal()
    else fold(!folded)
  }
  return <div className="frame briefPage" data-folded={folded}>
    {nav}
    <main className="chat col">
      <div className="top spread">
        <div className="row"><span className="avatar"><img src={avatar} alt=""/></span>
          <h2>项目简报</h2><span className="tag">工作总览</span></div>
        <div className="row headActions">
          <button className="row link" onClick={back}><ArrowLeft/>返回工作总览</button>
          <button className="row" aria-label="切换详情" onClick={toggle}><PanelRight/>详情</button>
        </div>
      </div>
      <section className="feed" aria-label="项目比较"><div className="briefBody">
        <h1>今天先处理什么？</h1>
        <p className="mute">只用勾选的项目和字段，在本机生成建议。</p>
        <Selection desk={desk} names={names} generate={()=>{requested.current=true;desk.generate()}}/>
        <section ref={report} aria-label="简报结果" aria-busy={desk.phase==='loading'}>
          <Report desk={desk} names={names}/>
        </section>
      </div></section>
    </main>
    <aside className="right"><Boundary desk={desk}/></aside>
    <div role="toolbar" aria-orientation="vertical" className="utilRail" aria-label="右侧工具栏">
      <button className={'railBtn'+(!folded?' active':'')} title="展开或收起查询边界" aria-label="右侧工具：切换边界" onClick={toggle}>
        <PanelRight/>
      </button>
    </div>
    <dialog ref={drawer} aria-label="查询边界"><Boundary desk={desk} close={()=>drawer.current?.close()}/></dialog>
  </div>
}
