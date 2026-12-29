import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,realpathSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {readPlanHistory} from '../desktop/planWork'
import {peer,seed} from './w20BriefSeed'

type Mode='blank'|'seed'|'compete'|'vacant'|'replace'|'read'|'batch'
type Source={root:string,dbId:string[],mode:Mode,role:'brief'|'lead'|'plan'|'qsim'}

/** 用物理身份复核同一份临时库，沿途不认目录链接或多链接文件。只传给离线子进程核对，不进入归档。 */
export function identity(path:string,file=false){
  const data=lstatSync(path,{bigint:true})
  assert.ok(data.ino>0n&&(file?data.isFile()&&data.nlink===1n:data.isDirectory())&&realpathSync.native(path)===path)
  return [data.dev,data.ino,data.birthtimeNs].join('/')
}

/** 读本轮项目版本与当前映射，检查补充、暂停、改派和署名。禁止导出步骤内部标识、正文、原申请号与路径。 */
function plans(db:DatabaseSync){
  const tasks=db.prepare(`SELECT v.scope,v.taskId,s.name AS scopeName FROM plan_versions v JOIN org_scopes s ON s.id=v.scope
    WHERE v.version=1 ORDER BY v.rowid`).all()
  const result=[]
  for(const task of tasks){
    const {scope,taskId,scopeName}=task
    const {versions,events}=readPlanHistory(db,String(scope),String(taskId))
    // 当前步骤按分工顺序核对，避免改派时复用旧步骤造成行号错序。
    const mapping=db.prepare('SELECT mapping FROM plan_versions WHERE scope=? AND taskId=? ORDER BY version DESC LIMIT 1')
      .get(scope,taskId)!
    const active=new Map<string,string>(JSON.parse(String(mapping.mapping)))
    const work=db.prepare('SELECT state,expired,approvalId IS NOT NULL AS pending FROM org_work WHERE scope=? AND id=? AND active=1')
    // 只比较本次可读的署名与状态。业务历史保存在隔离库内，交接前后对照不能从卡面反推旧许可或记录。
    const steps=versions.at(-1)!.review.snapshot.form.steps.map(step=>work.get(scope,active.get(step.key)!)!)
    const history=versions.map(({review:{snapshot}})=>({提议:snapshot.proposer,交付:snapshot.delivery}))
    const executors=versions.map(({review:{snapshot}})=>snapshot.form.steps.map(step=>
      snapshot.posts.find(p=>p.id===step.postId)!.name))
    result.push({项目:scopeName,版本:history,步骤:steps,执行:executors,回执:events.map(event=>event.label)})
  }
  return result
}

/** 只读本次 UI 生成的三个虚构分句，验证子项输入只含各自目标。原请求只供本轮重送使用，不进入报告。 */
function batch(db:DatabaseSync){
  const fragments=['A 商城新增登录','B 订单修复翻页','C 报表分析慢查询']
  const batches=db.prepare('SELECT requestId,message FROM plan_batches').all()
  assert.equal(batches.length,1)
  const [{requestId,message}]=batches
  assert.equal(message,fragments.join('，'))
  const rows=db.prepare('SELECT draftId,part,scope,form FROM plan_drafts WHERE batch=? ORDER BY part').all(requestId)
  assert.equal(rows.length,3)
  const items=rows.map(({part,scope,form},index)=>{
    const current=JSON.parse(String(form))
    assert.ok(part===index&&current.goal===fragments[index]&&current.steps[0].input===fragments[index])
    assert.ok(fragments.every((text,i)=>i===index||!String(form).includes(text)))
    return {index,scopeId:scope}
  })
  return {request:{op:'plan',requestId,command:{kind:'batch',items,message}},ids:rows.map(row=>row.draftId)}
}

/** 只读一个一致快照。不可变部分仅返回摘要以便逐次比较，不让原始任务、记忆、凭据和位置越过本机边界。 */
function inspect(db:DatabaseSync){
  const names=['queue_items','queue_attempts','queue_calls','queue_events','lead_tasks','lead_task_steps','org_work',
    'org_work_edges','plan_versions','plan_events','org_rules','attempts','task_runs','auth_actions','personal_memory','chat_events']
  const digest=createHash('sha256')
  for(const table of names){
    const order=table==='chat_events'?'attemptId,seq':'rowid'
    digest.update(JSON.stringify(db.prepare('SELECT * FROM '+table+' ORDER BY '+order).all()))
  }
  const counts=db.prepare(`SELECT (SELECT count(*) FROM attempts) AS 个人回合,(SELECT count(*) FROM auth_actions) AS 操作,
    (SELECT count(*) FROM task_runs) AS 旧任务执行,(SELECT count(*) FROM plan_sample_attempts) AS 分工模拟,
    (SELECT count(*) FROM queue_attempts) AS 队列尝试,(SELECT count(*) FROM queue_calls) AS 调用,
    (SELECT count(*) FROM task_marks WHERE field='impact') AS 影响,(SELECT count(*) FROM task_marks WHERE field='due') AS 期限,
    (SELECT count(*) FROM org_resources) AS 目录,(SELECT count(*) FROM lead_tasks) AS 任务`).get()
  // 仅返回本轮虚构范围的首任与交付署名，独立草案与工作卡分别计数。
  const drafts=db.prepare(`SELECT s.name AS scope,d.status FROM plan_drafts d JOIN org_scopes s ON d.scope=s.id ORDER BY d.rowid`).all()
  const terms=db.prepare(`SELECT t.name FROM org_lead_terms t JOIN org_scopes s ON t.scope=s.id
    WHERE s.name='虚构商城' ORDER BY t.leadRevision`).all().map(row=>row.name)
  return {digest:digest.digest('hex'),counts,drafts,terms,plans:plans(db)}
}

/** 子进程只接受驱动刚验证的本轮物理路径和窄用途。先验应用号、版本和空库，只有专用简报种子及争用操作可写。 */
export function observe({root,dbId,mode,role}:Source){
  const profile=join(root,'profile'),file=join(profile,'bandi-p3-review.sqlite')
  assert.ok(/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&dirname(file)===profile)
  const check=()=>assert.deepEqual([identity(root),identity(profile),identity(file,true)],dbId)
  check()
  const writable=role==='brief'&&['seed','vacant','replace'].includes(mode)||role==='lead'&&mode==='compete'
  assert.ok(writable||mode==='blank'||mode==='read'||mode==='batch'&&role==='plan')
  const db=new DatabaseSync(file,{readOnly:!writable})
  try{
    assert.equal(db.prepare('PRAGMA application_id').get()?.application_id,0x42445233)
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version,1)
    check()
    if(mode==='seed')return seed(db)
    if(mode==='vacant'||mode==='replace'||mode==='compete')return peer(db,mode)
    // 只有第一次确认空库以后才会生成本轮夹具。不得把已有项目、聊天或任务清零来满足条件。
    db.exec('BEGIN')
    if(mode==='batch')return batch(db)
    if(mode==='blank'){
      for(const table of ['org_work','plan_drafts','queue_items','attempts','task_runs','org_rules','auth_actions','lead_tasks'])
        assert.equal(db.prepare('SELECT count(*) n FROM '+table).get()?.n,0)
      assert.equal(db.prepare("SELECT count(*) n FROM org_scopes WHERE kind<>'personal'").get()?.n,0)
      return true
    }
    return inspect(db)
  }finally{db.close();check()}
}
