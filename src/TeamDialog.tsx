import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {X} from 'lucide-react'
import {actorLabel,agentRoles,cliEngines,dispatchRoles,type MemberChange,type MemberDetails,type MemberRole,type TeamView} from '../shared/agent'
import {projectChoices,projectLabel} from './CommandPalette'
import type {Workspace} from './DecisionPanel'

/** 成员修改携带整份名单的核对号，跨窗口换任或编辑后需要重新读取。 */
export function TeamDialog({workspace,project:initialProject,initial,close,settings}:{workspace:Workspace;project:string;initial?:string;close:()=>void;settings?:()=>void}) {
  const [project,setProject]=useState(initialProject)
  const projects=projectChoices(workspace.data?.chats??[])
  const dialog=useRef<HTMLDialogElement>(null)
  const [data,setData]=useState<TeamView>()
  const [selected,select]=useState(initial)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [source,setSource]=useState('exclusive')
  useLayoutEffect(()=>{dialog.current?.showModal()},[])
  useEffect(()=>{
    let live=true
    void workspace.agent({kind:'team',project}).then(reply=>{
      if(live){setData(reply.team);setError(reply.error??'')}
    })
    return ()=>{live=false}
  },[project])
  async function save(change:MemberChange) {
    if(!data||busy)return
    const replacing=(change.op==='assign'||change.op==='appoint')&&change.role==='owner'
    const removing=change.op==='retire'||change.op==='assign'&&!change.enabled
    if(replacing||removing) {
      const post=replacing?data.members.find(member=>member.roles.includes('owner'))?.postId:
        'postId' in change?change.postId:undefined
      const result=await workspace.agent({kind:'list',project})
      if(!result.view)return setError(result.error??'无法核对当前任务，请刷新。')
      const affected=result.view.tasks?.filter(task=>task.project===project&&!task.closed&&
        (task.actor?.postId===post||task.deliveryOwner?.postId===post))??[]
      const message=replacing?'确认更换项目负责人？原任务保留原交付人。':'确认撤销任职或岗位？相关执行将中止，原权限失效。'
      const titles=affected.map(task=>task.displayTitle??task.title).slice(0,5)
      if(!window.confirm([message,'当前可见关联任务 '+affected.length+' 项',...titles].join('\n')))return
    }
    setBusy(true)
    const result=await workspace.agent({kind:'team',project,edit:{revision:data.revision,change}})
    setBusy(false)
    setError(result.error??'')
    if(!result.team)return
    setData(result.team)
    if(change.op==='appoint') {
      select(result.team.members.find(m=>!data.members.some(before=>before.postId===m.postId))?.postId)
      setSource('exclusive')
    }
  }
  const person=data?.members.find(p=>p.postId===selected)??data?.members[0]
  return <dialog className="engineSettings agentOptions teamDialog" aria-label="项目班底" ref={dialog} onCancel={close}>
    <div className="spread"><h2>项目班底</h2><button aria-label="关闭班底" onClick={close}><X/></button></div>
    {!workspace.data?.project&&<label>项目<select disabled={busy} value={project} onChange={e=>{
      setData(undefined)
      select(undefined)
      setSource('exclusive')
      setError('')
      setProject(e.target.value)
    }}>{[...projects].map(([id,entry])=><option key={id} value={id}>{projectLabel(entry)}</option>)}</select></label>}
    {settings&&<button className="link" onClick={()=>{close();settings()}}>全局岗位模型与提示词</button>}
    {error&&<p className="warm" role="alert">{error}</p>}
    {data&&<fieldset disabled={busy}>
      <details><summary>核对项目范围与默认分工</summary>
        <p>{projects.get(project)?.path}</p>
        {(Object.keys(agentRoles) as MemberRole[]).map(role=>{
          const eligible=data.members.filter(m=>m.roles.includes(role))
          const chosen=eligible.find(m=>m.defaults.includes(role))??(eligible.length===1?eligible[0]:undefined)
          return <div key={role} className="spread"><b>{agentRoles[role]}</b>
            <span>{chosen?actorLabel(chosen):eligible.length?'派发时点名':'待任职'}</span></div>
        })}
        <p>任职记忆仅用于当前项目。公共成员跨项目复用个人资料和已确认的通用经验。</p>
      </details>
      <label>项目成员<select value={person?.postId} onChange={e=>select(e.target.value)}>
        {data.members.map(m=><option key={m.postId} value={m.postId}>{actorLabel(m)} · {m.roles.map(r=>agentRoles[r]).join('、')||'待分工'}</option>)}
      </select></label>
      <details><summary>添加成员</summary>
        <form onSubmit={e=>{
          e.preventDefault()
          const input=new FormData(e.currentTarget)
          const role=input.get('role') as MemberRole
          void save({op:'appoint',role,exclusive:source==='exclusive',...(source==='exclusive'||source==='public'?
            {name:String(input.get('name'))}:{botId:source})})
        }}>
          <label>成员来源<select value={source} onChange={e=>setSource(e.target.value)}>
            <option value="exclusive">新建项目专属成员</option><option value="public">新建公共成员</option>
            {data.available.map(b=><option key={b.id} value={b.id}>{b.name} · {b.id.slice(0,8)}</option>)}
          </select></label>
          {(source==='exclusive'||source==='public')&&<label>名称<input name="name" required maxLength={60}/></label>}
          <label>岗位<select name="role">{[...dispatchRoles,'owner' as const].map(r=><option value={r} key={r}>{r==='owner'?'接任项目负责人':agentRoles[r]}</option>)}</select></label>
          <button className="btn primary">确认任职</button>
        </form>
      </details>
      {person&&<Profile key={person.postId+data.revision} person={person} save={save}/>}
    </fieldset>}
  </dialog>
}

function Profile({person,save}:{person:MemberDetails;save:(action:MemberChange)=>Promise<void>}) {
  const {postId,roles,versions,route}=person
  const [text,setText]=useState('')
  const [engine,setEngine]=useState(route.engine)
  return <>
    <p>{person.exclusive?'专属成员，仅用于本项目':'公共成员，名称、头像、人格和默认模型跨项目生效'}</p>
    <form onSubmit={e=>{
      e.preventDefault()
      const input=new FormData(e.currentTarget)
      void save({op:'profile',postId,name:String(input.get('name')),avatar:String(input.get('avatar')),persona:String(input.get('persona')),
        route:{engine,model:engine?String(input.get('model')):''}})
    }}>
      <div className="row"><label>名称<input name="name" required defaultValue={person.name} maxLength={60}/></label>
        <label>文字头像<input name="avatar" defaultValue={person.avatar} maxLength={12}/></label></div>
      <label>人格偏好<textarea name="persona" maxLength={1200} defaultValue={versions[0]?.persona}/></label>
      <div className="row"><label>默认客户端<select value={engine} onChange={e=>setEngine(e.target.value as typeof engine)}>
        <option value="">沿用岗位配置</option>{cliEngines.map(value=><option key={value}>{value}</option>)}
      </select></label><label>模型 ID<input key={engine} name="model" defaultValue={route.engine===engine?route.model:''} disabled={!engine} maxLength={100}/></label></div>
      <button className="btn primary">保存成员资料</button>
    </form>
    {versions.length>1&&<details><summary>人格版本</summary>{versions.slice(1).map(v=><p key={v.version}>v{v.version} · {v.persona||'空白'}
      <button className="link" onClick={()=>void save({op:'restore',postId,version:v.version})}>恢复人格</button></p>)}</details>}
    <details open><summary>任职与默认分工</summary>
      {dispatchRoles.map(role=>{
        const active=roles.includes(role),preferred=person.defaults.includes(role)
        return <div className="spread" key={role}><label><input type="checkbox" checked={active}
          onChange={()=>void save({op:'assign',postId,role,enabled:!active})}/>{agentRoles[role]}</label>
          {active&&<button className="link" onClick={()=>void save({op:'default',postId:preferred?null:postId,role})}>{preferred?'取消默认':'设为默认'}</button>}</div>
      })}
      {!roles.includes('owner')&&!roles.includes('lead')&&<div className="spread">
        <button className="btn" onClick={()=>void save({op:'assign',postId,role:'owner',enabled:true})}>接任项目负责人</button>
        <button className="btn" onClick={()=>{void save({op:'retire',postId})}}>撤销任职</button>
      </div>}
    </details>
    <details><summary>任职记忆与通用经验</summary>
      {person.rules.map(r=><p key={r.id}>本任职 · {r.body} <button className="link" onClick={()=>void save({op:'forget',postId,id:r.id})}>撤销</button></p>)}
      <textarea aria-label="记忆内容" maxLength={500} value={text} onChange={e=>setText(e.target.value)}/>
      <div className="row"><button className="btn" disabled={!text.trim()} onClick={()=>void save({op:'remember',postId,body:text})}>保存到本任职</button>
        <button className="btn" disabled={!text.trim()} onClick={()=>void save({op:'suggest',postId,body:text})}>提议为通用经验</button></div>
      {person.experience.map(item=><form key={item.id} onSubmit={e=>{
        e.preventDefault()
        void save({op:'confirm',postId,id:item.id,body:String(new FormData(e.currentTarget).get('body'))})
      }}>
        {item.confirmed?<p>已确认 · {item.body}</p>:<><small>{item.source?'来自本任职回合 '+item.source:'本任职手动提议'}</small><label>移除项目细节后确认<textarea required name="body" maxLength={500} defaultValue={item.body}/></label>
          <button className="btn">确认跨项目使用</button></>}
        <button type="button" className="link" onClick={()=>void save({op:'withdraw',postId,id:item.id})}>{item.confirmed?'撤销':'忽略'}</button>
      </form>)}
    </details>
  </>
}
