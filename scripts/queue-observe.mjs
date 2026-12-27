import assert from 'node:assert/strict'

/** 只读本次独立应用生成的版本 4 测试库。按受理次序编号，省去线程、回合、审批和本机路径。 */
export async function queueSnapshot({app,profile,folder},capacity) {
  const report=await app.evaluate(({app},{profile,folder})=>{
    const {dirname,basename,join}=process.getBuiltinModule('node:path')
    const {lstatSync}=process.getBuiltinModule('node:fs')
    const root=dirname(profile),file=join(profile,'bandi-p2.sqlite')
    // 同时核对窗口、试验包和临时目录层级，避免同名文件把观察指向其他库。
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder||folder!==join(root,'app')||
      profile!==join(root,'profile')||!/^bandi-org-[A-Za-z0-9]+$/.test(basename(root))) throw Error('隔离窗口不匹配')
    // 观察者没有初始化、修正或清理能力，链接、错误文件或版本不明时放弃读取。
    if (!lstatSync(root).isDirectory()||!lstatSync(profile).isDirectory()||!lstatSync(file).isFile())
      throw Error('队列观察目录不匹配')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const {DatabaseSync}=load('node:sqlite')
    const db=new DatabaseSync(file,{readOnly:true})
    try {
      // 先校验应用和表结构版本，拒绝按演练库字段解释来源不明的记录。
      if (db.prepare('PRAGMA application_id').get().application_id!==0x42445032||
          db.prepare('PRAGMA user_version').get().user_version!==4) throw Error('队列观察版本不符')
      db.exec('BEGIN')
      // 用同一只读快照区分草案受理和分工确认，避免把其中任一时点记成实际启动。
      const tasks=db.prepare(`SELECT s.name AS scope,t.title,t.version,t.deliveryName AS delivery,
        CASE WHEN s.kind='project' THEN b.name END AS lead,r.at AS receivedAt,v.confirmedAt,
        json_array_length(v.review,'$.snapshot.resources') AS sources
        FROM plan_versions v JOIN lead_tasks t USING(scope,taskId,version)
        JOIN org_scopes s ON s.id=v.scope LEFT JOIN org_posts p ON p.id=s.leadId
        LEFT JOIN org_bots b ON b.id=p.botId JOIN plan_drafts d ON d.draftId=v.draftId
        JOIN plan_receipts r ON r.requestId=d.batch ORDER BY v.rowid`).all()
      // 普通问题没有工作步骤，保留它们的队列编号，后续按各自事件核对受理与执行。
      const items=db.prepare(`SELECT i.ordinal AS n,s.name AS scope,json_extract(i.source,'$.title') AS title,
        json_extract(i.source,'$.executor') AS executor,json_extract(i.source,'$.engine') AS engine,
        i.state,w.state AS stepState, i.taskId IS NULL AS question FROM queue_items i JOIN org_scopes s ON s.id=i.scope
        LEFT JOIN org_work w ON w.id=i.step AND w.scope=i.scope ORDER BY i.ordinal`).all()
      // 原占用和已经开始分开统计。一次模拟回执只能作用于对应尝试。
      const attempts=db.prepare(`SELECT a.rowid AS n,i.ordinal AS item,a.state,c.state AS charge,
        c.reservedAt,a.startedAt,a.endedAt FROM queue_attempts a JOIN queue_items i ON a.itemId=i.id
        JOIN queue_calls c ON c.attemptId=a.id ORDER BY a.rowid`).all()
      // 同一时刻可能有多条记录，使用服务序号还原先后，不能按展示时间估算并发峰值。
      const events=db.prepare(`SELECT e.seq,i.ordinal AS item,a.rowid AS attempt,e.label,e.detail,e.at
        FROM queue_events e JOIN queue_items i ON i.id=e.itemId
        LEFT JOIN queue_attempts a ON e.attemptId=a.id ORDER BY e.seq`).all()
      // 预留也占名额。正式调用表应为空，模拟尝试不能充当真实客户端的用量凭证。
      const count=sql=>Number(db.prepare(sql).get().n)
      return {tasks,items,attempts,events,capacity:count('SELECT capacity AS n FROM queue_capacity'),
        active:count("SELECT count(*) AS n FROM queue_calls WHERE state IN ('held','started')"),
        external:count('SELECT count(*) AS n FROM attempts')}
    } finally {db.close()}
  },{profile,folder})
  // 依据数据库中逐条事实重放实际占用轨迹。打断请求和未知回执都不能提前减掉一个名额。
  const active=new Set(),started=new Set()
  let peak=0
  for (const event of report.events) {
    if (event.label==='已预留') {
      assert.ok(!active.has(event.attempt))
      active.add(event.attempt)
      peak=Math.max(peak,active.size)
    }
    // 同一尝试只能使用已有预留启动一次，重放也不能多算或重复释放。
    if (event.label==='模拟已启动') {
      assert.ok(active.has(event.attempt)&&!started.has(event.attempt))
      started.add(event.attempt)
    }
    if (['已核实停止','模拟完成','模拟失败'].includes(event.label)) assert.ok(active.delete(event.attempt))
  }
  // 这些场景会占满名额并逐项结束，最终按事件推算的占用须与当下的计量记录一致。
  assert.equal(peak,capacity)
  assert.equal(report.capacity,capacity)
  assert.equal(active.size,report.active)
  assert.equal(report.active,0)
  assert.equal(report.external,0)
  assert.equal(report.tasks.length,3)
  assert.equal(report.items.filter(row=>row.question).length,2)
  assert.equal(started.size,report.attempts.length)
  return {...report,peak,simulatedStarts:started.size,clientUsage:'未知',cost:'未知'}
}
