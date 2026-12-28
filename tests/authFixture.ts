import {randomUUID} from 'node:crypto'
import {isAbsolute} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {OrganizationService} from '../desktop/organization'
import {meterView} from '../desktop/queueMeter'
import type {AuthKey} from '../desktop/authContext'
import type {OrgAction} from '../shared/org'
import type {PlanCommand,PlanEdit,PlanModel} from '../shared/plan'
import type {QueueCommand} from '../shared/queue'

type WithoutId<T>=T extends {requestId:string}?Omit<T,'requestId'>:never
type Send=(action:WithoutId<OrgAction>,paths?:string[])=>ReturnType<OrganizationService['handle']>
type Scenario='template'|'login'
const change='仅模拟短信，验证码 5 分钟有效'

/** 只为本次样本开启模拟队列。每次提交单独签发请求号，入口拒绝后不能补写不完整的证据。 */
export function windowFor(db:DatabaseSync,scopeId?:string):Send{
  const service=new OrganizationService(db,false,true)
  const send:Send=(action,paths)=>{
    const reply=service.handle({...action,requestId:randomUUID()},paths)
    if(reply.error)throw Error('模拟组织操作失败 '+action.op+' '+reply.error)
    return reply
  }
  // 操作已建任务时，须先回到该虚构项目，不能拿主会话的其他同名任务代替。
  if(scopeId&&send({op:'visit',targetId:scopeId}).view?.scope.id!==scopeId)throw Error('无法进入原虚构项目')
  return send
}

/** 只为本轮新建且已完成组织初始化的空样本装载一次，拒绝重复造样、沿用旧项目或在写锁内核验文件。 */
export function fresh(db:DatabaseSync,home:string){
  if(db.isTransaction||!isAbsolute(home))throw Error('需要新建独立演练目录和空闲连接')
  const empty=db.prepare(`SELECT count(*)=1 AND min(kind)='personal'
    AND NOT EXISTS(SELECT 1 FROM org_resources) AND NOT EXISTS(SELECT 1 FROM org_work)
    AND NOT EXISTS(SELECT 1 FROM plan_drafts) AND NOT EXISTS(SELECT 1 FROM queue_items)
    AND NOT EXISTS(SELECT 1 FROM queue_calls) AND NOT EXISTS(SELECT 1 FROM org_receipts) AS ok FROM org_scopes`).get()
  if(!empty?.ok)throw Error('需要本轮新建的空白演练库')
}

/** 按虚构场景在指定父目录选择并授权唯一前端，返回原项目和资源号，供审批和受控提议共用。 */
export function project(send:Send,home:string,scenario:Scenario){
  const personal=send({op:'open'}).view!.scope
  const base={scopeId:personal.id,revision:personal.revision}
  const candidates=send({op:'pick',...base},[home]).candidates!
  const selected=candidates.find(row=>row.name==='前端')
  if(!selected||!['服务','小程序'].every(name=>candidates.some(row=>row.name===name)))throw Error('虚构目录尚未备齐')
  // 临时候选编号不能充当资源或路径。由服务完成真实身份复核，再取得新的持久资源号。
  const [preview]=send({op:'preview',...base,ids:[selected.id]}).preview!
  const selection=[{id:preview.id,alias:preview.name}]
  const name=scenario==='login'?'A 商城':'导出服务'
  const created=send({op:'project',...base,selection,name,botName:'小林',engine:'Codex',skills:['项目跟进']}).view!
  const {id:scopeId,revision}=created.scope
  const resourceId=created.resources[0].id
  // 绑定不自动授予执行者，仍需一份明确的配置决定。引擎名只作模拟来源，不运行实际客户端。
  send({op:'configure',scopeId,revision,postId:created.posts[0].id,engine:'Codex',skills:['项目跟进'],resources:[resourceId]})
  return {scopeId,resourceId}
}

/** 首版和新版都经同一窗口的草案、核对与确认流程，避免测试自行拼出一份有效确认记录。 */
export function plans(send:Send,scopeId:string){
  /** 以和窗口相同的草案、会话和版本提交，避免测试自行拼出一份有效确认记录。 */
  function submit(command:PlanCommand){
    const result=send({op:'plan',command}).plan
    if(!result||result.problem)throw Error('模拟方案未获确认')
    return structuredClone(result)
  }
  /** 每次编辑只沿用本次服务签发的草案修订号，核对与最终确认分开。 */
  function edit({draftId,sessionId,baseVersion,revision}:PlanModel,edit:PlanEdit){
    return submit({kind:'edit',scopeId,draftId,sessionId,baseVersion,revision,edit})
  }
  return {submit,edit}
}

/** 在原项目确认首版分工。W17 可换用固定只读提议输入，原登录样本仍用既定前置，短信与期限留待明确追加。 */
export function plan(send:Send,scopeId:string,resourceId:string,scenario:Scenario,
                     loginInput='用本地用户导出模板的虚构字段核对登录表单输入，先将模板首行调整为姓名、房间、电话。'){
  const {submit,edit}=plans(send,scopeId)
  const login=scenario==='login'
  const body=login?'开发登录':'核对导出列顺序'
  const initial=submit({kind:'new',scopeId,entry:'project',body}).model!
  const {form}=initial
  form.acceptance=login?'登录表单可校验本地虚构输入。':'导出顺序为姓名、房间、电话，保留原备注并核对测试结果。'
  // 源文件的独立版本和精确补丁由操作审批层核对，此处只有执行范围、目标和依赖。
  const step=form.steps[0]
  const title=login?'开发登录表单':'调整导出模板'
  const input=login?loginInput:'核对前端模板的标题顺序，保留用户备注。'
  form.steps=[
    {...step,key:scenario,title,input,resourceIds:[resourceId]},
    {...step,key:'check',title:'核对测试结果',input:'等待前序提供实际测试回执。',dependsOn:[scenario]}
  ]
  // 仅确认服务刚核对的这份草案，不绕过任职、目录和依赖检查直接登记工作。
  const checked=edit(initial,{kind:'review',form}).model!
  const {taskId,version}=edit(checked,{kind:'confirm',reviewId:checked.reviewId!})
  if(!taskId||version!==1)throw Error('虚构任务首版尚未成立')
  return {scopeId,taskId,version}
}

/** 仅配置一个模拟名额和一次调用，再由显式调度产生实际队列尝试。后续步骤没有可自动启动的额度。 */
function start(send:Send,task:Omit<AuthKey,'stepId'>){
  /** 队列只能经专用受限命令推进，不直接设置运行状态、回合或审批记录。 */
  function queue(command:QueueCommand){
    return send({op:'queue',command}).queue!.view
  }
  queue({kind:'capacity',expected:0,capacity:1})
  queue({kind:'budget',...task,revision:0,amount:1})
  const view=queue({kind:'dispatch',scopeId:task.scopeId})
  // 只证明隔离的模拟端执行过一次，不能以此声称模型、命令或写入已经发生。
  if(view.occupied!==1||view.groups[0]?.budget.used!==1)throw Error('模拟启动次数不符')
}

/** 实窗与单测共用。调用方只传全新 AUTH 库和已准备固定 CSV 的虚构父目录，返回首步的真实工作编号。 */
export function seedAuth(db:DatabaseSync,home:string,scenario:Scenario='template'):AuthKey{
  fresh(db,home)
  const send=windowFor(db)
  // 分别确认任职、任务和调度。授权及结果表由审批测试按各自场景另行建立。
  const {scopeId,resourceId}=project(send,home,scenario)
  const task=plan(send,scopeId,resourceId,scenario)
  start(send,task)
  const [row]=db.prepare("SELECT step FROM queue_items WHERE scope=? AND taskId=? AND state='running'").all(scopeId,task.taskId)
  if(!row?.step)throw Error('未找到正在执行的虚构步骤')
  return {...task,stepId:String(row.step)}
}

/** 在隔离样本按当前额度修订明确追加一次。只增加可调用次数，不请求调度，不设置操作许可。 */
export function increaseAuthBudget(db:DatabaseSync,{scopeId,taskId,version}:AuthKey):void{
  const service=new OrganizationService(db,false,true)
  const {revision}=meterView(db,scopeId,taskId)
  const reply=service.handle({op:'queue',requestId:randomUUID(),command:{
    kind:'budget',taskId,version,revision,amount:1}})
  if(reply.error||!reply.queue)throw Error('未能追加本次虚构任务的额度')
}

/** 由当前确认版的实际工作编号还原样本逻辑步骤，不按任务名称或列表次序挑选。 */
export function mapping(db:DatabaseSync,{scopeId,taskId,version}:Omit<AuthKey,'stepId'>){
  const source=db.prepare('SELECT mapping FROM plan_versions WHERE scope=? AND taskId=? AND version=?')
    .get(scopeId,taskId,version)
  if(!source)throw Error('未找到虚构方案')
  return new Map<string,string>(JSON.parse(String(source.mapping)))
}

/** 在原任务明确记录补充，返回草案号。此时只冻结原步骤及下游，不生成接收、停止或新版确认凭证。 */
export function recordAuthChange(db:DatabaseSync,key:AuthKey):string{
  const {scopeId,taskId,stepId,version:baseVersion}=key
  const steps=mapping(db,key)
  const affected=['login','template'].filter(name=>steps.get(name)===stepId)
  if(affected.length!==1)throw Error('原虚构步骤不符')
  // 打开追加与明确提交分开。动作执行端不会收到模拟短信或其他外发意图。
  const {submit,edit}=plans(windowFor(db,scopeId),scopeId)
  const proposal=submit({kind:'append',scopeId,taskId,baseVersion,body:change,entry:'project'}).model!
  const answer=edit(proposal,{kind:'record',body:change,affected})
  if(!answer.model?.recorded)throw Error('未能记录虚构补充')
  return answer.model.draftId
}

/** 用户明确撤回本次补充时只撤回方案，不续用先前的操作许可或重新调度。 */
export function cancelAuthChange(db:DatabaseSync,key:AuthKey,draftId:string) {
  const {scopeId,version,taskId}=key
  const {submit,edit}=plans(windowFor(db,scopeId),scopeId)
  const model=submit({kind:'open',scopeId,draftId,entry:'project'}).model!
  if (!model.recorded||model.baseVersion!==version||model.taskId!==taskId) throw Error('追加来源不符')
  edit(model,{kind:'cancel',reason:'先保留原登录范围'})
}

/** 分别提交模拟停止和接收回执。每次重读原条目和修订，不将停止推断为接收或把接收推断为用户同意。 */
function acknowledge(db:DatabaseSync,send:Send,{scopeId,taskId,stepId,version}:AuthKey){
  const row=db.prepare("SELECT id FROM queue_items WHERE scope=? AND taskId=? AND step=? AND state='running'")
    .get(scopeId,taskId,stepId)
  if(!row)throw Error('原虚构步骤未运行')
  for(const signal of ['stopped','received'] as const){
    // 同一原条目先取得终态才允许提交接收，两个凭证都由真实队列按线程和回合登记。
    const groups=send({op:'queue',command:{kind:'list',scopeId}}).queue!.view.groups
    const group=groups.find(item=>item.taskId===taskId&&item.version===version)
    const item=group?.rows.find(item=>item.itemId===row.id)
    if(!item?.signals.includes(signal))throw Error('原回合尚不接受此模拟凭证')
    send({op:'queue',command:{kind:'sample',scopeId,signal,itemId:item.itemId,token:item.token}})
  }
}

/** 仅确认已登记的模拟短信决定，返回尚未启动的新实际步骤。业务采纳不增加额度，也不产生动作许可。 */
export function confirmAuthChange(db:DatabaseSync,key:AuthKey,draftId:string):AuthKey{
  return confirmRecordedChange(db,key,draftId,send=>acknowledge(db,send,key))
}

/** 按原草案和工作号核对新版。旧样本提供模拟回执，受控提议只复查已登记的独立证据，二者不能互补。 */
export function confirmRecordedChange(db:DatabaseSync,key:AuthKey,draftId:string,verify:(send:Send)=>void):AuthKey{
  const {scopeId,taskId}=key
  const send=windowFor(db,scopeId)
  const {submit,edit}=plans(send,scopeId)
  const proposal=submit({kind:'open',scopeId,draftId,entry:'project'}).model!
  // 确保只对同一原步骤和同一份虚构补充给出回执，拒绝跨任务或错误草案。
  const step=proposal.form.steps.find(item=>item.key==='login'||item.key==='template')
  if(!step||mapping(db,key).get(step.key)!==key.stepId||!proposal.recorded||
    proposal.taskId!==taskId||proposal.baseVersion!==key.version||proposal.body!==change)throw Error('原虚构补充不符')
  verify(send)
  // 依据最新回合事实重新核对，验收要求写明有效期。此时尚无实现或验证完成凭证。
  const form={...proposal.form,acceptance:proposal.form.acceptance+' '+change}
  const reviewed=edit(proposal,{kind:'review',form}).model!
  const result=edit(reviewed,{kind:'confirm',reviewId:reviewed.reviewId!})
  if(result.taskId!==taskId||result.version!==key.version+1)throw Error('虚构新版未生效')
  // 受影响步骤必须换号，旧动作、旧线程和旧许可不跟随逻辑名称转入新版。
  const task={scopeId,taskId,version:result.version}
  const stepId=mapping(db,task).get(step.key)
  if(!stepId||stepId===key.stepId)throw Error('虚构版本未重建工作')
  return {...task,stepId}
}

/** 只在测试显式要求调度时提交一次。是否已启动仍由调用方查原步骤、尝试和计量验证。 */
export function dispatchAuth(db:DatabaseSync,key:AuthKey):void{
  const steps=mapping(db,key)
  if(![steps.get('login'),steps.get('template')].includes(key.stepId))throw Error('虚构步骤不符')
  // 新建窗口默认位于个人空间。必须先进入原项目，不能从主会话绕开指定范围的调度检查。
  windowFor(db,key.scopeId)({op:'queue',command:{kind:'dispatch',scopeId:key.scopeId}})
}
