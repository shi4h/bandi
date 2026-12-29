import type {DatabaseSync} from 'node:sqlite'
import {localDecision} from './dispatch'
import {finalizedAnswer} from './history'
import {isIsolatedProject} from './queueState'
import {isApprovalStore,isReviewStore,type Records} from './records'
import {reviewSummary} from './reviewSummary'
import {pendingOrganizationQuestions} from './organizationQuestionStore'

// 回合、用户决定与文件操作分列。同一回合可以等待一份授权，不能把不同列相加作为任务总数。
export type ExitImpact={
  reserved:number,running:number,stopping:number,queued:number,paused:number,unknown:number,
  decisions:number,approvals:number,operations:number,unknownOperations:number,exports:number
}

/** 个人尝试只用当前任职可见的归属和终态。普通服务不持有在线执行器，旧 running 和缺定稿都须核实。 */
function personal(db:DatabaseSync,impact:ExitImpact) {
  const counts=db.prepare(`WITH replies AS (
    SELECT a.state,d.payload IS NOT NULL AS drafted,
      -- 与历史回看使用同一份定稿判据。正文只在库内核验，不返回文字或聊天身份。
      ${finalizedAnswer} AS complete
    FROM attempts a JOIN visible_history h ON h.attemptId=a.id AND h.scope=a.scope AND h.chat=a.chat
    JOIN bots b ON b.id=h.bot AND b.skill=h.skill JOIN skills s ON s.id=h.skill AND s.revision=h.skillRevision
    LEFT JOIN task_drafts d ON d.scope=h.scope AND d.chat=h.chat AND d.attemptId=h.attemptId
    -- 已经核实停止的尝试无需再次决定，不从历史失败文案或草稿名称推断状态。
    WHERE a.state IN ('running','unknown','completed','failed')
  ) SELECT count(*) FILTER (WHERE state IN ('running','unknown') OR
      (state='completed' AND complete IS NOT 1)) AS uncertain,
    count(*) FILTER (WHERE state='failed') AS failed,
    -- 同一草案的多次保存覆盖在同一来源下，只有当前正式草案构成待决定项。
    count(*) FILTER (WHERE drafted AND state='completed' AND complete) AS drafts FROM replies`).get()!
  impact.unknown=Number(counts.uncertain)
  impact.decisions=Number(counts.failed)+Number(counts.drafts)
  // 已接受成果与已写出文件是两次不同决定。未核实的写入仅按导出号统计，绝不打开目标或重放请求。
  impact.exports=Number(db.prepare("SELECT count(*) n FROM document_exports WHERE state='unknown'").get()!.n)
  personalTasks(db,impact)
}

/** 一项个人任务的受理号可有多个。按唯一队列查领取状态和本版待核对项，不读取交付正文、候选或反馈内容。 */
function personalTasks(db:DatabaseSync,impact:ExitImpact) {
  const counts=db.prepare(`WITH jobs AS (
    SELECT t.id,q.state,json_extract(t.target,'$.purpose') purpose,
      -- 已确证未启动的个人任务也会回到 ready。须按最后一次原领取区分，不能显示为自动等待派发。
      coalesce((SELECT a.state='not_started' FROM task_runs a WHERE a.queue=q.id ORDER BY a.rowid DESC LIMIT 1),0) retry,
      EXISTS(SELECT 1 FROM task_runs a WHERE a.queue=q.id AND a.state='unknown') pending
    FROM local_tasks t JOIN task_plans p ON p.task=t.id JOIN task_steps s ON s.plan=p.id
    JOIN task_queue q ON q.step=s.id JOIN visible_history h
      ON h.scope=t.scope AND h.chat=t.chat AND h.attemptId=t.sourceAttempt AND h.permission=t.permission
    -- 已验收版本的导出另行核对，不能再次计为待验收任务。
    LEFT JOIN document_acceptances done ON done.taskId=t.id
    WHERE done.taskId IS NULL
  ), current AS (
    -- 只关联任务本身最新的一版，已退回批次和手工修订不会让同一交付增加待验收数。
    SELECT j.*,d.version,d.deliveryId FROM jobs j LEFT JOIN documents d ON d.taskId=j.id
      AND d.version=(SELECT max(version) FROM documents WHERE taskId=j.id)
  )
  SELECT count(*) FILTER (WHERE pending OR state='unknown') uncertain,
    count(*) FILTER (WHERE NOT pending AND state='ready' AND NOT retry) queued,
    -- 已领取但回执不明时优先核实，既不当作可重试，也不提前显示验收。
    coalesce(sum(CASE
      WHEN pending OR state='unknown' THEN 0
      WHEN state='ready' THEN retry
      WHEN state='failed' OR version IS NULL THEN 1
      WHEN purpose='task-trial' THEN 0
      -- 最新版已退回只保留一项重做核对。逐条意见未决定时，不另计一份整版验收。
      WHEN EXISTS(SELECT 1 FROM feedback_returns r WHERE r.taskId=c.id AND r.version=c.version) THEN 1
      ELSE max(1,(SELECT count(*) FROM feedback_items i WHERE i.deliveryId=c.deliveryId AND i.raised<c.version
        AND NOT EXISTS(SELECT 1 FROM feedback_decisions f WHERE f.deliveryId=i.deliveryId
          AND f.version=c.version AND f.id=i.id)))
    END),0) decisions FROM current c`).get()!
  // 个人问答与任务分别登记，即使来源相同也必须保留各自未收回执的事实。
  impact.unknown+=Number(counts.uncertain)
  impact.queued+=Number(counts.queued)
  impact.decisions+=Number(counts.decisions)
}

/** 仅按活动队列当前回合汇总，不累加同一尝试的事件、计量记录或各版本工作卡。失联保留为待核实。 */
function queue(db:DatabaseSync,impact:ExitImpact) {
  const counts=db.prepare(`WITH current AS (
    SELECT CASE
      -- 领取记录不匹配或原权限冻结时，回合可能已有实际效果，只能提示核实。
      WHEN q.state IN ('claimed','running','stopping') AND
        ((q.queueHold=0 AND q.workState IN ('paused','unknown')) OR
          a.id IS NULL OR a.endedAt IS NOT NULL OR a.state<>q.state OR
          (q.state<>'claimed' AND a.startedAt IS NULL)) THEN 'unknown'
      -- 分工补充和撤权会直接冻结工作，不一定改写排队行。不能把这些项再列为可调度。
      WHEN q.state='queued' AND q.workState IN ('paused','unknown') THEN 'paused'
      ELSE q.state END state
    FROM queue_live q LEFT JOIN queue_attempts a ON a.id=q.attemptId AND a.itemId=q.id
    WHERE q.state NOT IN ('done','withdrawn') AND q.workState IS NOT 'withdrawn'
      -- 变更后原尝试收到停止或失败回执，决定权仍在分工补充，不能再增加一项队列重试。
      AND NOT (q.state IN ('failed','stopped') AND q.queueHold IS 0 AND q.workState IN ('paused','unknown'))
  ) SELECT count(*) FILTER (WHERE state='claimed') reserved,
    count(*) FILTER (WHERE state='running') running,count(*) FILTER (WHERE state='stopping') stopping,
    count(*) FILTER (WHERE state='queued') queued,count(*) FILTER (WHERE state='paused') paused,
    -- 同一次失败或正式停止只增加一项后续决定，不另列未知或在途。
    count(*) FILTER (WHERE state='unknown') uncertain,count(*) FILTER (WHERE state IN ('failed','stopped')) failed
    FROM current`).get()!
  impact.reserved=Number(counts.reserved)
  impact.running=Number(counts.running)
  impact.stopping=Number(counts.stopping)
  // 等待名额和次数均属于原排队项，不因总览额外显示调度或追加次数入口而重复计数。
  impact.queued+=Number(counts.queued)
  impact.paused=Number(counts.paused)
  impact.unknown+=Number(counts.uncertain)
  impact.decisions+=Number(counts.failed)
}

/** 仅在专用连接补计没有队列尝试的项目调用。计量只证明占用，缺少活动证据时一律返回待核实数量。 */
function uncertainProjectCalls(db:DatabaseSync) {
  // 登录追加复用已停工作的会话，但独立接收不建新队列行。只查活动队列会在断管或重开时漏掉这笔占用。
  if (!isIsolatedProject(db)) return 0
  return Number(db.prepare(`SELECT count(*) n FROM queue_calls c
    WHERE c.taskId IS NOT NULL AND c.state IN ('held','started')
      AND NOT EXISTS(SELECT 1 FROM queue_attempts a WHERE a.id=c.attemptId)
      -- 原尝试记录若缺失，队列已按当前工作号提示待核实。仍按尝试号去重，不能按会话合并前后两次调用。
      AND NOT EXISTS(SELECT 1 FROM queue_live q WHERE q.scope=c.scope AND q.taskId=c.taskId
        AND q.attemptId=c.attemptId AND q.state IN ('claimed','running','stopping','unknown')
        AND q.workState IS NOT 'withdrawn')`).get()!.n)
}

/** 草案只计当前基线上的原决定。三个入口共用草案号，补充导致下游冻结也不会增加草案份数。 */
function plans(db:DatabaseSync) {
  return Number(db.prepare(`SELECT count(*) n FROM plan_drafts d
    JOIN org_scopes s ON s.id=d.scope AND s.kind IN ('personal','project')
    JOIN org_posts p ON p.scope=d.scope AND p.active=1 AND p.id=json_extract(d.form,'$.deliveryId')
    -- 每份草案关联首次核对时的任务版，旧版本不能替新版本索取确认。
    WHERE d.status='open' AND d.baseVersion=coalesce(
      (SELECT max(version) FROM lead_tasks t WHERE t.scope=d.scope AND t.taskId=d.taskId),0)
      AND EXISTS(SELECT 1 FROM json_each(p.skills) WHERE value=json_extract(d.form,'$.deliverySkill'))
      -- 被替换的提议任期不能由接任者继承。只核存在和授权，不取提议人名称及原文。
      AND (json_extract(d.form,'$.proposer.role')='user' OR EXISTS(
        SELECT 1 FROM org_posts o WHERE o.scope=d.scope AND o.active=1 AND o.id=json_extract(d.form,'$.proposer.postId')
          AND (json_extract(d.form,'$.proposer.role')<>'lead' OR
            (s.leadId=o.id AND s.leadRevision=json_extract(d.form,'$.proposer.leadRevision')))))
      -- 任职仍在但能力被收回时同样要先修改草案。
      AND NOT EXISTS(SELECT 1 FROM json_each(d.form,'$.steps') step
        WHERE NOT EXISTS(SELECT 1 FROM org_posts o WHERE o.scope=d.scope AND o.active=1
          AND o.id=json_extract(step.value,'$.postId') AND EXISTS(
            SELECT 1 FROM json_each(o.skills) WHERE value=json_extract(step.value,'$.skill')))
        -- 已解绑或收回目录授权的步骤需先修订。跨项目同名授权不能补足原决定。
        OR EXISTS(SELECT 1 FROM json_each(step.value,'$.resourceIds') ref WHERE NOT EXISTS(
          SELECT 1 FROM org_grants g JOIN org_resources r ON r.scope=g.scope AND r.id=g.resource AND r.active=1
          WHERE g.scope=d.scope AND g.postId=json_extract(step.value,'$.postId') AND g.resource=ref.value)))`).get()!.n)
}

/** 组织样本的待批标记和确已交接的验收各计一次。仅核对当前任务版与有效任职，外部等待不算用户决定。 */
function waiting(db:DatabaseSync,impact:ExitImpact) {
  const counts=db.prepare(`SELECT count(*) FILTER (WHERE w.approvalId IS NOT NULL) approvals,
    count(*) FILTER (WHERE w.approvalId IS NULL AND h.kind='accept') decisions
    -- 工作号按项目隔离，原任务各版的交付人不能替换本版决定归属。
    FROM org_work w JOIN lead_task_steps s ON s.scope=w.scope AND s.step=w.id AND s.workGroup=w.plan
    JOIN lead_tasks t ON t.scope=s.scope AND t.plan=s.plan
    JOIN org_posts p ON p.scope=w.scope AND p.id=w.postId AND p.active=1
    -- 旧版的等待段即使被意外保留，也不能挂到同号新工作上。
    LEFT JOIN task_waits h ON h.scope=t.scope AND h.taskId=t.taskId AND h.version=t.version
      AND h.step=w.id AND h.endedAt IS NULL
    WHERE w.active=1 AND w.expired=0 AND w.state='waiting' AND s.refused=0
      AND t.version=(SELECT max(version) FROM lead_tasks WHERE scope=t.scope AND taskId=t.taskId)
      -- 只有步骤显式依赖交付人时才核实这份任职。
      AND (w.deliveryPostId IS NULL OR EXISTS(
        SELECT 1 FROM org_posts o WHERE o.scope=w.scope AND o.id=w.deliveryPostId AND o.active=1))
      -- 撤权卡片不从旧待批号复活。只查当前项目与原执行者共同拥有的绑定。
      AND NOT EXISTS(SELECT 1 FROM org_work_resources ref WHERE ref.scope=w.scope AND ref.step=w.id
        AND NOT EXISTS(SELECT 1 FROM org_grants g JOIN org_resources r ON r.scope=g.scope AND r.id=g.resource
          WHERE g.scope=w.scope AND g.postId=w.postId AND g.resource=ref.resource AND r.active=1))`).get()!
  if (!isApprovalStore(db)) impact.approvals=Number(counts.approvals)
  impact.decisions+=Number(counts.decisions)
}

/** 专用库只认真实申请和独立结果。未消费许可必须仍在原回合和时限内，已领取操作即使失权也保留未明风险计数。 */
function operations(db:DatabaseSync,impact:ExitImpact) {
  const counts=db.prepare(`WITH actions AS (
    SELECT a.state,a.proved,
      -- 同一办理时点比较批准和过期时间，避免跨秒读取把同一操作拆成两种状态。
      w.approvalId=a.id AND w.expired=0 AND w.state='running' AND w.active=1 AND
      coalesce(a.decidedAt,a.createdAt)<=? AND a.expiresAt>? AND EXISTS(
        SELECT 1 FROM queue_items q JOIN queue_attempts r ON r.itemId=q.id AND r.id=q.attemptId
        JOIN org_posts p ON p.scope=q.scope AND p.id=w.postId AND p.active=1
        -- 绑定失效后原入口不能重新计入，但已经领取且未取得回执的操作仍须核实。
        JOIN org_grants g ON g.scope=p.scope AND g.postId=p.id AND g.resource=json_extract(a.context,'$.resourceId')
        JOIN org_resources b ON b.scope=g.scope AND b.id=g.resource AND b.active=1
        WHERE q.scope=a.scope AND q.taskId=a.taskId AND q.step=a.step AND q.attemptId=a.attemptId
          AND q.state='running' AND r.state='running' AND r.startedAt IS NOT NULL AND r.endedAt IS NULL
          AND p.permission=json_extract(a.context,'$.permission')) AS live
    -- 领取会释放临时待批号，此后只按动作自身的状态查证，不能用工作卡替代结果。
    FROM auth_evidence a JOIN org_work w ON w.scope=a.scope AND w.id=a.step
  ) SELECT count(*) FILTER (WHERE state='pending' AND live) approvals,
    count(*) FILTER (WHERE state='running' OR (state='approved' AND live)) operations,
    -- 丢失原回执不能仅凭成功或失败标签排除风险。退出提示不授予重试、撤销或查询原件的资格。
    count(*) FILTER (WHERE state='unknown' OR (proved=0 AND state IN ('succeeded','failed'))) uncertain
    FROM actions`)
  // 授权与领取须使用同一个截止时刻，避免同次调查跨过有效期后凭空少算一项。
  const now=new Date().toISOString()
  const row=counts.get(now,now)!
  impact.approvals=Number(row.approvals)
  impact.operations=Number(row.operations)
  impact.unknownOperations=Number(row.uncertain)
}

/** 每份当前分工最多计一项交付决定。只读本库原卡的核权结果和回执，不复查文件或触发交付操作。 */
function reviews(db:DatabaseSync) {
  // 仅看在任和交付阶段会把已失效的权限版算作待验收，也会漏掉已验收后才发现的封存破损。
  // 由任务主键去重，原卡按最新取证核对实际执行、复核和来源。被撤权或没有成果时不返回摘要。
  const targets=db.prepare(`SELECT scope,taskId,planVersion FROM review_tasks r
    WHERE planVersion=(SELECT max(version) FROM lead_tasks WHERE scope=r.scope AND taskId=r.taskId)`).all()
  let pending=0
  for (const row of targets) {
    // 复用原卡的复核判断，不能把曾经有权查看的投递当作今天仍待本人验收。
    const target={scopeId:String(row.scope),taskId:String(row.taskId),version:Number(row.planVersion)}
    const summary=reviewSummary(db,target)
    // 与总览一致，缺证和受阻都需用户核对，不能当成在途回合或恢复原验收入口。
    if (summary&&['submitted','returned','stale','unknown','blocked'].includes(summary.stage)) pending++
  }
  return pending
}

/** 仅供主进程退出前按需查询已验证的当前库。一次只读快照只交付分类计数，不触发重连、清扫、审批或文件检查。 */
export function exitImpact(records:Records):ExitImpact {
  return localDecision(records,false,()=>{
    const impact:ExitImpact={reserved:0,running:0,stopping:0,queued:0,paused:0,unknown:0,
      decisions:0,approvals:0,operations:0,unknownOperations:0,exports:0}
    const {db}=records
    const appId=db.prepare('PRAGMA application_id').get()?.application_id
    // 个人预览没有组织表。拒绝未登记类型，不能捕获缺表错误后用零掩盖无法确定的退出影响。
    if (appId!==0x42445031&&appId!==0x42445032&&!isApprovalStore(db)&&!records.nativeWork) throw Error('DATABASE_CONFLICT')
    personal(db,impact)
    if (appId===0x42445031) return impact
    // 任职提问不在个人尝试或项目队列中，原先退出时会漏报。只计独立登记且未收到定稿的本任期提问。
    impact.unknown+=pendingOrganizationQuestions(records)
    queue(db,impact)
    impact.unknown+=uncertainProjectCalls(db)
    // 专用表只能由 Records 已验明的对应连接读取。未完成手动终端和窗口编辑另由原生窗口层汇总。
    impact.decisions+=plans(db)
    waiting(db,impact)
    if (isApprovalStore(db)) operations(db,impact)
    if (isReviewStore(db)) impact.decisions+=reviews(db)
    return impact
  })
}
