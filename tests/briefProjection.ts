import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {projectBrief} from '../desktop/briefProjection'
import {recordMark,recordWait} from '../desktop/briefRecords'
import {combine} from '../desktop/inboxList'
import {projectSources} from '../desktop/inboxProjects'
import {registerLeadTask} from '../desktop/leadTasks'
import {appoint,initializeOrg,scopeOf,updatePost} from '../desktop/orgRecords'
import {registerWork} from '../desktop/orgWork'
import {atomic} from '../desktop/queueRecords'
import type {BriefField,BriefLevel} from '../shared/brief'

const at='2025-02-03T12:00:00+08:00',tomorrow='2025-02-04T12:00:00+08:00',week='2025-02-10T12:00:00+08:00'
const early='2025-02-03T04:00:00+08:00',late='2025-02-03T11:00:00+08:00',hour=3600000
const marker='虚构原件不应出现在窗口'
type Project=ReturnType<typeof project>
type Work={kind:'accept'|'approval'|'external'|'running',restricted?:boolean,since?:string}
type Task={steps:Work[],impact?:BriefLevel,due?:string}

/** 每例只创建独立内存项目。执行者有虚构目录权限，项目负责人初始无权，不接入目录原件或执行器。 */
function project(t:TestContext) {
  const db=new DatabaseSync(':memory:'),scopeId=randomUUID(),resource=randomUUID()
  t.after(()=>db.close())
  db.exec('CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER)')
  return atomic(db,()=>{
    initializeOrg(db,randomUUID())
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(scopeId,marker)
    const scope=scopeOf(db,scopeId)
    // 两个任职相互独立，审批和执行者的资料许可不能被负责人自动继承。
    const lead=appoint(db,scope,{botName:'项目联系人',skills:['项目跟进'],engine:'Codex'},true)
    const member=appoint(db,scope,{botName:'申请人',skills:['项目跟进'],engine:'Codex'})
    db.prepare('INSERT INTO org_resources(id,scope,alias,catalog) VALUES(?,?,?,?)')
      .run(resource,scopeId,marker,JSON.stringify({version:'合成目录版本'}))
    db.prepare('INSERT INTO org_grants(scope,postId,resource) VALUES(?,?,?)').run(scopeId,member,resource)
    return {db,scopeId,resource,lead,member,viewId:randomUUID()}
  })
}

/** 在同一事务中按原工作、确认版、等待段、任务字段依次登记。返回原任务键与步骤号供断言来源。 */
function task({db,scopeId,member,resource}:Project,input:Task) {
  const key={scopeId,taskId:randomUUID(),version:1},planId=randomUUID()
  const steps=input.steps.map(()=>randomUUID())
  return atomic(db,()=>{
    input.steps.forEach(({kind,restricted},i)=>registerWork(db,scopeId,{id:steps[i],planId,title:marker,
      postId:member,state:kind==='running'?'running':'waiting',resourceIds:restricted?[resource]:[],
      approvalId:kind==='approval'?randomUUID():undefined}))
    // 单纯执行中的工作没有独立决定，不得为参与期限比较而编造审批或交接记录。
    registerLeadTask(db,scopeId,{...key,planId,title:marker,deliveryId:member,proposerId:null})
    input.steps.forEach(({kind,since},i)=>{
      if (kind!=='running') recordWait(db,{...key,stepId:steps[i],kind,since:since??early})
    })
    // 影响与期限各自绑定原任务，不按标题或步骤号彼此填充。
    if (input.due) recordMark(db,key,{field:'due',source:'user',value:input.due})
    if (input.impact) recordMark(db,key,{field:'impact',source:'user',value:input.impact})
    return {key,steps}
  })
}

/** 使用固定统计时刻和同一查看编号，在一份只读快照里完成期限枚举与代表选择，避免时钟扰动比较。 */
function read({db,scopeId,viewId}:Project,fields:BriefField[]=['todo','risk','wait','duration','due','impact']) {
  db.exec('BEGIN')
  try {return projectBrief(db,{scopeId,viewId,fields,at})}
  finally {db.exec('ROLLBACK')}
}

/** 按原总览的工作号独立定位。同名任务的代表字段即使全部相同，引用也只能指向对应的原步骤。 */
function original({db,scopeId}:Project,stepId:string) {
  const entry=combine(projectSources(db,scopeId)).find(({item})=>item.anchor?.kind==='work'&&item.anchor.id===stepId)
  assert.ok(entry)
  return {key:entry.item.key,stamp:entry.item.stamp}
}

/** 仅在本例连接内用临时视图记录实际读取的字段。透传原值，防止仅检查回执漏掉已读取又丢弃的元数据。 */
function observe(db:DatabaseSync) {
  const fields:string[]=[]
  db.function('observe_mark',(field,value)=>{
    fields.push(String(field))
    return value
  })
  // 临时视图遮盖同名表，投影仍走真实查询和原权限检查。内存连接关闭后样本与读数一同失效。
  db.exec(`CREATE TEMP VIEW task_marks AS SELECT scope,taskId,version,field,revision,source,
    observe_mark(field,value) AS value,at FROM main.task_marks`)
  return fields
}

test('明日普通与下周阻塞分别保留原依据，无独立决定的在办任务只更新项目最近期限',t=>{
  const p=project(t)
  const blocked=task(p,{steps:[{kind:'accept',since:late}],impact:'blocker',due:week})
  const normal=task(p,{steps:[{kind:'approval',since:early}],impact:'normal',due:tomorrow})
  const first=read(p)
  assert.deepEqual(first.key,blocked.key)
  // 代表取较短等待的阻塞任务，不能拼接另一任务的迫近期限、长等待或审批类别。
  assert.deepEqual(first.card.item,{ref:original(p,blocked.steps[0]),task:{number:1,version:1},
    impact:{source:'user',level:'blocker'},due:{state:'known',at:week},duration:{state:'waiting',ms:hour},
    wait:'user',risk:'accept'})
  assert.deepEqual(first.card.nearest,{state:'known',at:tomorrow})
  assert.deepEqual(first.card.counts,{approval:1,accept:1})
  // 取消影响后，代表按期限比较；本次未选择影响，所以没有任务调整编号。
  const earlier=read(p,['due','duration','risk'])
  assert.deepEqual(earlier.card.item?.ref,original(p,normal.steps[0]))
  assert.equal(earlier.card.item?.task,undefined)
  assert.deepEqual(earlier.card.item?.duration,{state:'waiting',ms:8*hour})
  assert.equal(earlier.card.item?.risk,'approval')
  // 新任务没有可定位决定，只能影响项目最近期限，不能覆盖代表字段或增加待决定数。
  const tonight='2025-02-03T17:00:00+08:00'
  task(p,{steps:[{kind:'running'}],due:tonight})
  const current=read(p)
  assert.deepEqual(current.card.nearest,{state:'known',at:tonight})
  assert.deepEqual(current.card.item,first.card.item)
  assert.equal(current.card.todo,2)
  assert.notEqual(current.card.stamp,first.card.stamp)
  assert.doesNotMatch(JSON.stringify(current.card),/虚构原件|合成目录|申请人|项目联系人/)
})

test('仅一项申请获准时不取全任务元数据；补足授权后按两个独立决定计数，整项字段共用一次',t=>{
  const p=project(t),{db,scopeId,resource,lead}=p
  const pair=task(p,{steps:[{kind:'approval'},{kind:'approval',restricted:true}],impact:'important',due:week})
  const reads=observe(db)
  const hidden=read(p)
  assert.deepEqual([hidden.card.state,hidden.card.todo,hidden.card.counts],['partial',1,{approval:1}])
  assert.equal(hidden.card.item?.risk,'approval')
  // 缺少其余步骤授权时禁止读取原任务的影响、期限或确认入口。
  assert.equal(hidden.key,undefined)
  assert.equal(hidden.card.item?.task,undefined)
  assert.deepEqual(hidden.card.item?.impact,{source:'unknown'})
  assert.deepEqual(hidden.card.item?.due,{state:'unknown'})
  assert.deepEqual(hidden.card.nearest,{state:'unknown'})
  assert.deepEqual(reads,[])
  // 仅为当前联系人授予该目录权限，原申请仍来自同一执行者。
  atomic(db,()=>updatePost(db,{op:'configure',scopeId,postId:lead,revision:scopeOf(db,scopeId).revision,
    requestId:randomUUID(),skills:['项目跟进'],engine:'Codex',resources:[resource]}))
  const complete=read(p)
  assert.deepEqual([complete.card.state,complete.card.todo,complete.card.counts],['full',2,{approval:2}])
  assert.deepEqual(complete.key,pair.key)
  assert.deepEqual(complete.card.item?.impact,{source:'user',level:'important'})
  assert.deepEqual(complete.card.nearest,{state:'known',at:week})
  assert.deepEqual(reads.sort(),['due','impact'])
})

test('无独立决定的受限在办任务不能压过获准期限，也不能隐式计作已知零项',t=>{
  const p=project(t)
  task(p,{steps:[{kind:'running',restricted:true}],due:tomorrow})
  const first=read(p).card
  assert.equal(first.state,'partial')
  assert.deepEqual(first.nearest,{state:'unknown'})
  assert.equal(first.todo,undefined)
  assert.equal(first.item,undefined)
  // 两项均在办，唯一可公开的截止时间更晚。不得把早期受限期限用于定位或比较。
  task(p,{steps:[{kind:'running'}],due:week})
  const second=read(p).card
  assert.equal(second.state,'partial')
  assert.deepEqual(second.nearest,{state:'known',at:week})
  assert.equal(second.item,undefined)
  assert.doesNotMatch(JSON.stringify(second),/2025-02-04/)
})

test('审批离开等待再进入时旧时长失效，未登记新起点只报未知',t=>{
  const p=project(t),{db,scopeId}=p
  const {key,steps:[stepId]}=task(p,{steps:[{kind:'approval'}]})
  const first=read(p).card
  assert.deepEqual(first.item?.duration,{state:'waiting',ms:8*hour})
  const change=db.prepare('UPDATE org_work SET state=? WHERE scope=? AND id=?')
  // 仅改变内存工作状态，真实触发器负责关停旧等待段。相同申请编号不能代表等待时间连续。
  change.run('paused',scopeId,stepId)
  assert.equal(read(p).card.item,undefined)
  change.run('waiting',scopeId,stepId)
  const resumed=read(p).card
  assert.deepEqual(resumed.item?.duration,{state:'unknown'})
  assert.notEqual(resumed.stamp,first.stamp)
  // 新起点晚于旧记录，当前统计只计最后一小时。旧卡片不得继续通过原核验。
  atomic(db,()=>recordWait(db,{...key,kind:'approval',stepId,since:late}))
  const current=read(p).card
  assert.deepEqual(current.item?.duration,{state:'waiting',ms:hour})
  assert.notEqual(current.stamp,first.stamp)
  assert.notEqual(current.stamp,resumed.stamp)
})

test('同一步骤沿用到新版时旧交接关闭，新版可以登记自己的等待起点和来源',t=>{
  const p=project(t),{db,scopeId,member}=p
  const {key,steps:[stepId]}=task(p,{steps:[{kind:'external'}],impact:'important',due:week})
  const workGroup=String(db.prepare('SELECT plan FROM org_work WHERE scope=? AND id=?').get(scopeId,stepId)?.plan)
  const next={...key,version:2}
  // 换版未发生新的交接。不能继续显示等外部，也不能让旧版起点占住当前步骤的有效记录。
  atomic(db,()=>registerLeadTask(db,scopeId,{...next,workGroup,planId:randomUUID(),
    title:marker,deliveryId:member,proposerId:null}))
  assert.equal(read(p).card.item,undefined)
  atomic(db,()=>recordWait(db,{...next,stepId,kind:'accept',since:late}))
  const current=read(p).card.item!
  assert.equal(current.wait,'user')
  assert.equal(current.risk,'accept')
  assert.equal(current.task?.version,2)
  // 原字段仍可在原版回查，但不自动覆盖新版本。
  assert.deepEqual(current.impact,{source:'unset'})
  assert.deepEqual(current.due,{state:'unset'})
  assert.deepEqual(current.duration,{state:'waiting',ms:Date.parse(at)-Date.parse(late)})
})

test('只比较用户选中的维度，省略期限或影响时连字段原值也不读取',t=>{
  const p=project(t)
  task(p,{steps:[{kind:'accept'}],impact:'blocker',due:week})
  const reads=observe(p.db)
  const base=read(p,['todo','wait']).card
  assert.deepEqual(reads,[])
  assert.deepEqual(Object.keys(base.item!).sort(),['ref','wait'])
  assert.equal(base.nearest,undefined)
  // 单字段各读一次，正向对照也证明观察器确实生效。
  const impact=read(p,['impact']).card
  assert.deepEqual(reads.splice(0),['impact'])
  assert.equal(impact.nearest,undefined)
  const due=read(p,['due']).card
  assert.deepEqual(reads,['due'])
  assert.equal(due.item?.impact,undefined)
  assert.equal(due.item?.task,undefined)
})

test('损坏的已选原字段单独降级为未知，保留有效申请且不回传损坏正文',t=>{
  const p=project(t),{db}=p
  task(p,{steps:[{kind:'approval'}],impact:'normal',due:tomorrow})
  const first=read(p).card
  // 在独立内存库中模拟原记录损坏。不能把非法日期顺延、把异常等级改成普通或把模糊起点折为零。
  db.prepare("UPDATE task_marks SET value=CASE field WHEN 'due' THEN '2025-02-30T12:00:00Z' ELSE ? END").run(marker)
  db.prepare("UPDATE task_waits SET since='2025-02-03T11:00:00'").run()
  const current=read(p).card
  assert.deepEqual(current.item?.impact,{source:'unknown'})
  assert.deepEqual(current.item?.due,{state:'unknown'})
  assert.deepEqual(current.nearest,{state:'unknown'})
  assert.deepEqual(current.item?.duration,{state:'unknown'})
  assert.equal(current.todo,1)
  assert.equal(current.item?.risk,'approval')
  assert.notEqual(current.stamp,first.stamp)
  assert.doesNotMatch(JSON.stringify(current),/虚构原件|2025-02-30|T11:00:00/)
})
