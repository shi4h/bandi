import type {DatabaseSync} from 'node:sqlite'
import type {WorkView} from '../shared/orgWork'

// 只登记步骤依赖的权限。此处的待批编号用于标记旧请求失效，不能作为执行许可。
export const orgWorkSchema=`
  CREATE TABLE org_work(
    scope TEXT NOT NULL, id TEXT NOT NULL, plan TEXT NOT NULL, title TEXT NOT NULL, postId TEXT NOT NULL,
    deliveryPostId TEXT, approvalId TEXT, reason TEXT NOT NULL DEFAULT '',
    -- 方案变更只归档被替代的步骤，其余继续用原工作编号，不能再次入队。
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    -- 只有队列发起的暂停可按原方案恢复。追加、撤权和改派须走各自的重新核对流程。
    queueHold INTEGER NOT NULL DEFAULT 0 CHECK(queueHold IN (0,1)),
    -- 已开始过的步骤即使后来暂停也不能从旧入口整步撤回。后续待发文字仍可在队列逐条撤回。
    hasAttempt INTEGER NOT NULL DEFAULT 0 CHECK(hasAttempt IN (0,1)),
    expired INTEGER NOT NULL DEFAULT 0 CHECK(expired IN (0,1)),
    state TEXT NOT NULL CHECK(state IN ('waiting','running','done','paused','unknown','withdrawn')),
    PRIMARY KEY(scope,id), UNIQUE(scope,plan,id), UNIQUE(scope,approvalId));
  CREATE TABLE org_work_resources(
    scope TEXT NOT NULL, resource TEXT NOT NULL, step TEXT NOT NULL,
    PRIMARY KEY(scope,resource,step), FOREIGN KEY(scope,step) REFERENCES org_work(scope,id));
  -- 两端必须来自同一范围和已确认方案，避免按同名步骤把暂停传播到其他项目或其他版本。
  CREATE TABLE org_work_edges(
    scope TEXT NOT NULL, parent TEXT NOT NULL, child TEXT NOT NULL, plan TEXT NOT NULL,
    PRIMARY KEY(scope,parent,child),
    FOREIGN KEY(scope,plan,parent) REFERENCES org_work(scope,plan,id),
    FOREIGN KEY(scope,plan,child) REFERENCES org_work(scope,plan,id));
`

type WorkInput = {
  id:string; title:string; postId:string; planId?:string; state?:'waiting'|'running'|'done'
  requiresDeliveryPostId?:string; approvalId?:string; resourceIds?:string[]; dependsOn?:string[]
  preserveBlock?:boolean
}
type Loss = {postId:string}|{resourceId:string;postId?:string;refreshed?:true}
type Cause = Loss|{withdraw:string}
export const workLabels={waiting:'等待中',running:'执行中',done:'已完成',paused:'已暂停',unknown:'待核实',withdrawn:'已撤回'} as const
type Step = Pick<WorkView,'id'|'title'|'postId'|'reason'> & {
  state:keyof typeof workLabels;approvalId:string|null;expired:number;hasAttempt:number
}

/** 范围由服务核权后传入，写入必须与外层任职变更或用户决定一起提交，不能留下局部暂停。 */
function checkScope(db:DatabaseSync,scopeId:string,write:boolean) {
  if (!scopeId) throw Error('SCOPE_DENIED')
  if (write && !db.isTransaction) throw Error('INVALID_REQUEST')
}

/** 内部登记已核权步骤，按前序在先的顺序构图。仅需要交付人参与的步骤显式记录该任职。 */
export function registerWork(db:DatabaseSync,scopeId:string,input:WorkInput) {
  checkScope(db,scopeId,true)
  const {id,title,postId,planId='default',state='waiting',dependsOn=[],resourceIds=[]}=input
  if (!id || !title.trim() || !postId || !planId) throw Error('INVALID_REQUEST')
  // 只允许引用已经存在的同方案步骤，禁止环和向已失权的链条追加新工作。
  const previous=db.prepare('SELECT state FROM org_work WHERE scope=? AND plan=? AND id=? AND active=1')
  let reason=''
  for (const parent of dependsOn) {
    const prior=previous.get(scopeId,planId,parent)?.state
    if (!prior) throw Error('SCOPE_DENIED')
    // 已经开始的步骤必须有已完成的前序，不能绕过暂停或把未知当作成功。
    if (prior==='done') continue
    if (state!=='waiting') throw Error('REVISION_CONFLICT')
    if (prior==='waiting' || prior==='running') continue
    // 新版方案可能继续依赖另一份待核对补充冻结的工作，不能因为重新确认就解除前序的暂停。
    if (!input.preserveBlock) throw Error('REVISION_CONFLICT')
    reason='前序仍受阻，请先核对相关工作。'
  }
  // 保存原任职和许可引用。换项目负责人或调整默认值都不会改写已确认步骤。
  db.prepare(`INSERT INTO org_work(scope,id,plan,title,postId,deliveryPostId,approvalId,state,reason)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(scopeId,id,planId,title,postId,input.requiresDeliveryPostId??null,
    input.approvalId??null,reason?'paused':state,reason)
  // 依赖具体资源编号，解绑同路径的另一个项目不触发该步骤暂停。
  const resource=db.prepare('INSERT INTO org_work_resources VALUES(?,?,?)')
  for (const ref of new Set(resourceIds)) resource.run(scopeId,ref,id)
  const edge=db.prepare('INSERT INTO org_work_edges VALUES(?,?,?,?)')
  for (const parent of new Set(dependsOn)) edge.run(scopeId,parent,id,planId)
}

/** 将步骤事实投影到组织页。失权、撤回后旧待批请求永久失效，已启动或结果未知时不提供撤回。 */
function describe({id,title,postId,state,approvalId,reason,expired,hasAttempt}:Step):WorkView {
  const stopped=state==='paused' || state==='unknown' || state==='withdrawn'
  return {id,title,postId,status:workLabels[state],reason,canWithdraw:!hasAttempt&&(state==='waiting'||state==='paused'),
    approvalExpired:approvalId!==null && (stopped||!!expired)}
}

/** 只回查当前范围的步骤，不根据 Bot 公共身份或项目负责人决定数据归属。 */
export function listWork(db:DatabaseSync,scopeId:string):WorkView[] {
  checkScope(db,scopeId,false)
  const rows=db.prepare('SELECT * FROM org_work WHERE scope=? AND active=1 ORDER BY rowid').all(scopeId) as Step[]
  return rows.map(describe)
}

// 暂停后再撤任也要收回队列恢复权。漏掉待核实项会让失权前的迟到结果错误放行下游。
const affected=`
  WITH RECURSIVE direct(id) AS (
    SELECT id FROM org_work WHERE scope=$scope AND active=1 AND (
      (id=$withdraw AND hasAttempt=0 AND state IN ('waiting','paused')) OR
      ((state IN ('waiting','running') OR queueHold=1) AND (
        ($resource IS NULL AND (postId=$post OR deliveryPostId=$post)) OR
        -- 缩减单一任职的目录权限时取交集，其他执行者仍可在自己的授权内使用同一目录。
        (($post IS NULL OR postId=$post) AND id IN
          (SELECT step FROM org_work_resources WHERE scope=$scope AND resource=$resource)))))
  ), impacted(id) AS (
    SELECT id FROM direct
    UNION
    SELECT edge.child FROM impacted
      JOIN org_work_edges edge ON edge.scope=$scope AND edge.parent=impacted.id
      JOIN org_work child ON child.scope=$scope AND child.id=edge.child
      WHERE child.active=1 AND (child.state IN ('waiting','running') OR child.queueHold=1)
  )
  SELECT *,id IN (SELECT id FROM direct) AS directLoss FROM org_work
    WHERE scope=$scope AND id IN (SELECT id FROM impacted) ORDER BY rowid`

/** 按直接失权、前序受阻和已启动区分提示。保留执行者，绝不把未知结果当成未启动重发。 */
function stop(step:Step & {directLoss:number},cause:Cause):Step {
  if ('withdraw' in cause && step.id===cause.withdraw)
    return {...step,state:'withdrawn',reason:'用户已撤回，未启动。'}
  if (step.state==='running'||step.state==='unknown')
    return {...step,state:'unknown',reason:'执行结果待核实，不能自动重试。'}
  // 组织页不能替用户确认新方案。只说明当前阻碍及重开前需要的决定。
  // 更新后的目录仍然可用，受影响的是按旧档案确认的分工。明确区分原件失效与用户主动重扫，避免误导用户解绑。
  const lost='resourceId' in cause?(cause.refreshed?'所需目录索引已更新':'所需目录不可用'):'所需任职已撤销'
  const reason=step.directLoss?lost:'前序已受阻或撤回'
  return {...step,state:'paused',reason:reason+'，可撤回或重新核对分工并确认。'}
}

/** 预览和确认共用影响算法。确认时重新查询当前状态，关联许可随状态一同失效。 */
function changeWork(db:DatabaseSync,scopeId:string,cause:Cause,apply:boolean):WorkView[] {
  checkScope(db,scopeId,apply)
  const rows=db.prepare(affected).all({
    $scope:scopeId,$post:'withdraw' in cause?null:cause.postId??null,
    $resource:'resourceId' in cause?cause.resourceId:null,$withdraw:'withdraw' in cause?cause.withdraw:null
  }) as (Step & {directLoss:number})[]
  // 条件更新防止迟到的撤回覆盖已经开始的工作。任一步冲突由外层回滚本次变更。
  const update=db.prepare('UPDATE org_work SET state=?,reason=?,queueHold=0 WHERE scope=? AND id=? AND state=?')
  return rows.map(row=>{
    const next=stop(row,cause)
    if (apply && update.run(next.state,next.reason,scopeId,row.id,row.state).changes!==1)
      throw Error('REVISION_CONFLICT')
    return describe(next)
  })
}

/** 任职和目录同时指定时只移除该执行者对该目录的权限，单独指定则撤任或解绑。单纯换任不调用。 */
export function impactWork(db:DatabaseSync,scopeId:string,loss:Loss,apply:boolean):WorkView[] {
  return changeWork(db,scopeId,loss,apply)
}

/** 用户只能撤回本范围未开始的步骤。已暂停项的下游已冻结，撤回它不会恢复任何工作。 */
export function withdrawWork(db:DatabaseSync,scopeId:string,workId:string):void {
  checkScope(db,scopeId,true)
  // 旧卡片的工作编号即使仍能追溯，也不能用于操作历史方案。
  const step=db.prepare('SELECT state FROM org_work WHERE scope=? AND id=? AND active=1').get(scopeId,workId)
  if (!step) throw Error('SCOPE_DENIED')
  // 撤回和启动相斥，不能把执行中或结果未知的工作提前释放。
  if (!changeWork(db,scopeId,{withdraw:workId},true).length) throw Error('REVISION_CONFLICT')
}
