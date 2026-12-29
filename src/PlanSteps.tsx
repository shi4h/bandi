import type {PlanContext,PlanForm,PlanStep} from '../shared/planRules'
import {Plus} from 'lucide-react'
import {orgLabel as identity,orgSourceLabel} from '../shared/orgLabels'

type Skill=PlanStep['skill']
type Controls={context:PlanContext,form:PlanForm,change:(form:PlanForm)=>void}
type Assignment={name:string,context:PlanContext,postId:string,skill:Skill,set:(postId:string,skill:Skill)=>void}

/** 负责人提议绑定当前任期。同一个 Bot 以普通成员身份提议时不具有负责人权限。 */
function proposers({scope,posts,chiefBotId}:PlanContext){
  const options:{label:string,value:PlanForm['proposer']}[]=[
    {label:'我',value:{role:'user',postId:'',leadRevision:0}}
  ]
  for(const post of posts){
    const name=identity(post,posts)
    if(scope.kind==='project'&&scope.leadId===post.id)
      options.push({label:'项目负责人 · '+name,value:{role:'lead',postId:post.id,leadRevision:scope.leadRevision}})
    // 总管需要本项目任职，不能由个人或团队身份推断项目资格。
    if(post.botId===chiefBotId) options.push({label:'总管 · '+name,value:{role:'chief',postId:post.id,leadRevision:0}})
    options.push({label:'专业 Bot · '+name,value:{role:'member',postId:post.id,leadRevision:0}})
  }
  return options
}

/** 失效的角色不要自动改为现任。旧值将以缺失项展示，必须由用户重新选择。 */
function proposerIndex(form:PlanForm,options:ReturnType<typeof proposers>){
  const {role,postId,leadRevision}=form.proposer
  return options.findIndex(({value})=>value.role===role&&value.postId===postId&&value.leadRevision===leadRevision)
}

/** 交付人与执行者共用任职选择器。更换人员后优先保留仍具备的能力，最终由用户核对本次实际值。 */
function Assignee({name,context,postId,skill,set}:Assignment){
  const current=context.posts.find(person=>person.id===postId)
  const owner=name==='交付'
  /** 选择只应用于拟定方案，不写回成员配置。已失效任职不能用同名人替代。 */
  function select(id:string){
    const post=context.posts.find(person=>person.id===id)
    if(post) set(post.id,post.skills.includes(skill)?skill:post.skills[0])
  }
  return <>
    <label>{owner?'交付负责人':'执行者'}
      <select aria-label={owner?'交付负责人':name+'执行者'} value={current?.id??''} onChange={e=>select(e.target.value)}>
        {!current&&<option value="">请选择在任成员</option>}
        {context.posts.map(post=><option value={post.id} key={post.id}>{identity(post,context.posts)}</option>)}
      </select>
    </label>
    <label>{owner?'交付能力':'专业能力'}
      <select aria-label={name+'能力'} disabled={!current} value={current?.skills.includes(skill)?skill:''}
        onChange={e=>set(postId,e.target.value as Skill)}>
        {!current?.skills.includes(skill)&&<option value="">请重新选择</option>}
        {current?.skills.map(item=><option key={item}>{item}</option>)}
      </select>
    </label>
  </>
}

/** 把发起人、唯一交付人和接手依据分开填写，正文只取本份草案，不读取聊天全文或其他项目。 */
export function PlanFields({form,context,change}:Controls){
  const options=proposers(context)
  const index=proposerIndex(form,options)
  return <>
    <div className="planGrid">
      <label>提议人<select aria-label="提议人" value={index} onChange={e=>change({...form,proposer:options[Number(e.target.value)].value})}>
        {index<0&&<option value={-1} disabled>原任职失效，请重新选择</option>}
        {options.map((item,i)=><option value={i} key={item.label}>{item.label}</option>)}
      </select></label>
      <Assignee name="交付" context={context} postId={form.deliveryId} skill={form.deliverySkill}
        set={(deliveryId,deliverySkill)=>change({...form,deliveryId,deliverySkill})}/>
    </div>
    <div className="planText">
      {([['goal','任务目标'],['acceptance','验收条件'],['basis','交接依据'],['feedback','待解决意见']] as const).map(([key,name])=>
        <label key={key}>{name}<textarea aria-label={name} value={form[key]} rows={2} maxLength={8000}
          placeholder={key==='basis'||key==='feedback'?'选填，仅填写接手人可见的内容':'请填写'+name}
          onChange={e=>change({...form,[key]:e.target.value})}/></label>)}
    </div>
    {/* 历史意见复制到普通草案后会丢失来源。原文只在本任务核权展示，手写交接和本步输入仍各自保留。 */}
    {context.native&&context.returned&&<div className="source"><b>本版退回意见</b><p className="excerpt">{context.returned}</p>
      <p className="explain">代码开发和独立复核会在核对权限后列出这些意见，请在发送前检查。其他步骤需要转交的内容，请核对后写入本步要求。</p>
    </div>}
    {context.native&&<p className="explain">核对前仅保存草案。确认分工后，仍需在执行队列中核对本次输入、客户端、模型与额度。</p>}
    {/* 明示约定后才允许逐行比对，不把一般验收条件或程序需求自动解释成原文交付。 */}
    {!context.native&&form.steps.length===1&&context.scope.kind==='project'&&<details className="source">
      <summary>只交付规则原文时，如何核对补充？</summary>
      <p>首版验收条件第一行写“逐行原文”，从第二行起每行一条。步骤输入先写仅逐行回复的要求，再换行列出同样的原文。</p>
      <p>未启动前记录补充，在执行队列单独核对只读签收。将补充按行追加到验收条件，核对并确认新版后另发本步。
        答复与全部条目逐行一致时，可在查看答复中保存核对结果。签收和本步各占一次额度。</p>
    </details>}
  </>
}

/** 每次仅改动目标编号，不按列表下标记录目录或依赖，避免删除前序后把依赖串到另一步。 */
function toggle(list:string[],id:string,checked:boolean){
  return checked?[...list,id]:list.filter(value=>value!==id)
}

type StepFields={context:PlanContext,steps:PlanStep[],index:number,update:(patch:Partial<PlanStep>)=>void}

/** 只列执行者已获授的可用目录。失效选项必须显式移除，不能无提示缩小范围后继续派发。 */
function Directories({context,index,steps,update}:StepFields){
  const step=steps[index]
  const member=context.posts.find(person=>person.id===step.postId)
  const options=context.resources.filter(resource=>resource.available&&member?.resources.includes(resource.id))
  const removed=step.resourceIds.filter(id=>!options.some(resource=>resource.id===id))
  if(!options.length&&!removed.length) return <p className="small">本步骤没有可用的授权目录</p>
  return <div className="planOptions">
    <span>目录</span>
    {/* 索引版本在刷新后会变化，不能代替稳定目录号。即使任职只获授一份同名仓，也要能对照回原项目。 */}
    {options.map(item=><label key={item.id}>
      <input type="checkbox" checked={step.resourceIds.includes(item.id)} aria-label={'步骤'+(index+1)+'目录'+identity(item,context.resources)}
        onChange={e=>update({resourceIds:toggle(step.resourceIds,item.id,e.target.checked)})}/>
      {orgSourceLabel(item,context.resources)}
    </label>)}
    {removed.length>0&&<button className="link" onClick={()=>update({resourceIds:step.resourceIds.filter(id=>!removed.includes(id))})}>
      移除 {removed.length} 个失效目录</button>}
  </div>
}

/** 只列本步任职可用的已确认规则。冲突时用户明确选择采用或本次忽略，不自动覆盖项目默认值。 */
function StepRules({context,index,steps,update}:StepFields){
  const step=steps[index]
  const rules=context.rules?.filter(r=>r.postId===step.postId)??[]
  const selected=step.rules??[]
  const missing=selected.filter(r=>!rules.some(item=>r.id===item.id))
  if(!rules.length&&!missing.length)return null
  // 变更只影响当前步骤；空选项等同不选入，忽略还会在当版核对页留下注明。
  function choose(id:string,value:string){
    const next=selected.filter(r=>r.id!==id)
    if(value==='apply'||value==='skip')next.push({id,choice:value})
    update({rules:next})
  }
  return <div className="source">
    <b>本步项目规则</b><p className="small">本步输入只在本次生效。与规则冲突时选“本次忽略”，该条不会发给执行者。</p>
    {rules.map((r,i)=><label key={r.id} className="spread"><span className="flex excerpt">{r.body}</span>
      <select aria-label={'步骤'+(index+1)+'规则'+(i+1)} value={selected.find(s=>s.id===r.id)?.choice??''}
        onChange={e=>choose(r.id,e.target.value)}>
        <option value="">不选入</option><option value="apply">本次采用</option><option value="skip">本次忽略</option>
      </select></label>)}
    {!!missing.length&&<button className="link" onClick={()=>update({rules:selected.filter(r=>!missing.includes(r))})}>
      移除 {missing.length} 条已失效或不属于本任职的规则</button>}
  </div>
}

/** 允许引用同一方案中任意其他步骤，循环依赖由表单提示和服务二次校验共同阻止。 */
function Execution(props:StepFields){
  const {context,steps,index,update}=props
  const step=steps[index]
  const executor=context.posts.find(person=>person.id===step.postId)
  const name='步骤'+(index+1)
  return <>
    <label>步骤名称<input aria-label={name+'名称'} type="text" maxLength={200} value={step.title}
      onChange={e=>update({title:e.target.value})}/></label>
    <div className="planGrid">
      <Assignee name={name} context={context} postId={step.postId} skill={step.skill}
        set={(postId,skill)=>update({postId,skill})}/>
      <label>本次引擎<select aria-label={name+'引擎'} value={step.override}
        onChange={e=>update({override:e.target.value as PlanStep['override']})}>
        <option value="">默认 · {executor?.engine??'待选择'}</option><option>Codex</option><option>Antigravity</option>
      </select></label>
    </div>
    <label>本步输入<textarea aria-label={name+'输入'} value={step.input} rows={2} maxLength={8000}
      placeholder="选填，仅限本步骤获准使用的内容" onChange={e=>update({input:e.target.value})}/></label>
    <Directories {...props}/>
    {context.native&&<>
      <p className="small">{step.skill==='代码开发'?'开发需使用 Codex，选一个已授权的 Git 工作目录，写入与测试分开确认。':
        step.skill==='代码复核'?'独立复核开发成果时请选择另一位任职、Antigravity 和同一目录，并等待开发步骤。':
        '本步只读。选目录后会预览相应文件摘录，未选目录只处理文字。'}</p>
      <StepRules {...props}/>
    </>}
    {steps.length>1&&<div className="planOptions"><span>等待</span>
      {steps.map((other,i)=>other.key!==step.key&&<label key={other.key} title={other.title}>
        <input type="checkbox" checked={step.dependsOn.includes(other.key)} aria-label={name+'依赖步骤'+(i+1)}
          onChange={e=>update({dependsOn:toggle(step.dependsOn,other.key,e.target.checked)})}/>步骤 {i+1}
      </label>)}
    </div>}
    <div className="planOptions">
      <label><input type="checkbox" checked={step.requiresDelivery} aria-label={name+'需要交付人'}
        onChange={e=>update({requiresDelivery:e.target.checked})}/>需要交付人参与</label>
      <label><input type="checkbox" checked={step.independent} aria-label={name+'独立复核'}
        onChange={e=>update({independent:e.target.checked})}/>独立复核</label>
      {step.override&&<span className="warm">只覆盖本步骤</span>}
    </div>
  </>
}

/** 以稳定编号管理步骤，保留其他步骤的覆盖与输入。尚有下游引用时要求先解除依赖。 */
export function PlanSteps({form,context,change}:Controls){
  const {steps}=form
  /** 只给新步骤建议执行者，不自动复制前一步的输入、目录、覆盖或权限。 */
  function add(){
    const member=context.posts.find(item=>item.id===form.deliveryId)??context.posts[0]
    if(!member) return
    change({...form,steps:[...steps,{key:crypto.randomUUID(),title:'',postId:member.id,skill:member.skills[0],
      input:'',override:'',resourceIds:[],dependsOn:[],independent:false,requiresDelivery:false}]})
  }
  return <>
    <div className="spread"><h3>执行步骤 · {steps.length}</h3>
      <button className="btn" disabled={!context.posts.length||steps.length>=64} onClick={add}><Plus/>添加步骤</button></div>
    {steps.map((step,index)=>{
      const linked=steps.some(item=>item.dependsOn.includes(step.key))
      return <section className="reviewBox" key={step.key}>
        <div className="spread"><b>步骤 {index+1}</b>
          {steps.length>1&&(linked?<small>移除前请先解除依赖</small>:<button className="link" aria-label={'移除步骤'+(index+1)}
            onClick={()=>change({...form,steps:steps.filter(row=>row.key!==step.key)})}>移除步骤</button>)}
        </div>
        <Execution context={context} steps={steps} index={index}
          update={patch=>change({...form,steps:steps.map(item=>item.key===step.key?{...item,...patch}:item)})}/>
      </section>
    })}
  </>
}

/** 深度优先检查本版依赖，将第一个闭环换成可读的步骤序号。服务仍独立验证真实依赖与复核资格。 */
function cycle(steps:PlanStep[]){
  const complete=new Set<string>()
  const path:string[]=[]
  /** 只检查还在当前路径上的编号，多个步骤共用一个已完成前序并不形成闭环。 */
  function visit(key:string):string|undefined{
    if(complete.has(key)) return
    if(path.includes(key)) return [...path.slice(path.indexOf(key)),key].map(id=>'步骤 '+(steps.findIndex(s=>s.key===id)+1)).join(' → ')
    path.push(key)
    // 失效前序同样不能进入核对，但原因与成环不同。
    const step=steps.find(item=>item.key===key)
    if(!step) return '前序步骤失效'
    for(const parent of step.dependsOn){
      const result=visit(parent)
      if(result) return result
    }
    path.pop()
    complete.add(key)
  }
  for(const step of steps){
    const result=visit(step.key)
    if(result) return result
  }
}

/** 给出用户能处理的第一处原因。避免失效的选项在浏览器自动选中首项，导致用户误以为已经完成选择。 */
export function planProblem(form:PlanForm,context:PlanContext){
  const delivery=context.posts.find(post=>post.id===form.deliveryId)
  if(proposerIndex(form,proposers(context))<0) return '提议人任职已变化，请重新核对来源。'
  if(!delivery?.skills.includes(form.deliverySkill)) return '请选择一位在任的交付负责人及其能力。'
  if(!form.goal.trim()||!form.acceptance.trim()) return '请填写任务目标和验收条件。'
  // 执行者和目录都要按当前范围重新核对，不因原稿已保存而放行。
  if(!form.steps.length) return '请至少添加一个步骤。'
  for(const [index,step] of form.steps.entries()){
    const person=context.posts.find(row=>row.id===step.postId)
    const label='步骤 '+(index+1)
    if(!step.title.trim()) return label+' 需要填写名称。'
    if(!person?.skills.includes(step.skill)) return label+' 需要重新选择执行者和能力。'
    if(step.rules?.some(r=>!context.rules?.some(item=>item.postId===step.postId&&r.id===item.id)))
      return label+' 有失效的项目规则，请移除后重新核对。'
    if(step.resourceIds.some(id=>!person.resources.includes(id)||!context.resources.some(row=>row.id===id&&row.available)))
      return label+' 存在失效目录，请核对本步范围。'
    // 独立复核要有明确的上游对象。执行者的传递关系由服务验证。
    if(step.independent&&!step.dependsOn.length) return label+' 需要选择待复核的前序步骤。'
  }
  const loop=cycle(form.steps)
  return loop?'循环依赖，请调整 '+loop:undefined
}
