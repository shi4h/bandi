import type {DatabaseSync} from 'node:sqlite'
import type {DeliveryTarget} from '../shared/nativeDelivery'
import {deliveryPlan,outstandingIssues} from './nativeDeliveryAccess'
import type {Candidate} from '../shared/projectIndex'
import type {AgentRun} from './providers/projectAgent'
import type {QueueSource} from './queueSource'
import {bindings} from './orgFolders'
import {deliveryFiles,safeText} from './nativeReviewEvidence'
import {assertNativeDeliverySource,checkPriorReview,deliveryCurrent,deliveryGit} from './nativeDeliverySource'
import {latestDelivery,type Edition} from './nativeDeliveryRecords'

export type DeliveryIntent={source:QueueSource;root:Candidate;kind:'develop'|'review';question:string}
export type DeliveryRun=DeliveryIntent & {attemptId:string;run:AgentRun}

/** 对照参与任职、目录与对应工作编号。交付时重新读取已有分工，不能只凭同名目录或之前核过的绝对路径授权。 */
export function deliveryRoot(db:DatabaseSync,edition:Edition) {
  const {target,rootId,developer,reviewer}=edition
  const plan=deliveryPlan(db,target)
  let root:Candidate|undefined
  for(const id of [developer,...(reviewer?[reviewer]:[])]) {
    const step=plan.steps.find(step=>step.id===id)
    if(!step||step.resourceIds.length!==1)throw Error('SCOPE_DENIED')
    const post=plan.snapshot.posts.find(post=>post.id===step.postId)
    if(!post||!db.prepare('SELECT 1 FROM org_posts WHERE scope=? AND id=? AND permission=? AND active=1')
      .get(target.scopeId,post.id,post.permission))throw Error('SCOPE_DENIED')
    // 只在实际授予这次任职的目录里查唯一选中项，绝不从其他成员或项目借用同路径的授权。
    const selected=bindings(db,target.scopeId,post.id).find(item=>item.id===step.resourceIds[0])
    if(!selected||selected.index.candidate.identity!==rootId||
      selected.index.version!==plan.snapshot.resources.find(item=>item.id===selected.id)?.version)throw Error('SCOPE_DENIED')
    root=selected.index.candidate
  }
  if(!root)throw Error('SCOPE_DENIED')
  return root
}

/** 从已确认的原队列行恢复任务范围。程序、模型、源版本与任务许可仍由调用方的逐次运行守卫负责。 */
export function deliveryTarget(source:QueueSource):DeliveryTarget {
  if(!source.taskId||!source.step||source.paths.length!==1)throw Error('研发交付须明确选择一个执行目录。')
  return {scopeId:source.scope,taskId:source.taskId,version:source.version}
}

/** 核查实际队列中的尝试与本次投递相符。回执关闭后禁止沿用原操作、转交另一任务或按同名执行人签收。 */
export function deliveryAttempt(db:DatabaseSync,input:DeliveryRun) {
  const {attemptId,source,root,run}=input
  if(run.signal.aborted||!run.valid()||run.cwd!==root.path||run.client.engine!==source.engine||!run.client.current()||
    run.mcp||run.manager||run.session||run.permission!==(input.kind==='develop'?'ask':'read'))throw Error('SCOPE_DENIED')
  const row=db.prepare(`SELECT 1 FROM queue_live q JOIN queue_attempts a ON q.attemptId=a.id AND q.id=a.itemId
    WHERE q.scope=? AND q.taskId=? AND q.step=? AND q.attemptId=? AND a.endedAt IS NULL
      AND q.state IN ('claimed','running') AND json_extract(q.source,'$.stamp')=?`)
    .get(source.scope,source.taskId,source.step,attemptId,source.stamp)
  if(!row)throw Error('REVISION_CONFLICT')
  // 执行器只负责本步。写入、测试、复核各边界还须核交付人、共同任职及原退回意见，防止审批途中撤权。
  deliveryPlan(db,deliveryTarget(source))
  assertNativeDeliverySource(db,source)
}

/** 逐项核对原文再按编号列入本版。将正文提前转为 JSON 会使中文句末换行、源码引号被误认成本机根路径。 */
function issueText(issues:Edition['view']['issues']) {
  return issues.map(({number,body})=>{
    safeText(body)
    return '#'+number+' '+body
  }).join('\n')
}

/** 准备投递给独立复核的最小文字，另由复核器在单独许可页核对所选原件和实际差异。排除开发私聊和执行器路径。 */
function reviewPrompt(db:DatabaseSync,input:DeliveryIntent,edition?:Edition) {
  const {root,source,question}=input
  const stage=edition?.view.stage
  if(source.engine!=='Antigravity'||!edition||edition.target.version!==source.version||
    (stage!=='reviewing'&&!(stage==='rejected'&&edition.view.review?.decision==='approved'&&!edition.view.review.text))||
    !edition.reviewRequired||edition.view.checks?.status!=='passed'||edition.reviewer!==source.step)
    throw Error('缺少本版核实后的开发和测试结果，请先回原步骤检查。')
  assertNativeDeliverySource(db,source)
  checkPriorReview(db,edition)
  if(deliveryRoot(db,edition).identity!==root.identity||!deliveryCurrent(root,edition))
    throw Error('本版文件、目录或任职已变化，请重新核对。')
  // 真实测试与额外未测事项分开说明，不能将仅语法检查描述为功能已经验证。
  const {checks,issues,patch}=edition.view
  const feedback=issueText(issues)
  for(const text of [patch,checks.description,checks.output??''])safeText(text)
  // 差异原样展示，此处不制造反斜杠。独立客户端的外层协议仍由复核器统一编码并再次向本人展示。
  return ['请只按本轮已批准差异和给定材料复核，对每条意见分别给依据。其他改动不能归给本次开发。',
    '本版用户要求\n'+question,'待核对意见\n'+(feedback||'无'),'本轮已批准差异\n'+patch,
    '已执行检查\n'+checks.description,'退出码 '+checks.exitCode,'结果\n'+checks.output].join('\n\n')
}

/** 生成实际开发提示和后续核验用的完整原件清单。只有核对页已展示的单文件才可由开发者提议修改。 */
export function developmentInput(db:DatabaseSync,input:DeliveryIntent) {
  const {source,question,root}=input
  const target=deliveryTarget(source),plan=deliveryPlan(db,target)
  const developer=plan.steps.find(step=>step.id===source.step)
  if(source.engine!=='Codex'||!developer||developer.postId!==source.postId||developer.skill!=='代码开发')
    throw Error('请为代码开发步骤选择本机 Codex。')
  const review=plan.steps.filter(step=>step.skill==='代码复核'||step.independent)
  // 独立审核不得隐式换引擎、收件范围或依赖关系。当前只交接一个目录的一次开发与一次独立审查。
  if(review.length>1||review.some(step=>!step.dependsOn.includes(developer.key)||step.resourceIds.length!==1||
    step.resourceIds[0]!==developer.resourceIds[0]||(step.override||plan.snapshot.posts.find(p=>p.id===step.postId)?.engine)!=='Antigravity'))
    throw Error('请让一位 Antigravity 复核人依赖开发步骤，并选同一目录。')
  const prior=latestDelivery(db,source.scope,source.taskId!)?.edition
  if(prior&&(prior.view.stage==='accepted'||prior.target.version===source.version))
    throw Error('本分工已有开发记录，请回原任务核对后再确认新版。')
  const issues=outstandingIssues(db,prior)
  // 退回意见在问题核对之后才拼入。先检查每条原文，再校完整提示，保留所见的换行、引号与编号。
  const feedback=issueText(issues)
  const files=deliveryFiles(root,question)
  const {head,git}=deliveryGit(root)
  // 原件已经按相对名和完整 UTF-8 正文单独核实。长度只用于区分末行换行与分节留白，不截断任何内容。
  const originals=files.map(({path,text})=>'本次原件 '+path+'（完整原文，UTF-8 共 '+
    Buffer.byteLength(text)+' 字节）\n'+text).join('\n\n')
  // 只传已获准文件和明确退回项。不可把原回合、旧操作、原权限或私人对话自动拼入本版输入。
  const prompt='仅用 apply_patch 对以下文件中的一个提出一次原位修改。不要调用命令、新增、移动、删除文件或自行运行测试。'+
    '完成后说明修改及未测试部分，逐项回应退回意见。若无法更改请说明原因，不能声称已交付。\n'+
    '用户要求\n'+question+'\n\n待解决意见\n'+(feedback||'无')+'\n\n'+originals
  safeText(prompt)
  return {target,files,prompt,head,git,issues,feedback,owner:plan.owner.name,reviewer:review[0]?.id}
}

/** 宿主用相同函数核对预览与真实投递，防止核对期间文件、意见或执行范围发生变化仍按旧许可发送。 */
export function deliveryPreview(db:DatabaseSync,input:DeliveryIntent) {
  const target=deliveryTarget(input.source)
  if(input.source.paths[0]!==input.root.path)throw Error('SCOPE_DENIED')
  safeText(input.question)
  if(input.kind==='develop')return developmentInput(db,input).prompt
  const prompt=reviewPrompt(db,input,latestDelivery(db,target.scopeId,target.taskId)?.edition)
  safeText(prompt)
  return prompt
}
