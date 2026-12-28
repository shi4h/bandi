import {tmpdir} from 'node:os'
import {basename,dirname,isAbsolute,join,relative} from 'node:path'
import {prior} from './auth-proof.mjs'

/** 只接受本轮临时包的固定双仓布局。先比对夹具参数，再把最少的检查条件传给 Electron 主进程。 */
export async function observeDual({app,profile,folder,root,paths,database}) {
  if (!isAbsolute(root)||relative(tmpdir(),dirname(root))||!/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))||
    profile!==join(root,'profile')||folder!==join(root,'app')||database!==join(profile,'bandi-p2.sqlite'))
    throw Error('双引擎观察只允许本轮独立组织包')
  // 不接收任意文件清单，未选仓库、凭据标记、依赖和历史目录均不属于本次观察范围。
  const sample=join(root,'商城研发'),front=join(sample,'前端'),service=join(sample,'服务')
  if (paths?.front!==front||paths.service!==service||paths.template!==join(front,'导出模板.csv')||
    paths.agreement!==join(service,'字段约定.csv')) throw Error('缺少本轮双仓样本')
  return app.evaluate(observeStore,{root,profile,folder,database,sample,front,service,prior})
}

/** 核对运行中的包和原件，在同一只读事务中比对分工、排队与执行事实。回传值只含固定词表和计数。 */
function observeStore({app},{root,profile,folder,database,sample,front,service,prior}) {
  const {join,relative}=process.getBuiltinModule('node:path')
  const {Buffer}=process.getBuiltinModule('node:buffer')
  const {lstatSync,realpathSync,readFileSync}=process.getBuiltinModule('node:fs')
  if (app.getPath('userData')!==profile||app.getAppPath()!==folder) throw Error('当前窗口与演练包不匹配')

  /** 逐级拒绝目录链接和非独立原件，避免样本被替换后跟随外部目标。文件返回长度供限量核对。 */
  function check(path,file=false) {
    const stat=lstatSync(path,{throwIfNoEntry:false})
    if (!stat||stat.isSymbolicLink()||(file?!stat.isFile()||stat.nlink!==1:!stat.isDirectory())||
      relative(path,realpathSync.native(path))) throw Error('临时目录或原件身份异常')
    return stat.size
  }

  /** 白名单文件逐字节匹配，包含换行和未提交改动。发现偏差停止观察，不将实际文字放入错误或证据。 */
  function unchanged(directory,name,expected) {
    const path=join(directory,name),bytes=Buffer.from(expected)
    if (check(path,true)!==bytes.length||!readFileSync(path).equals(bytes)) throw Error('双仓样本原件已变化')
    return true
  }

  /** 仅检查虚构原件和双仓目录确实存在。这里不运行 Git，也不以工作树字节推断暂存区状态。 */
  function originals() {
    for (const dir of [sample,front,service,join(front,'.git'),join(service,'.git')]) check(dir)
    return {
      模板及用户备注:unchanged(front,'导出模板.csv',prior),
      服务字段约定:unchanged(service,'字段约定.csv','姓名,房间,电话\n'),
      未选用例:unchanged(front,'空房间号用例.csv','姓名,房间,电话\n小禾,,示例号码\n'),
      前端既有改动:unchanged(front,'字段说明.md','# 前端甲原文 · 已暂存甲\n导出列：初始字段\n复核：未暂存甲\n'),
      服务原件:unchanged(service,'字段说明.md','# 服务乙原文\n导出列：服务字段\n')
    }
  }

  /** 允许本机确认、追加和自动登记等待项。任何其他执行或审批迹象均中止，不从本地账本推算客户端费用。 */
  function execution(db) {
    const counts=db.prepare(`SELECT
      (SELECT count(*) FROM attempts) AS 问答尝试,
      (SELECT count(*) FROM task_runs) AS 个人任务领取,
      (SELECT count(*) FROM plan_sample_attempts) AS 模拟尝试,
      (SELECT count(*) FROM plan_sample_artifacts) AS 模拟成果,
      (SELECT count(*) FROM org_work WHERE approvalId IS NOT NULL OR expired<>0) AS 审批标记,
      (SELECT count(*) FROM org_work WHERE hasAttempt<>0 OR state NOT IN ('waiting','paused')) AS 异常工作,
      (SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN
        ('auth_actions','auth_decisions','auth_results','review_versions','review_events')) AS 专用审批或复核表,
      (SELECT count(*) FROM queue_items WHERE state<>'queued' OR armed<>0 OR attemptId IS NOT NULL
        OR taskId IS NULL) AS 非初始排队,
      (SELECT count(*) FROM queue_events WHERE attemptId IS NOT NULL OR label<>'已排队') AS 非排队事件,
      (SELECT count(*) FROM queue_items q WHERE NOT EXISTS (SELECT 1 FROM plan_versions v
        WHERE v.scope=q.scope AND v.taskId=q.taskId)) AS 分工外排队,
      (SELECT count(*) FROM queue_attempts) AS 队列领取,
      (SELECT count(*) FROM queue_attempts WHERE startedAt IS NOT NULL) AS 已启动,
      (SELECT count(*) FROM queue_calls) AS 预留或计次记录,
      (SELECT count(*) FROM queue_budgets) AS 次数追加,
      (SELECT capacity FROM queue_capacity WHERE singleton=1) AS 并发名额,
      (SELECT count(*) FROM queue_receipts) AS 队列操作回执,
      (SELECT count(*) FROM plan_events WHERE kind IN ('received','stopped','verified')) AS 执行回执`).get()
    // 组织和方案操作回执仅证明本地保存成功，不能把它们计为客户端接收。
    for (const [name,value] of Object.entries(counts)) if (value!==0) throw Error('发现预期外记录：'+name)
    return counts
  }

  /** 只比较已绑定目录与两份已核验根，不按数据库路径读取磁盘。只有 C 项目可拥有这两份绑定。 */
  function resources(db,scope,label) {
    const rows=db.prepare(`SELECT id,json_extract(catalog,'$.candidate.path') AS path
      FROM org_resources WHERE scope=? AND active=1`).all(scope)
    const expected=label==='C'?[front,service]:[]
    if (rows.length!==expected.length||expected.some(path=>!rows.some(row=>!relative(path,row.path))))
      throw Error('项目目录不符合双仓约定')
    return new Map(rows.map(row=>[row.id,row.path]))
  }

  /** 通过原分工的工作编号核对实际入队来源。沿用前版的工作不重复入队，登记的引擎和目录必须一致。 */
  function workState(db,plan,step,folders) {
    const row=db.prepare(`SELECT w.active,w.state,json_extract(q.source,'$.engine') AS engine,
      json_extract(q.source,'$.paths') AS paths FROM org_work w JOIN queue_items q
      ON q.scope=w.scope AND q.step=w.id WHERE w.scope=? AND q.taskId=? AND w.plan=? AND w.id=?
      AND w.postId=? AND json_extract(q.source,'$.postId')=w.postId
      AND json_extract(q.source,'$.scope')=w.scope AND json_extract(q.source,'$.taskId')=q.taskId
      AND json_extract(q.source,'$.step')=w.id`)
      .all(plan.scope,plan.taskId,plan.workGroup,step.id,step.postId)
    // 同名步骤和新版本不能掩盖登记缺失或重复，按实际来源核对本次覆盖选项。
    if (row.length!==1||row[0].engine!==step.engine) throw Error('分工与排队引擎不符')
    const paths=JSON.parse(row[0].paths)
    if (paths.length!==step.resources.length||step.resources.some(id=>!paths.includes(folders.get(id)))||
      step.independent&&paths.length) throw Error('步骤的目录范围不符')
    return !row[0].active?'已归档':row[0].state==='paused'?'已暂停':'等待中'
  }

  /** 仅读确认时的白名单字段。步骤按原方案顺序编号，依赖同样换为序号，避免泄露任务、任职和工作标识。 */
  function steps(db,plan,folders) {
    const rows=db.prepare(`SELECT json_extract(s.value,'$.key') AS logical,json_extract(s.value,'$.postId') AS postId,
        json_extract(s.value,'$.override') AS override,json_extract(s.value,'$.independent') AS independent,
        json_extract(s.value,'$.dependsOn') AS parents,json_extract(s.value,'$.resourceIds') AS resources,
        json_extract(p.value,'$.engine') AS engine
      FROM plan_versions v,json_each(v.review,'$.snapshot.form.steps') s,json_each(v.review,'$.snapshot.posts') p
      WHERE v.rowid=? AND json_extract(p.value,'$.id')=json_extract(s.value,'$.postId') ORDER BY s.key`).all(plan.rowid)
    const ids=new Map(JSON.parse(plan.mapping))
    if (!rows.length||ids.size!==rows.length) throw Error('确认分工与已登记步骤不一致')
    return rows.map((row,index)=>{
      const engine=row.override||row.engine
      const parents=JSON.parse(row.parents).map(key=>rows.findIndex(item=>item.logical===key)+1)
      if (!['Codex','Antigravity'].includes(engine)||parents.includes(0)) throw Error('步骤引擎或依赖不明')
      // 输出原方案中的独立复核标记，不把登记成功推断成已完成复核。
      const step={...row,id:ids.get(row.logical),engine,resources:JSON.parse(row.resources)}
      return {序号:index+1,引擎:engine,本次覆盖:!!row.override,独立复核:!!row.independent,依赖:parents,
        目录数:step.resources.length,状态:workState(db,plan,step,folders)}
    })
  }

  /** 每个确认版本一行，任务在各自项目内按首次确认编号。补充按原版本统计，草稿和原文都不进入返回值。 */
  function projects(db) {
    const labels=new Map([['A 商城','A'],['B 订单','B'],['导出服务','C']])
    const scopes=db.prepare("SELECT id,name FROM org_scopes WHERE kind='project'").all()
    const result=[]
    for (const {id:scope,name} of scopes) {
      const label=labels.get(name)
      if (!label) throw Error('存在预期外项目')
      labels.delete(name)
      const folders=resources(db,scope,label),tasks=new Map()
      // 只把明确的接收事件作为接收回执，记录后暂停的等待项仍是纯本地状态。
      const plans=db.prepare(`SELECT v.rowid,v.scope,v.taskId,v.version,v.workGroup,v.mapping,
        count(e.kind) FILTER (WHERE e.kind='recorded') AS recorded,
        count(e.kind) FILTER (WHERE e.kind='received') AS received
        FROM plan_versions v LEFT JOIN plan_events e
        ON e.scope=v.scope AND e.taskId=v.taskId AND e.version=v.version
        WHERE v.scope=? GROUP BY v.rowid ORDER BY v.rowid`).all(scope)
      for (const plan of plans) {
        if (!tasks.has(plan.taskId)) tasks.set(plan.taskId,tasks.size+1)
        result.push({范围:label,任务:tasks.get(plan.taskId),分工版:plan.version,绑定目录数:folders.size,
          步骤:steps(db,plan,folders),本地追加:plan.recorded,客户端接收:plan.received})
      }
    }
    return result.sort((a,b)=>a.范围.localeCompare(b.范围)||a.任务-b.任务||a.分工版-b.分工版)
  }

  // 在加载 SQLite 前先核对应用、用户目录与库文件，不允许观察动作创建同名空库。
  for (const path of [root,profile,folder]) check(path)
  check(database,true)
  const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
  const {DatabaseSync}=load('node:sqlite')
  const db=new DatabaseSync(database,{readOnly:true})
  try {
    db.exec('BEGIN')
    if (db.prepare('PRAGMA application_id').get().application_id!==0x42445032||
      db.prepare('PRAGMA user_version').get().user_version!==5) throw Error('需要本轮独立组织测试库')
    // 原件只按预制内容核实；本机无登记不能证明客户端实际消耗或费用为零。
    const 审计=execution(db),项目=projects(db),原件=originals()
    const 本地排队=db.prepare('SELECT count(*) AS n FROM queue_items').get().n
    db.exec('COMMIT')
    return {项目,审计,本地排队,原件,客户端用量:'未知',费用:'未知'}
  } finally {db.close()}
}
