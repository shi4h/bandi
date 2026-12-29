import type {Post,Scope} from '../shared/org'
import type {PlanModel} from '../shared/plan'

type Appointment=Pick<Post,'id'|'botId'|'permission'>
type Rules=ReadonlyArray<Readonly<Post['memories'][number]>>
export type RuleSource={scope:Pick<Scope,'id'|'kind'|'revision'|'leadId'|'leadRevision'>,
  read:(executor:Appointment)=>Rules|undefined}
export type StepRules=ReadonlyMap<string,Rules>

/** 只从本人当前项目已核权的任职中按需取规则。不给编辑器整份联系人、草稿或其他角色的资料。 */
export function projectRules(scope:Scope,posts:ReadonlyArray<Appointment&Pick<Post,'memories'>>):RuleSource|undefined{
  if(scope.kind!=='project')return
  // 公共成员可跨项目任职，成员名和身份都不足以替代同一任职及其当时的授权版本。
  return {scope,read:executor=>posts.find(post=>post.id===executor.id&&post.botId===executor.botId&&
    post.permission===executor.permission)?.memories}
}

/** 先核对整稿执行任职与服务快照。后一步已失效时，不应连前一步的规则也预先读出。 */
function executors(model:PlanModel){
  if(!model.review)return
  const {form,posts}=model.review.snapshot
  if(form.steps.length!==model.form.steps.length)return
  const selected=new Map<string,Appointment>()
  // 既不能用新输入套旧核对，也不能用同名步骤匹配不同任职。
  for(const [index,step] of form.steps.entries()){
    const original=model.form.steps[index]
    if(original?.key!==step.key||original.input!==step.input||original.postId!==step.postId)return
    // 交付人和提议人同样出现在参与者清单中，不能把他们的规则套到执行步骤。
    const verified=posts.find(post=>post.id===step.postId)
    const executor=model.context.posts.find(post=>post.id===step.postId)
    if(!verified||!executor||verified.permission!==executor.permission)return
    selected.set(step.key,executor)
  }
  return selected
}

/** 仅给本次核对的每一步取执行任职的规则。项目、任期或版本变化时直接撤下，不重读或沿用上轮结果。 */
export function rulesForPreview(model:PlanModel,source?:RuleSource):StepRules|undefined{
  const {context,history}=model
  if(!source||!model.reviewId||!model.revision||model.readOnly||model.warning||model.error)return
  if(model.baseVersion!==(history.versions.at(-1)?.version??0))return
  // 来源与分工分别核权，切换中即使同名或同一负责人也不能把旧会话的规则带入新卡。
  const current=source.scope,{scope}=context
  if(scope.kind!=='project'||current.kind!=='project'||scope.id!==current.id||scope.revision!==current.revision||
    scope.leadId!==current.leadId||scope.leadRevision!==current.leadRevision)return
  const selected=executors(model)
  if(!selected)return
  // 同一核对里，任一任职已失效就不再展示整组对照。仍在任但没有规则时沿用原输入展示。
  const rules=new Map<string,Rules>()
  for(const [key,executor] of selected){
    const values=source.read(executor)
    if(!values)return
    if(values.length)rules.set(key,values)
  }
  return rules
}

/** 按核对顺序并排显示原输入与逐条规则。文字差异不能证明冲突，保留原调整和确认入口，不产生审批或执行输入。 */
export function PlanRuleReview({number,input,rules}:{number:number,input:string,rules:Rules}){
  return <div className="planGroup" role="group" aria-label={'步骤 '+number+' 规则对照'}>
    <div className="planText">
      <div><b>本步输入</b><p className="excerpt">{input||'未填写'}</p></div>
      <div><b>本项目 · 执行任职已确认规则</b>
        {rules.map((rule,i)=><p key={rule.id} className="excerpt">{i+1}．{rule.body}</p>)}
      </div>
    </div>
    <p className="explain">规则仅供本机对照。本次只按步骤输入，不自动附带或改写规则。请逐条判断是否冲突，需修改可选“调整方案”。</p>
  </div>
}
