import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import type {OrgView,Post} from '../shared/org'
import {items} from '../desktop/queueRecords'
import {stepSources} from '../desktop/queueSource'
import {isIsolatedProject} from '../desktop/queueState'
import {isReviewStore} from '../desktop/records'
import {plans} from './authFixture'
import {controlledProject} from './reviewFixture'

export const selectionQuestion='请只给一条建议，核对导出列顺序。'
const otherDraft='仅供阿宁留存的虚构草稿，不属于本次提问。'
const questionId=z.string().regex(/^W17-Q-[a-f0-9]{16}$/)
const digest=z.string().regex(/^[a-f0-9]{64}$/)
// 只有已由外层控制器核实的单题定稿可供选择。这里不接受其他答案、任职、引擎、操作或任务编号。
const receipt=z.strictObject({
  case:questionId,links:z.strictObject({thread:digest,turn:digest,installation:digest}),
  answer:z.strictObject({case:questionId,goal:z.literal('核对导出列顺序')})
})
type Project=ReturnType<typeof controlledProject>
type Source={project:Project,view:OrgView,author:Post,reviewer:Post}

/** 拒绝缺项、串用或重复的决定。错误只带固定标识，不向上级暴露草稿或实际回包。 */
function check(ok:unknown):asserts ok {
  if (!ok) throw Error('REVISION_CONFLICT')
}

/** 通过原成员对话保存单份任职草稿，不覆盖负责人任期输入，也不改变成员默认引擎。 */
function save(project:Project,view:OrgView,postId:string,body:string) {
  const {id:scopeId,revision}=view.scope
  const next=project.send({op:'draft',scopeId,revision,postId,body,override:''}).view
  check(next&&next.scope.id===scopeId)
  return next
}

/** 仅从刚建立的两名虚构任职中确定提问者。另一份已保存草稿用来验证未选内容不随提问或分工流转。 */
function questions(project:Project):Source {
  const {posts}=project.view
  const owner=posts.find(post=>post.name==='小林'),other=posts.find(post=>post.name==='阿宁')
  check(posts.length===2&&owner&&other&&owner.botId!==other.botId&&posts.every(post=>post.engine==='Codex'))
  // 保存的先后次序不能决定选哪条消息。小林并非最后写入的任职，正式取件只按稳定编号。
  const first=save(project,project.view,owner.id,selectionQuestion)
  const view=save(project,first,other.id,otherDraft)
  const author=view.posts.find(post=>post.id===owner.id),reviewer=view.posts.find(post=>post.id===other.id)
  check(author?.draft===selectionQuestion&&reviewer?.draft===otherDraft)
  return {project,view,author,reviewer}
}

/** 逐次从原窗口复查所在项目和两份任职。确认分工会推进项目修订，只有转任务前必须与提问修订完全相同。 */
function current(source:Source) {
  const {project,view}=source,{id:scopeId,revision}=view.scope
  const now=project.send({op:'sync',scopeId,revision}).view
  check(now?.scope.id===scopeId&&isDeepStrictEqual(now.posts,view.posts))
  check(now.resources.length===2&&now.resources.every(row=>row.available))
  return now
}

/** 复用原单任职输入检查，只返回已明确选择的小林正文。目录索引、记忆、其他任职与实际编号均不外发。 */
function selected(source:Source) {
  const {author,project,view}=source,{id:scopeId,revision}=view.scope
  check(current(source).scope.revision===revision)
  const input=project.send({op:'input',scopeId,revision,postId:author.id}).input
  // 问题只绑定当前任职，不继承同一机器上另一个项目、其他 Bot 或不同任期的草稿与配置。
  check(input?.scopeId===scopeId&&input.postId===author.id&&input.botId===author.botId&&input.permission===author.permission)
  check(input.engine==='Codex'&&input.draft===selectionQuestion&&input.sources.length===1&&input.sources[0].name==='前端')
  return input.draft
}

/** 按本例全新数据库的实际计数核对问答与任务边界。问答用量由原生控制器记录，不伪造项目步骤或占用任务额度。 */
function ledger(db:DatabaseSync,tasks:0|1) {
  check(isIsolatedProject(db)&&isReviewStore(db)&&!db.isTransaction)
  const row=db.prepare(`SELECT (SELECT count(*) FROM lead_tasks) AS tasks,
    (SELECT count(*) FROM plan_versions) AS versions,(SELECT count(*) FROM plan_drafts WHERE status='open') AS drafts,
    (SELECT count(*) FROM queue_items) AS queued,(SELECT count(*) FROM queue_attempts) AS attempts,
    (SELECT count(*) FROM queue_calls) AS calls,(SELECT count(*) FROM auth_actions) AS actions`).get()
  // 选择前不得遗留草案或审批，确认后只有两步等待，不把核对下一份分工解释为额外任务。
  check(row&&row.tasks===tasks&&row.versions===tasks&&row.drafts===0&&row.queued===tasks*2)
  check(row.attempts===0&&row.calls===0&&row.actions===0)
  return {tasks:row.tasks,drafts:row.drafts,queued:row.queued,attempts:row.attempts}
}

/** 以原任务重新查看已确认分工和两笔实际排队来源，核对提议人、单步覆盖及排除项均对应本条定稿。 */
function verifyPlan(db:DatabaseSync,source:Source,taskId:string,goal:string) {
  const {project,author,reviewer}=source,scopeId=source.view.scope.id
  const {submit}=plans(project.send,scopeId)
  const plan=submit({kind:'inspect',scopeId,taskId,entry:'project'}).model
  check(plan?.readOnly&&plan.baseVersion===1&&plan.form.goal===goal&&plan.form.deliveryId===author.id)
  // 原任职提议不能改写为本人提议，临时覆盖只属于阿宁的复核步骤。
  const {proposer,steps}=plan.form
  check(proposer.role==='member'&&proposer.postId===author.id&&proposer.leadRevision===0)
  check(steps.length===2&&steps[0].postId===author.id&&steps[0].override==='')
  check(steps[1].postId===reviewer.id&&steps[1].override==='Antigravity'&&steps[1].independent)
  const planned=stepSources(db,scopeId,taskId),queued=items(db,scopeId)
  // 不只检查表单。最终投递来源与排队正文须一致，最初问题、未选成员草稿均不能进入方案及实际输入。
  check(planned.length===2&&planned[0].engine==='Codex'&&planned[1].engine==='Antigravity')
  check(queued.length===2&&queued.every((row,i)=>row.state==='queued'&&!row.attemptId&&
    row.body===planned[i].input&&isDeepStrictEqual(row.source,planned[i])))
  const content=JSON.stringify([plan.form,plan.history,planned,queued])
  check(!content.includes(otherDraft)&&!content.includes(selectionQuestion))
  submit({kind:'close',sessionId:plan.sessionId})
}

/** 为刚被单步覆盖的复核人打开下一份未确认分工。查看原服务建议的实际默认值后关闭，不保存、提交或派发。 */
function verifyNext(source:Source) {
  const {project,reviewer}=source,{scope,posts}=current(source)
  check(posts.length===2&&posts.every(post=>post.engine==='Codex'&&!post.override))
  const {submit}=plans(project.send,scope.id)
  const next=submit({kind:'new',scopeId:scope.id,entry:'project',postId:reviewer.id,body:'核对下一份分工的默认设置'}).model
  // 下次仍由原任职默认值决定。若沿用了 Antigravity 或另换提议人，不能把本轮记录为单次覆盖。
  check(next&&!next.taskId&&!next.reviewId&&next.baseVersion===0&&next.form.steps.length===1)
  const [step]=next.form.steps
  check(next.form.proposer.postId===reviewer.id&&next.form.deliveryId===reviewer.id&&step.postId===reviewer.id)
  check(!step.override&&next.context.posts.find(post=>post.id===step.postId)?.engine==='Codex')
  submit({kind:'close',sessionId:next.sessionId})
}

/** 仅给全新 W17 双仓宿主建立单题通道。回执与“用本条拟定分工”分开消费，返回原开发步骤和脱敏统计。 */
export function selection(db:DatabaseSync,home:string,caseId:string) {
  check(questionId.safeParse(caseId).success&&isIsolatedProject(db)&&isReviewStore(db))
  const source=questions(controlledProject(db,home,3))
  let phase:'ready'|'asking'|'answered'|'closed'='ready',goal=''
  /** 一条合格的本轮最终建议只进入本机待选状态。错误回包也关闭本批，禁止随后换题补交。 */
  function accept(raw:unknown) {
    check(phase==='asking')
    phase='closed'
    const parsed=receipt.safeParse(raw)
    check(parsed.success&&parsed.data.case===caseId&&parsed.data.answer.case===caseId)
    // 三个原生关联必须独立。真实程序、版本和实际投递由上游核对，本地不从摘要推断额外资格。
    check(new Set(Object.values(parsed.data.links)).size===3)
    selected(source)
    const counts=ledger(db,0)
    // 只保留经核对的单条定稿。上游对象随后即使变化，也不能重新解释本次选中的内容。
    goal=parsed.data.answer.goal
    phase='answered'
    return {asked:true,...counts}
  }
  /** 仅在另一次明确选择时按 MessagePlan 的成员入口创建方案。沿用同一窗口核对、确认，不复制整个讨论。 */
  function choose() {
    check(phase==='answered')
    phase='closed'
    selected(source)
    ledger(db,0)
    // 采用当时提问的同一窗口和成员编号，不允许改用另一份已打开的草案。
    const {project,author,view}=source,scopeId=view.scope.id
    const {submit}=plans(project.send,scopeId)
    // 只把核实过的建议交给原入口，不能取最后一份草稿、默认联系人或任期签名代替选中消息。
    const initial=submit({kind:'new',scopeId,entry:'project',postId:author.id,body:goal}).model
    check(initial?.context.scope.revision===view.scope.revision&&initial.form.goal===goal&&initial.form.steps[0].input===goal)
    const key=project.confirm(initial)
    // 把正式确认版和下一次默认设置分开核实。计数必须在关闭后续草案后读取。
    verifyPlan(db,source,key.taskId,goal)
    verifyNext(source)
    const {tasks,queued,attempts}=ledger(db,1)
    return {key,proof:{selected:tasks,tasks,queued,attempts,unselectedExcluded:true,override:true,defaults:true,nextDefault:true}}
  }
  return {
    /** 初次取件与实际投递前均重新核权。没有从本题取出过草稿，不能仅凭形状正确的回包开始建任务。 */
    get question() {
      check(phase==='ready'||phase==='asking')
      phase='closed'
      ledger(db,0)
      const text=selected(source)
      phase='asking'
      return text
    },
    accept,choose
  }
}
