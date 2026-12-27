import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {impactWork,listWork,orgWorkSchema,registerWork,withdrawWork} from '../desktop/orgWork'

/** 每例独占临时内存库，沿用服务的外层事务，避免测试改变已有工作或启动执行器。 */
function setup(t:TestContext) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(orgWorkSchema)
  db.exec('BEGIN')
  return db
}

/** 甲乙故意复用各项编号，覆盖共用 Bot、并行分支、汇合点以及不同任务的同名工作。 */
function registerPlan(db:DatabaseSync,scopeId:string) {
  // 固定同一数据库和范围，确保样本中的同名标识只在指定项目内形成依赖。
  const add=(input:Parameters<typeof registerWork>[2])=>registerWork(db,scopeId,input)
  add({id:'前端',title:'整理清单',postId:'公共',resourceIds:['前端','临时'],approvalId:'原待批'})
  add({id:'服务',title:'整理清单',postId:'专属',resourceIds:['服务'],approvalId:'独立待批'})
  // 一条分支需要交付人参与，另一条分支仅依赖前序结果，两者分别触发暂停。
  add({id:'核对',title:'核对范围',postId:'专属',requiresDeliveryPostId:'公共',dependsOn:['前端']})
  add({id:'引用',title:'核对引用',postId:'专属',dependsOn:['前端'],approvalId:'后续待批'})
  add({id:'交付',title:'汇总',postId:'专属',dependsOn:['核对','引用','服务']})
  // 已执行项不按等待处理，也不能根据旧任职重写历史结果。
  add({id:'进行',title:'独立准备',postId:'公共',state:'running',approvalId:'进行中待批'})
  add({id:'存档',title:'保留署名',postId:'公共',state:'done'})
  add({id:'另项',title:'整理清单',postId:'专属',planId:'另项',dependsOn:[]})
}

// 对照真实登记、预览与提交，避免确认前已经暂停，或用公共身份跨范围误停。
test('撤任只暂停直接和间接依赖，已启动待核实，独立工作、署名和乙项目不变',t=>{
  const db=setup(t)
  registerPlan(db,'甲')
  registerPlan(db,'乙')
  const original=listWork(db,'甲'),loss={postId:'公共'}
  // 先验受影响项和操作入口，再确认预览没有写库。
  const preview=impactWork(db,'甲',loss,false)
  assert.deepEqual(preview.map(row=>row.id),['前端','核对','引用','交付','进行'])
  assert.deepEqual(preview.map(row=>row.status),['已暂停','已暂停','已暂停','已暂停','待核实'])
  assert.deepEqual(preview.map(row=>row.approvalExpired),[true,false,true,false,true])
  // 交付人权限为明确依赖，其他 Bot 不受该任职全局约束。
  assert.match(preview[1].reason,/任职/)
  assert.match(preview[3].reason,/前序/)
  assert.equal(preview[4].canWithdraw,false)
  assert.deepEqual(listWork(db,'甲'),original)
  // 持久化后同一失权事件不再重复作用，也不释放待核实步骤。
  assert.deepEqual(impactWork(db,'甲',loss,true),preview)
  db.exec('COMMIT')
  assert.deepEqual(listWork(db,'甲'),original.map(item=>preview.find(next=>next.id===item.id)??item))
  assert.deepEqual(listWork(db,'乙'),original)
  assert.deepEqual(impactWork(db,'甲',loss,false),[])
})

// 模拟目录授权在确认前发生变化，强制使用最新依赖并检查外层事务回滚。
test('解绑按资源编号重算影响，支持提交失败整体回滚，旧许可不随重新绑定复活',t=>{
  const db=setup(t)
  registerPlan(db,'甲')
  const original=listWork(db,'甲'),loss={resourceId:'临时'}
  assert.equal(impactWork(db,'甲',loss,false).length,4)
  // 上一次预览后新增的授权依赖同样需要失效，合流点只出现一次。
  db.exec('SAVEPOINT bind')
  registerWork(db,'甲',{id:'新增',title:'补充核对',postId:'专属',resourceIds:['临时']})
  const changed=impactWork(db,'甲',loss,true)
  assert.deepEqual(changed.map(row=>row.id),['前端','核对','引用','交付','新增'])
  // 模拟同事务中其他写入失败。无半截权限变更，之后再单独提交。
  db.exec('ROLLBACK TO bind')
  assert.deepEqual(listWork(db,'甲'),original)
  impactWork(db,'甲',loss,true)
  registerWork(db,'甲',{id:'重建',title:'整理清单',postId:'公共',resourceIds:['重选']})
  // 以相同署名新建工作，不得唤醒旧步骤。
  const current=listWork(db,'甲')
  assert.equal(current[0].approvalExpired,true)
  assert.equal(current[0].status,'已暂停')
  assert.equal(current.at(-1)?.status,'等待中')
})

// 目录对同范围其他任职仍有效，直接影响只按执行者与资源的交集计算。
test('缩减公共 Bot 的目录权限只影响其使用该目录的步骤和下游',t=>{
  const db=setup(t)
  registerPlan(db,'甲')
  registerWork(db,'甲',{id:'旁支',title:'旁支检查',postId:'专属',resourceIds:['前端'],
    requiresDeliveryPostId:'公共',approvalId:'有效待批'})
  // 同一执行者仍可执行不依赖该目录的任务。仅涉及交付职责也不等于直接访问该目录。
  const loss={postId:'公共',resourceId:'前端'}
  const preview=impactWork(db,'甲',loss,false)
  assert.deepEqual(preview.map(row=>row.id),['前端','核对','引用','交付'])
  assert.match(preview[0].reason,/目录/)
  // 下游按前序受阻，不能误报公共 Bot 已离任。
  assert.match(preview[1].reason,/前序/)
  assert.deepEqual(impactWork(db,'甲',loss,true),preview)
  const rows=listWork(db,'甲')
  assert.equal(rows[5].status,'执行中')
  assert.equal(rows.at(-1)?.approvalExpired,false)
  // 整个项目解绑该目录时，剩余执行者才受影响。
  assert.deepEqual(impactWork(db,'甲',{resourceId:'前端'},true).map(item=>item.id),['旁支'])
})

// 用户撤回只能作用于指定未开始项，暂停后仍可单独终止后续工作。
test('撤回阻断下游，重复或越界操作不得改写执行中、待核实和完成记录',t=>{
  const db=setup(t)
  registerPlan(db,'甲')
  withdrawWork(db,'甲','服务')
  const rows=listWork(db,'甲')
  assert.equal(rows[1].status,'已撤回')
  // 撤回使待批失效，汇合点停止，不影响前端分支。
  assert.equal(rows[1].approvalExpired,true)
  assert.equal(rows[4].status,'已暂停')
  assert.equal(rows[0].status,'等待中')
  withdrawWork(db,'甲','交付')
  // 新请求不能再次撤回，已开始项须核实结果。
  assert.equal(listWork(db,'甲')[4].status,'已撤回')
  for (const id of ['进行','服务','交付','存档'])
    assert.throws(()=>withdrawWork(db,'甲',id),/REVISION_CONFLICT/)
  impactWork(db,'甲',{postId:'公共'},true)
  // 待核实状态不能当作普通排队，猜中编号也不能访问另一范围。
  assert.throws(()=>withdrawWork(db,'甲','进行'),/REVISION_CONFLICT/)
  assert.throws(()=>withdrawWork(db,'乙','前端'),/SCOPE_DENIED/)
  assert.throws(()=>listWork(db,''),/SCOPE_DENIED/)
})

// 组织模块不能从跨方案步骤、失效前序或无范围的工作重建权限。
test('无权、失效和跨方案前序均拒绝，事务外不能局部停工',t=>{
  const db=setup(t)
  registerPlan(db,'甲')
  const step={id:'追加',title:'复核',postId:'专属',dependsOn:['前端']}
  assert.throws(()=>registerWork(db,'乙',step),/SCOPE_DENIED/)
  // 只允许依赖已登记的同方案前序，自己也不能作为前序。
  assert.throws(()=>registerWork(db,'甲',{...step,planId:'另项'}),/SCOPE_DENIED/)
  assert.throws(()=>registerWork(db,'甲',{...step,dependsOn:['追加']}),/SCOPE_DENIED/)
  assert.throws(()=>registerWork(db,'甲',{...step,state:'running'}),/REVISION_CONFLICT/)
  impactWork(db,'甲',{resourceId:'前端'},true)
  // 失效后不能继续追加。要求在业务事务中更新所有受影响的步骤。
  assert.throws(()=>registerWork(db,'甲',step),/REVISION_CONFLICT/)
  db.exec('COMMIT')
  assert.throws(()=>impactWork(db,'甲',{postId:'专属'},true),/INVALID_REQUEST/)
  assert.throws(()=>withdrawWork(db,'甲','服务'),/INVALID_REQUEST/)
})
