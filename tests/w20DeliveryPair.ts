import {atomic,enqueue,items} from '../desktop/queueRecords'
import {checkSource} from '../desktop/queueSource'
import {plans,windowFor} from './authFixture'
import {winParallel} from './winParallel'

type Session=Parameters<typeof winParallel>[0]

/** 仅在新增双路受控角色的空库登记两个不投递的对照项。现有工作和预留由 One 原实例路由建立。 */
function waiting(db:Session['db']) {
  const [a,b,...others]=items(db)
  if(!a||!b||others.length||a.scope===b.scope||a.state!=='queued'||b.state!=='queued'||
    a.lane===b.lane||a.attemptId||b.attemptId||!a.taskId||!b.taskId)throw Error('SCOPE_DENIED')
  // A2 沿用首项已确认的任职、配置与会话。只作为本批等待项，不给另一次发送额度，不伪造任一执行状态。
  checkSource(db,a.source,true)
  atomic(db,()=>{
    checkSource(db,a.source,false)
    enqueue(db,a.source,'仅作本机同会话等待对照，不提交第三题。',a.lane)
  })
  // 独立 C 使用另一份确认分工，供两个名额占满时对照。未提供额度或引擎实例，不能绕过双路授权外发。
  const send=windowFor(db),personal=send({op:'open'}).view!.scope
  const project=send({op:'project',scopeId:personal.id,revision:personal.revision,name:'名额核对',selection:[],
    botName:'小禾',engine:'Codex',skills:['项目跟进']}).view!.scope
  const scopeId=project.id,{submit,edit}=plans(send,scopeId)
  const draft=submit({kind:'new',scopeId,entry:'project',body:'仅等名额的虚构任务'}).model!
  const form={...draft.form,acceptance:'仅观察本机并发名额，不投递。'}
  const checked=edit(draft,{kind:'review',form}).model!
  const result=edit(checked,{kind:'confirm',reviewId:checked.reviewId!})
  if(!result.taskId||result.version!==1||items(db).length!==4)throw Error('REVISION_CONFLICT')
}

/** 只由专用 qpair 服务在新库创建后调用一次。原握手前同步布置等待对照，不改任何已有并发档的核权、限额和回执。 */
export function w20Pair(session:Session,channel:string) {
  const handoff=winParallel(session,channel,2)
  waiting(session.db)
  return handoff
}
