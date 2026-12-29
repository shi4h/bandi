import type {DatabaseSync} from 'node:sqlite'
import type {OrgView} from '../shared/org'
import type {PlanModel} from '../shared/plan'
import type {ReviewTarget} from '../shared/review'
import {originalOrderAcceptance,type AuthKey} from '../desktop/authContext'
import {reviewSource} from '../desktop/reviewAccess'
import {runLoginChecks} from '../desktop/reviewChecks'
import {bindReview,saveEdition,type ReviewBinding} from '../desktop/reviewRecords'
import {freshEdition} from '../desktop/reviewEvidence'
import {atomic} from '../desktop/queueRecords'
import {isolateProject} from '../desktop/queueState'
import {isReviewStore} from '../desktop/records'
import {proposalInput} from '../desktop/projectCodex'
import {confirmAuthChange,fresh,mapping,plans,recordAuthChange,windowFor} from './authFixture'

type Sender=ReturnType<typeof windowFor>

/** 只选择虚构双仓。开发者仅有前端目录，复核人独立任职。W17 将本次覆盖与默认引擎分开。 */
function project(send:Sender,home:string,override=false) {
  const personal=send({op:'open'}).view!.scope
  const base={scopeId:personal.id,revision:personal.revision}
  const items=send({op:'pick',...base},[home]).candidates!
  const ids=items.filter(item=>['前端','服务'].includes(item.name)).map(item=>item.id)
  if (ids.length!==2) throw Error('独立样本缺少指定检出')
  // 两个目录与所需能力按方案分配。登录例子不选择目录，不能通过共用任职继承导出文件。
  const preview=send({op:'preview',...base,ids}).preview!
  const selection=preview.map(({id,name})=>({id,alias:name}))
  const view=send({op:'project',...base,selection,name:'导出服务',botName:'小林',engine:'Codex',skills:['项目跟进']}).view!
  const {id:scopeId,revision}=view.scope
  const front=view.resources.find(row=>row.name==='前端')!.id
  // 任职本身不授予任何客户端调用权。单步覆盖仅在方案中登记，不能重写默认引擎。
  const first=send({op:'configure',scopeId,revision,postId:view.posts[0].id,engine:'Codex',
    skills:['项目跟进'],resources:[front]}).view!
  const both=send({op:'appoint',scopeId,revision:first.scope.revision,botName:'阿宁',
    engine:override?'Codex':'Antigravity',skills:['代码复核']}).view!
  const reviewer=both.posts.find(post=>post.name==='阿宁')!
  return send({op:'configure',scopeId,revision:both.scope.revision,postId:reviewer.id,
    engine:reviewer.engine,skills:reviewer.skills,resources:both.resources.map(row=>row.id)}).view!
}

/** 按本窗口草案与提议人确认分工。本机额外样例写入验收条件，开发者仍只收到原虚构表头和限定提议。 */
function plan(send:Sender,view:OrgView,key:'template'|'login',controlled=false,choice?:{selected?:PlanModel;originalOrder?:true}) {
  const {selected,originalOrder}=choice??{}
  const scopeId=view.scope.id,login=key==='login'
  const {submit,edit}=plans(send,scopeId)
  const body=login?'核对模拟登录有效期':'核对导出列顺序'
  const initial=selected??submit({kind:'new',scopeId,entry:'project',body}).model!
  const {form}=initial,step=form.steps[0]
  // 旧项目默认值用于对照，新要求由后续正式补充采用，不能在旧版上改数字。
  form.acceptance=login?'本机模拟登录，项目默认验证码有效 10 分钟，拒绝错码。':originalOrder?originalOrderAcceptance:
    '对照服务约定检查导出首行，保留其他行。允许在退回后附上虚构空房间号用例。'
  const front=view.resources.find(row=>row.name==='前端')!.id
  const template=controlled?proposalInput:'只允许调整导出模板标题，保留用户备注。'
  form.steps=[{...step,key,title:login?'核对模拟登录':'调整导出模板',
    input:login?'仅按当前要求在内存验证模拟登录，不外发。':template,resourceIds:login?[]:[front]},
    // 本次仅核对原步骤给出的差异和测试结果，不能从聊天或全盘路径装配输入。
    {...step,key:'check',title:'独立复核',postId:view.posts.find(post=>post.name==='阿宁')!.id,override:controlled?'Antigravity':step.override,
      independent:true,skill:'代码复核',dependsOn:[key],input:'只收本版指定输入与测试回执，列明未验证项。',
      resourceIds:login?[]:view.resources.map(row=>row.id)}]
  const checked=edit(initial,{kind:'review',form}).model!
  const {taskId,version}=edit(checked,{kind:'confirm',reviewId:checked.reviewId!})
  if (!taskId||version!==1) throw Error('本地虚构分工未确认')
  return {scopeId,taskId,version}
}

/** 只在全新独立库建立双仓和两名默认 Codex 任职。先问答的演练延后调用 confirm，建项目本身不产生任务。 */
export function controlledProject(db:DatabaseSync,home:string,amount:1|3) {
  if (isReviewStore(db)!==(amount===3)) throw Error('SCOPE_DENIED')
  fresh(db,home)
  if (amount===3) isolateProject(db,'delivery')
  const send=windowFor(db),view=project(send,home,true)
  let spent=false
  /** 复用原窗口确认所选草案并设置专用上限，返回原开发步骤。原提议和交付夹具仍可直接建立固定分工。 */
  function confirm(selected?:PlanModel,originalOrder?:true):AuthKey {
    // 确认分工和设置预算各有正式决定。若后者失败也不可重新建任务，防止再次提交留下重复工作。
    if (spent) throw Error('REVISION_CONFLICT')
    spent=true
    const target=plan(send,view,'template',true,{selected,originalOrder})
    // 名额始终只有一个。开发、本机补测、独立复核分别确认，额度本身不授予文件操作或引擎使用权。
    send({op:'queue',command:{kind:'capacity',expected:0,capacity:1}})
    send({op:'queue',command:{kind:'budget',...target,revision:0,amount}})
    const stepId=mapping(db,target).get('template')
    if (!stepId) throw Error('待核对的开发步骤不存在')
    return {...target,stepId}
  }
  return {send,view,confirm}
}

/** 仅在全新审批库确认一次受控提议。返回原开发步骤，审批和复核不会随造样启动。 */
export function seedProposal(db:DatabaseSync,home:string):AuthKey {
  return controlledProject(db,home,1).confirm()
}

/** 仅在新建双仓交付库确认受控分工。领取原开发步骤时才绑定复核，防止造样产生虚假启动或执行结果。 */
export function seedDelivery(db:DatabaseSync,home:string):AuthKey {
  return controlledProject(db,home,3).confirm()
}

/** 预设本包的有限模拟额度。登记次数不代表调度，更不授权写入、运行命令或短信发送。 */
function launch(db:DatabaseSync,send:Sender,target:ReviewTarget,key:string) {
  const {scopeId,taskId}=target
  send({op:'queue',command:{kind:'budget',...target,revision:0,amount:8}})
  send({op:'queue',command:{kind:'dispatch',scopeId}})
  const stepId=mapping(db,target).get(key)
  const row=stepId&&db.prepare("SELECT attemptId FROM queue_items WHERE scope=? AND taskId=? AND step=? AND state='running'")
    .get(scopeId,taskId,stepId)
  if (!stepId||!row||!row.attemptId) throw Error('未取得本次开发尝试')
  return {key:{...target,stepId},attemptId:String(row.attemptId)}
}

/** 先实际运行旧规则，再由同一任务追加、终止旧回合和重新确认本次五分钟要求。保留旧结果但不自动测试新版。 */
function loginSample(db:DatabaseSync,send:Sender,view:OrgView) {
  const first=plan(send,view,'login')
  const {key,attemptId}=launch(db,send,first,'login')
  const legacy={version:first.version,attemptId,test:runLoginChecks(10)}
  const {scopeId,taskId,version}=confirmAuthChange(db,key,recordAuthChange(db,key))
  // 首次打开即能并列旧结果及本版未执行状态。新旧测试始终区分尝试号和本次规则。
  const source:ReviewBinding={...reviewSource(db,{scopeId,taskId,version},true),kind:'login',legacy}
  atomic(db,()=>{
    bindReview(db,source)
    saveEdition(db,source,freshEdition(source,2))
  })
}

/** 只供首次独立复核演练使用。两个任务共用模拟名额，首个实际补丁仍需从 AUTH 的原步骤另行批准。 */
export function seedReview(db:DatabaseSync,home:string):AuthKey {
  if (!isReviewStore(db)) throw Error('需要本次独立复核演练库')
  fresh(db,home)
  const send=windowFor(db),view=project(send,home)
  send({op:'queue',command:{kind:'capacity',expected:0,capacity:2}})
  loginSample(db,send,view)
  // 已经登记的登录复核由本人明确启动。第二次调度只能启动尚未建立操作申请的导出开发步骤。
  const target=plan(send,view,'template')
  const {key}=launch(db,send,target,'template')
  bindReview(db,{...reviewSource(db,target,true),kind:'export'})
  return key
}
