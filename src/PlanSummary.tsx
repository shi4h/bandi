import type {PlanModel} from '../shared/plan'
import type {PlanContext,PlanReview,PlanSnapshot,PlanStep} from '../shared/planRules'
import {PlanRuleReview,type StepRules} from './PlanRuleReview'
import {orgLabel,orgSourceLabel} from '../shared/orgLabels'

type Version=PlanModel['history']['versions'][number]
type Labels=Pick<PlanSnapshot,'posts'|'resources'>

/** 本版只保存入选项。用同范围完整清单判断显示重名，仍只展示原快照中的署名和来源，不借当前任职补充旧内容。 */
function labels(snapshot:PlanSnapshot,context?:PlanContext):Labels {
  return {posts:[...snapshot.posts,...(context?.posts??[])],resources:[...snapshot.resources,...(context?.resources??[])]}
}

/** 按步骤键展示核对时的配置和输入。仅当前预览可附本步对照，历史快照不关联当前任职规则。 */
function StepSummary({review,step,index,rules,names}:{review:PlanReview,step:PlanStep,index:number,rules?:StepRules,names:Labels}){
  const {snapshot}=review
  const executor=snapshot.posts.find(p=>p.id===step.postId)
  const sources=snapshot.resources.filter(r=>step.resourceIds.includes(r.id))
  const parents=snapshot.form.steps.flatMap((s,i)=>step.dependsOn.includes(s.key)?['步骤 '+(i+1)]:[])
  const matching=rules?.get(step.key)
  return <section className="reviewBox">
    <div className="spread"><b>步骤 {index+1} · {step.title}</b>
      {review.affected.includes(step.key)&&<span className="pill a">受影响</span>}</div>
    <p>{executor&&orgLabel(executor,names.posts)} · {step.skill} · {step.override?'本次 '+step.override:'默认 '+executor?.engine}</p>
    <p>目录　{sources.map(r=>orgSourceLabel(r,names.resources)).join('、')||'无'}</p>
    <p>前序　{parents.join('、')||'无'}{step.requiresDelivery&&' · 需要交付人参与'}{step.independent&&' · 独立复核'}</p>
    {snapshot.rules?.filter(r=>r.key===step.key).map(r=><p className="excerpt" key={r.id}>
      {r.choice==='apply'?'本次采用':'本次忽略，不发送'}　{r.body}</p>)}
    {matching?.length?<PlanRuleReview number={index+1} input={step.input} rules={matching}/>:
      step.input&&<p className="excerpt">输入　{step.input}</p>}
  </section>
}

/** 变更和接手内容只采用本次服务核对结果。按原方案解析已删除的步骤，本地规则独立传递，不写入快照。 */
export function Snapshot({review,base,rules,context}:{review:PlanReview,base?:Version,rules?:StepRules,context?:PlanContext}){
  const {snapshot,affected,changes}=review
  const {form}=snapshot
  const names=labels(snapshot,context)
  // 历史署名以该版提议身份为准，同一人兼任时也不能按当前联系人推断。
  const role={user:'',chief:'总管 · ',member:'专业 Bot · ',lead:'项目负责人 · '}[form.proposer.role]
  /** 同名步骤按本版序号区分，删除项只取上一版名称，不展示内部编号。 */
  function title(key:string,includeName=false){
    const i=form.steps.findIndex(s=>s.key===key)
    if(i>=0)return '步骤 '+(i+1)+(includeName?' · '+form.steps[i].title:'')
    const old=base?.review.snapshot.form.steps.find(s=>s.key===key)
    return old?'已移除 · '+old.title:'已移除步骤'
  }
  // 拓扑登记顺序也会包含独立步骤，逐一画箭头会误示串行依赖。这里只展示本版声明的直接前序。
  const dependencies=form.steps.filter(s=>s.dependsOn.length)
    .map(s=>title(s.key)+' 等待 '+s.dependsOn.map(key=>title(key)).join('、'))
  return <>
    <h3>{form.goal}</h3>
    <p>提议人　{role}{form.proposer.postId?orgLabel({id:form.proposer.postId,name:snapshot.proposer},names.posts):snapshot.proposer}</p>
    <p>交付负责人　{orgLabel({id:form.deliveryId,name:snapshot.delivery},names.posts)} · {form.deliverySkill}</p>
    <section className="planGroup">
      <h3>方案差异</h3>
      {changes.map((change,i)=><p className="excerpt" key={i}>{change}</p>)}
      <p>影响范围　{affected.map(key=>title(key,true)).join('、')||'无受影响步骤'}</p>
      <p className="explain">依赖关系　{dependencies.join('　·　')||'无'}</p>
    </section>
    {form.steps.map((step,index)=><StepSummary key={step.key} review={review} step={step} index={index} rules={rules} names={names}/>)}
  </>
}

/** 操作记录与版本沿时间倒序展示。补充回执按请求区分，不能把本机登记解读为执行者已接收。 */
function Timeline({model}:{model:PlanModel}){
  return <section className="planGroup">
    <h3>操作记录</h3>
    {!model.history.events.length&&<p className="explain">暂无记录</p>}
    {model.history.events.slice().reverse().map((event,index)=><div key={event.requestId+index} className="source">
      <b>{event.label} · {event.version?'第 '+event.version+' 版':'草案'}</b>
      <p className="excerpt">{event.detail}</p>
      <small title={event.requestId}>{new Date(event.at).toLocaleString('zh-CN')} · {event.requestId.slice(-8)}</small>
    </div>)}
  </section>
}

/** 项目联系人和任务交付人分列。改派草案不能影响当前已确认的交付人，个人空间没有项目负责人。 */
export function Summary({model,review,history,impact}:{model:PlanModel,review?:PlanReview,history:boolean,
  impact?:Pick<SupplementProps,'review'|'affected'>}){
  const {scope,posts}=model.context
  const latest=model.history.versions.at(-1)
  const lead=posts.find(post=>post.id===scope.leadId)
  return <aside className="choices planSummary">
    <h3>{scope.name}</h3>
    {scope.kind==='project'&&<p>现任项目负责人　{lead?orgLabel(lead,posts):'待指定'}</p>}
    {/* 来源只供本人回查。改派和接手预览不收到原问答、引用规则或原对话的任何许可。 */}
    {model.source?.state==='available'&&<details className="planGroup" aria-label="首版答复出处">
      <summary>查看首版原答复</summary>
      <p className="small">{model.source.name} · {model.source.leadRevision?'负责人任期 v'+model.source.leadRevision:'成员对话'} · Codex</p>
      <p className="excerpt" aria-label="选中的原答复">{model.source.text}</p>
    </details>}
    {model.source?.state==='unavailable'&&<p className="warm">原答复或任职已变化，无法核实首版出处。</p>}
    {latest&&<p>第 {latest.version} 版交付人　{orgLabel({id:latest.review.snapshot.form.deliveryId,name:latest.review.snapshot.delivery},posts)}</p>}
    {review?<section className="planGroup">
      <h3>接手预览 · {orgLabel({id:review.snapshot.form.deliveryId,name:review.snapshot.delivery},posts)}</h3>
      {review.handover.map((item,i)=><p key={i} className="excerpt">{item}</p>)}
    </section>:impact?<Impact {...impact}/>:<>
      <p className="explain">提议人不能代你确认。每项任务只有一位交付负责人，可同时执行步骤。</p>
      <p className="explain">本次引擎只影响所选步骤。复核人须与被复核的执行者分开。</p>
      {model.body&&model.recorded&&<section className="planGroup">
        <h3>{model.taskId?'本次补充':'本单原文'}</h3>
        <p className="excerpt">{model.body}</p>
      </section>}
    </>}
    {history&&<Timeline model={model}/>}
  </aside>
}

type SupplementProps={review:PlanReview,body:string,setBody:(value:string)=>void,
  affected:string[],setAffected:(keys:string[])=>void}

/** 按已确认的依赖顺序展开所选步骤的下游。页面只预告影响，提交仍仅传原勾选，由服务独立核对。 */
function Impact({review,affected}:Pick<SupplementProps,'review'|'affected'>){
  const {steps}=review.snapshot.form
  const byKey=new Map(steps.map(step=>[step.key,step]))
  const all=new Set(affected)
  for(const key of review.order){
    if(byKey.get(key)?.dependsOn.some(parent=>all.has(parent)))all.add(key)
  }
  // 直接步骤写入用户追加的原文，下游仅暂停核对。序号沿用确认版，避免同名步骤混淆。
  return <section className="planGroup">
    <div role="status">
      <h3>影响范围 · {all.size} 步</h3>
      {!affected.length&&<p>请勾选原步骤以查看关联的下游。</p>}
      {steps.map((step,i)=>all.has(step.key)&&<p key={step.key}>
        {affected.includes(step.key)?'直接补充':'下游关联'}　步骤 {i+1} · {step.title}
      </p>)}
    </div>
    <p className="warm">记录后，范围内等待中的步骤将冻结，已启动的步骤待核实。相关待批许可失效，退出或取消草案都不会恢复。</p>
  </section>
}

/** 追加只引用原版步骤。先让用户明确影响范围和冻结后果，未记录前不能与普通编辑混为一谈。 */
export function Supplement({review,body,setBody,affected,setAffected}:SupplementProps){
  const {steps}=review.snapshot.form
  return <>
    <label>补充内容<textarea aria-label="补充内容" rows={4} maxLength={8000} value={body}
      onChange={e=>setBody(e.target.value)}/></label>
    <section className="planGroup">
      <h3>选择受影响的原步骤</h3>
      {steps.map((step,index)=><label key={step.key} className="planOptions">
        <input type="checkbox" aria-label={'影响步骤'+(index+1)} checked={affected.includes(step.key)}
          onChange={e=>setAffected(e.target.checked?[...affected,step.key]:affected.filter(key=>key!==step.key))}/>
        步骤 {index+1} · {step.title}
      </label>)}
    </section>
    <p>仅所选步骤的输入会追加原文，下游步骤等待核对。</p>
    <p className="explain">补充只登记在本机，尚无执行者接收回执。分工仍需另行核对并确认。</p>
  </>
}
