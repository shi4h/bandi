import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import type {PlanForm,PlanStep} from '../shared/planRules'
import {appoint,initializeOrg,revokePost,scopeOf} from '../desktop/orgRecords'
import {listCandidates,scanDirectory} from '../desktop/projectIndex'
import {saveBindings} from '../desktop/orgFolders'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan} from '../desktop/planWork'
import {checkSource,questionSource,stepSources} from '../desktop/queueSource'

/** 每例只建独立内存库，个人总管和项目成员分别任职，不初始化普通应用数据。 */
function setup(t:TestContext){
  const db=new DatabaseSync(':memory:'),personal=randomUUID(),scope=randomUUID()
  t.after(()=>db.close())
  db.exec("BEGIN;CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER);INSERT INTO bots VALUES('research','资料 Bot',1)")
  initializeOrg(db,personal)
  // 项目负责人只管交付，执行者另行指定。独立旁支不依赖交付权限。
  db.prepare("INSERT INTO org_scopes(id,kind,name) VALUES(?,'project','虚构排班')").run(scope)
  const project=scopeOf(db,scope)
  const owner=appoint(db,project,{botName:'交付',engine:'Codex',skills:['项目跟进']},true)
  const actor=appoint(db,project,{botId:'research',engine:'Codex',skills:['资料整理']})
  const other=appoint(db,project,{botName:'旁支',engine:'Antigravity',skills:['资料整理']})
  return {db,scope,personal,owner,actor,other}
}

/** 故意将下游列在上游之前。独立旁支能否继续，取决于自己的任职和资料，不能借用上游的引擎覆盖。 */
function assignment(data:ReturnType<typeof setup>,resources:string[]=[]){
  const {db,scope,owner,actor,other}=data
  const first:PlanStep={key:'A',title:'整理虚构清单',input:'仅核对表头',postId:actor,skill:'资料整理',
    override:'Antigravity',resourceIds:resources,dependsOn:[],requiresDelivery:true,independent:false}
  const next:PlanStep={...first,key:'B',title:'核对整理结果',input:'核对日期',override:'',dependsOn:['A'],
    resourceIds:[],requiresDelivery:false}
  const separate:PlanStep={...next,key:'C',title:'独立整理',postId:other,input:'独立内容',dependsOn:[]}
  // 不在写事务中接触目录，使用独立虚构资料快照核对完毕后才模拟用户确认。
  db.exec('COMMIT')
  const context=planContext(db,scope)
  const form:PlanForm={goal:'整理排班',acceptance:'日期一致',deliveryId:owner,deliverySkill:'项目跟进',
    proposer:{role:'user',postId:'',leadRevision:0},feedback:'',basis:'',steps:[next,first,separate]}
  const review=reviewPlan(context,form)
  const taskId=randomUUID()
  // 在同一事务中模拟确认并登记队列，避免测试绕过工作编号与版本绑定。
  db.exec('BEGIN')
  publishPlan(db,scope,{taskId,draftId:randomUUID(),requestId:randomUUID(),baseVersion:0,review})
  // 发布后同一事务读取来源是队列正常登记路径。只查数据库，不触发执行或客户端调用。
  const sources=stepSources(db,scope,taskId)
  db.exec('COMMIT')
  return {sources,taskId,form,context,review}
}

/** 只在本轮新建的父目录内生成同别名的两个检出。授权两个，但方案仅选一个。 */
function directories({db,scope,actor}:ReturnType<typeof setup>){
  const parent=mkdtempSync(join(tmpdir(),'bandi-queue-'))
  for(const name of ['alpha','beta']){
    mkdirSync(join(parent,name))
    writeFileSync(join(parent,name,'index.ts'),'// 虚构目录')
  }
  // 刻意使用相同别名，验证后续只能用资源编号和版本区分两份授权。
  const rows=listCandidates(parent).map(candidate=>({id:randomUUID(),alias:'同名目录',index:scanDirectory(candidate)}))
  saveBindings(db,scope,rows)
  const grant=db.prepare('INSERT INTO org_grants VALUES(?,?,?)')
  for(const row of rows)grant.run(scope,actor,row.id)
  return rows
}

test('QUEUE-01 只取已确认拓扑、精确执行者和本次引擎，问答仅限个人默认总管',t=>{
  const data=setup(t)
  const {db,scope,personal,actor}=data
  assert.throws(()=>stepSources(db,scope,randomUUID()),/SCOPE_DENIED/)
  const {sources,taskId}=assignment(data)
  // 输入顺序刻意与依赖相反，来源应按实际执行顺序返回，覆盖引擎仅适用于第一步。
  assert.deepEqual(sources.map(s=>[s.title,s.executor,s.engine,s.input]),[
    ['整理虚构清单','资料 Bot','Antigravity','仅核对表头'],['核对整理结果','资料 Bot','Codex','核对日期'],
    ['独立整理','旁支','Antigravity','独立内容']])
  // 项目与个人的任务、步骤和权限不能混用，执行状态则由另一层单独决定。
  assert.throws(()=>stepSources(db,personal,taskId),/SCOPE_DENIED/)
  assert.equal(sources[0].postId,actor)
  db.prepare("UPDATE org_work SET state='running' WHERE id=?").run(sources[0].step)
  for(const source of sources)checkSource(db,source,true)
  // 普通问题只能使用个人任职，项目任务及其已选资料均不进入问题来源。
  assert.throws(()=>questionSource(db,scope,'个人问题'),/SCOPE_DENIED/)
  const question=questionSource(db,personal,'  个人问题  ')
  assert.equal(question.taskId,null)
  assert.equal(question.step,null)
  assert.equal(question.version,0)
  assert.deepEqual(question.paths,[])
  assert.equal(question.executor,'AI 总管')
  assert.equal(question.input,'个人问题')
  checkSource(db,question,false)
  // 普通问题不复用同一个人的项目权限，也不能被替换成任意任务步骤。
  assert.throws(()=>checkSource(db,{...question,step:sources[0].step},false),/REVISION_CONFLICT/)
  db.prepare('UPDATE org_posts SET permission=permission+1 WHERE scope=?').run(personal)
  assert.throws(()=>checkSource(db,question,true),/SCOPE_DENIED/)
})

test('QUEUE-01 新版只替换变化步骤和下游，保留旁支的旧版实际工作和来源',t=>{
  const data=setup(t)
  const {db,scope}=data
  const {sources,taskId,form,context,review}=assignment(data)
  const steps=form.steps.map(step=>step.key==='A'?{...step,input:'核对两项'}:step)
  const next=reviewPlan(context,{...form,steps},review.snapshot)
  // 新版本只修改一项输入，可检验重建的工作及未变化的旁支是否仍各自对应正确来源。
  db.exec('BEGIN')
  publishPlan(db,scope,{taskId,baseVersion:1,draftId:randomUUID(),requestId:randomUUID(),review:next})
  const latest=stepSources(db,scope,taskId)
  db.exec('COMMIT')
  // 无关改版不得迫使旁支重建，原编号属于其他版本或尚未确认的未来版本则须拒绝。
  assert.deepEqual(latest[2],{...sources[2],version:2})
  checkSource(db,sources[2],true)
  assert.throws(()=>checkSource(db,{...latest[2],version:3},false),/REVISION_CONFLICT/)
  assert.throws(()=>checkSource(db,{...latest[0],version:1},false),/REVISION_CONFLICT/)
  for(const old of sources.slice(0,2))assert.throws(()=>checkSource(db,old,false),/REVISION_CONFLICT/)
  // 使用当前工作号也不能把旧的核对凭证套用到被替换的正文或引擎。
  assert.throws(()=>checkSource(db,{...latest[0],input:'替换原输入'},false),/SOURCE_CHANGED/)
  assert.throws(()=>checkSource(db,{...latest[0],engine:'Codex'},false),/SOURCE_CHANGED/)
})

test('QUEUE-01 只核验本步明确选用的目录，写事务复核数据库，不用新档案替换旧确认',t=>{
  const data=setup(t)
  const {db,scope}=data
  const [selected,unused]=directories(data)
  const {sources:[first,next]}=assignment(data,[selected.id])
  const path=selected.index.candidate.path
  // 下游只依赖本步骤的结果，不能因此自动获得步骤选中的原件。
  assert.deepEqual(first.paths,[path])
  assert.deepEqual(next.paths,[])
  // 同名、已授权但未选用的来源变更不能阻断本步。篡改路径不得用于真实扫描。
  writeFileSync(join(unused.index.candidate.path,'new.ts'),'// 不属于这一步')
  checkSource(db,first,true)
  assert.throws(()=>checkSource(db,{...first,paths:[unused.index.candidate.path]},true),/SOURCE_CHANGED/)
  writeFileSync(join(path,'changed.ts'),'// 已选来源变化')
  assert.throws(()=>checkSource(db,first,true),/SOURCE_CHANGED/)
  checkSource(db,next,true)
  // 写锁内只比较持久化版本，不能在事务中重复访问磁盘。
  db.exec('BEGIN')
  checkSource(db,first,false)
  assert.throws(()=>checkSource(db,first,true),/REVISION_CONFLICT/)
  db.exec('COMMIT')
  // 刷新后原件可用，但旧确认仍引用旧版本，事务内也能发现差异。
  saveBindings(db,scope,[{...selected,index:scanDirectory(selected.index.candidate)}])
  db.exec('BEGIN')
  assert.throws(()=>checkSource(db,first,false),/SOURCE_CHANGED/)
})

test('QUEUE-01 先核执行和交付任职，失权后不返回路径，无关成员仍可用',t=>{
  const data=setup(t)
  const {db,scope,owner,actor}=data
  const [selected]=directories(data)
  const {sources:[first,second,branch],taskId}=assignment(data,[selected.id])
  db.exec('BEGIN')
  // 同一权限版本下也要复验资源关系，不能把旧授权或其他成员的目录当作当前可用。
  db.exec('SAVEPOINT grants')
  db.prepare('DELETE FROM org_grants WHERE scope=? AND postId=?').run(scope,actor)
  assert.throws(()=>checkSource(db,first,false),/SCOPE_DENIED/)
  assert.deepEqual(stepSources(db,scope,taskId)[0].paths,[])
  db.exec('ROLLBACK TO grants;RELEASE grants')
  // 恢复目录授权后再单独撤销交付任职，只有明确要求其参与的步骤受到影响。
  revokePost(db,scopeOf(db,scope),owner)
  assert.throws(()=>checkSource(db,first,false),/SCOPE_DENIED/)
  assert.deepEqual(stepSources(db,scope,taskId)[0].paths,[])
  checkSource(db,second,false)
  // 任职仍在，但执行配置与确认时不一致，旧来源不能直接改用新引擎。
  db.prepare("UPDATE org_posts SET engine='Antigravity' WHERE id=?").run(actor)
  assert.throws(()=>checkSource(db,second,false),/SCOPE_DENIED/)
  revokePost(db,scopeOf(db,scope),actor)
  assert.throws(()=>checkSource(db,second,false),/SCOPE_DENIED/)
  checkSource(db,branch,false)
})
