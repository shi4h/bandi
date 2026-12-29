import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'

// 沿用组合二三条明确的项目要求。编号与任职须由新工作区实际签发，既不预置权限也不搬运演练库。
export const projects=[
  {scope:'A 商城',owner:'小林',text:'A 商城新增登录'},
  {scope:'B 订单',owner:'小谭',text:'B 订单修复翻页'},
  {scope:'C 报表',owner:'小禾',text:'C 报表分析慢查询'}
]
export const message=projects.map(row=>row.text).join('，')

/** 在已固定的新库上读取拆单快照。仅主进程调用，不接受查询文本、范围或筛选条件，原文和编号只留在内存。 */
export function splitLedger({app},{profile,database}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    database!==join(profile,'bandi-p3-review.sqlite'))throw Error('DESK_SPLIT_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true,allowExtension:false})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('DESK_SPLIT_STORE')
    // 拆单与草案取消都不会派发、用问答资格、创建文档或获得项目操作许可。检查所有相关台账，不能只看按钮。
    const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    if(['auth_actions','review_tasks','queue_items','queue_calls','queue_attempts','queue_receipts','queue_budgets',
      'queue_read_answers','plan_sample_attempts','attempts','task_runs','organization_answers','org_resources','org_grants',
      'plan_versions','lead_tasks','plan_events','org_work','local_tasks','task_drafts','chat_history','visible_history'].some(count))
      throw Error('DESK_SPLIT_ACTIVITY')
    // 只接受普通个人总管及三个专属首任。即使多出的项目没有草案也不应混入本次结果。
    const personal=db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").all()
    const posts=db.prepare("SELECT s.id,s.name,p.id post,b.name owner FROM org_scopes s JOIN org_posts p ON p.scope=s.id "+
      "JOIN org_bots b ON b.id=p.botId AND b.home=s.id WHERE s.kind='project' AND s.leadId=p.id AND p.active=1 "+
      "AND p.engine='Codex' AND s.leadRevision=1 ORDER BY s.rowid").all()
    if(personal.length!==1||count('org_scopes')!==posts.length+1||
      count('org_posts')!==posts.length+1)throw Error('DESK_SPLIT_PROJECTS')
    // 按本地位置核对草案、正文和决定。不得仅用最后一批或仍打开的草案遮掩已取消项被换号。
    const batches=db.prepare('SELECT requestId,personal,message FROM plan_batches ORDER BY rowid').all()
    const drafts=db.prepare('SELECT draftId,scope,taskId,baseVersion,revision,entry,body,form,recorded,status,batch,part '+
      'FROM plan_drafts ORDER BY rowid').all()
    const receipts=db.prepare('SELECT requestId,scope,digest,result FROM plan_receipts ORDER BY rowid').all()
    return {personal:personal[0].id,posts,batches,drafts,receipts}
  }finally{db.close()}
}

/** 预览前后对比原始空表，只有用户明确建立的三个无目录任职允许存在。返回原范围顺序供核对窗口选择。 */
export function emptyBatch(snapshot,prepared){
  const {posts,drafts,batches,receipts,personal}=snapshot
  assert.ok(personal&&posts.length===(prepared?3:0)&&!drafts.length&&!batches.length&&!receipts.length)
  assert.ok(new Set(posts.map(post=>post.id)).size===posts.length&&new Set(posts.map(post=>post.post)).size===posts.length)
  for(const [i,row] of posts.entries()){
    assert.ok(row.id&&row.id!==personal&&row.post&&row.name===projects[i].scope&&row.owner===projects[i].owner)
  }
  return posts.map(row=>row.id)
}

/** 对照本轮预览与实际草案。正文只可取当前一句，步骤、交付人和任职都须来自同一零目录项目。 */
function inspectDraft(row,post,index,requestId){
  assert.ok(row.draftId&&row.scope===post.id&&row.batch===requestId&&row.part===index&&row.taskId===''&&
    row.status==='open'&&row.revision===1&&row.entry==='hub'&&row.baseVersion===0&&row.body===''&&row.recorded===0)
  const form=JSON.parse(row.form),target=projects[index].text
  assert.ok(form.goal===target&&form.deliveryId===post.post&&form.steps.length===1)
  const [step]=form.steps
  // 除了可见输入，服务的隐藏依据、反馈等字段也不得夹带其他项目的要求。
  assert.ok(step.title===target&&step.input===target&&step.postId===post.post&&step.override===''&&
    same(step.resourceIds,[])&&same(step.dependsOn,[]))
  assert.ok(projects.every((item,i)=>i===index||!row.form.includes(item.text)))
}

/** 仅用窗口刚刚生成的唯一批次。原回执、传入选择和服务摘要三者一致才允许公开协议做一次同号回查。 */
export function originalBatch(before,after,selected){
  const ids=emptyBatch(before,true)
  const {posts,batches,drafts,receipts,personal}=after
  assert.ok(same(ids,selected)&&same(before.posts,posts)&&before.personal===personal)
  assert.ok(batches.length===1&&receipts.length===1&&drafts.length===3)
  const [{requestId}]=batches,[receipt]=receipts
  assert.ok(requestId&&batches[0].message===message&&batches[0].personal===personal&&
    receipt.requestId===requestId&&receipt.scope===personal)
  drafts.forEach((row,index)=>inspectDraft(row,posts[index],index,requestId))
  const draftIds=drafts.map(row=>row.draftId)
  assert.ok(new Set(draftIds).size===3)
  // 与 shared/plan.ts 的命令键序和 desktop/planService.ts 的原始摘要算法一致。没有原件即禁止构造新请求。
  const command={kind:'batch',message,items:ids.map((scopeId,index)=>({index,scopeId}))}
  assert.ok(createHash('sha256').update(JSON.stringify(command)).digest('hex')===receipt.digest)
  const reply=JSON.parse(receipt.result)
  assert.ok(same(reply,{draftIds,notice:'已生成 3 份独立草案，逐项核对后再确认。'}))
  return {request:{op:'plan',requestId,command},reply}
}

/** 核实只有中间那份进入取消状态，原有正文、任职、批次和另一对草案全部保持。取消只新增原项目的一笔本地回执。 */
export function cancelledBatch(before,after){
  assert.ok(before.drafts.length===3&&before.receipts.length===1&&after.receipts.length===2)
  const [first,cancel]=after.receipts
  assert.ok(cancel.requestId&&first.requestId!==cancel.requestId&&cancel.scope===before.posts[1].id)
  assert.ok(same(JSON.parse(cancel.result),{notice:'已取消草案，旧许可不会恢复。'}))
  // 只调整服务会实际修改的两列。比较其余全部字段，防止用同名重建、写回或恢复已取消目标冒充回查。
  const drafts=before.drafts.map((row,i)=>i===1?{...row,status:'cancelled',revision:2}:row)
  assert.ok(same(after,{...before,drafts,receipts:[...before.receipts,cancel]}))
  return drafts.filter(row=>row.status==='open').length
}

/** 原号重放通过当前窗口的真实本地组织桥。先收原三份，再仅改选择验证冲突，不传入新请求号，不允许重试。 */
export async function replaySplit({request,reply}){
  const repeated=await window.organization(request)
  if(repeated?.requestId!==request.requestId||repeated.error||!repeated.plan||
    repeated.plan.notice!==reply.notice||JSON.stringify(repeated.plan.draftIds)!==JSON.stringify(reply.draftIds)||
    Object.keys(repeated.plan).length!==2)throw Error('DESK_SPLIT_ORIGINAL')
  // 必须保持同一请求号。此处仅验证公开协议的拒绝，不能把它记作点击了“另建独立草案”。
  const changed={...request.command,items:request.command.items.slice(1)}
  const refused=await window.organization({...request,command:changed})
  if(refused?.requestId!==request.requestId||refused.error!=='REQUEST_CONFLICT'||refused.plan)
    throw Error('DESK_SPLIT_CONFLICT')
  return {同号协议重放:1,同号原三份:true,同号异意拒绝:refused.error}
}
