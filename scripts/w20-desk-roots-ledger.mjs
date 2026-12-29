import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {identity} from './w20-project-originals.mjs'

export const selected=Object.freeze(['前端','服务'])
export const unselected=Object.freeze(['复核','小程序'])

/** 对齐产品 projectIndex.directory 的物理目录摘要。只核对用户实际所选两项，未选和越界目录不得成为查询对象。 */
export function selectedRoots(sample){
  return selected.map(name=>{
    const path=join(sample,name)
    const stamp=createHash('sha256').update(JSON.stringify([path,...identity(path).map(String)])).digest('hex')
    return {name,stamp}
  })
}

/** 在已核准的本轮普通工作区进程中只读有限的目录和计数。只接收原库位置，不接收 SQL、任务内容或终端正文。 */
export function rootsLedger({app},{profile,database}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    database!==join(profile,'bandi-p3-review.sqlite'))throw Error('DESK_ROOTS_SCOPE')
  // 原件和新建标记由调用方在进入前与返回后重验。库的应用头和模式也要吻合，不能借用其他实装库。
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
  const db=new DatabaseSync(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||db.prepare('PRAGMA user_version').get().user_version!==1)
      throw Error('DESK_ROOTS_STORE')
    // 项目关联不表示成员有资料权限，也不应分配预算、打开授权、准备真实问答或生成分工。
    const tables=['auth_actions','review_tasks','queue_items','queue_events','queue_attempts','queue_calls',
      'queue_read_answers','queue_receipts','queue_budgets','plan_sample_attempts','attempts','task_runs','organization_answers',
      'plan_drafts','plan_versions','lead_tasks','plan_events','org_work','org_rules','org_grants']
    if(tables.some(table=>db.prepare('SELECT 1 FROM '+table+' LIMIT 1').get()))throw Error('DESK_ROOTS_ACTIVITY')
    if(db.prepare('SELECT capacity FROM queue_capacity WHERE singleton=1').get()?.capacity!==0)
      throw Error('DESK_ROOTS_CAPACITY')
    // 比对项目原号与目录原号、原位置摘要和模块版本。只返回内存比对必要字段，不能带出路径或索引正文。
    const projects=db.prepare("SELECT id,name FROM org_scopes WHERE kind='project' ORDER BY rowid").all()
    const roots=db.prepare("SELECT id,scope,alias,active,json_extract(catalog,'$.candidate.identity') AS stamp,"+
      "json_extract(catalog,'$.version') AS version FROM org_resources ORDER BY alias").all()
    return {projects,roots}
  }finally{db.close()}
}

/** 按当批首次确认后的快照核对每次回查。项目名相同仍不能认可换件、换号、失效、增补授权或关联到空项目。 */
export function checkBindings(view,expected,original){
  const {projects,roots}=view
  assert.ok(projects.length===2&&projects[0].name==='零目录乙'&&projects[1].name==='导出服务甲')
  assert.ok(projects.every(row=>row.id)&&projects[0].id!==projects[1].id)
  assert.ok(roots.length===2&&new Set(roots.map(row=>row.id)).size===2&&expected.length===2)
  // SQL 按别名而非点击顺序返回。两个版本均须完整，确认后不能用同名目录重算一份替代原目录。
  for(const name of selected){
    const row=roots.find(item=>item.alias===name),source=expected.find(item=>item.name===name)
    assert.ok(row?.id&&row.active===1&&row.scope===projects[1].id&&source?.stamp===row.stamp)
    assert.ok(/^[a-f0-9]{64}$/.test(row.stamp)&&/^[a-f0-9]{64}$/.test(row.version))
  }
  assert.ok(roots[0].stamp!==roots[1].stamp&&roots[0].version!==roots[1].version)
  if(original)assert.ok(same(view,original))
  return view
}
