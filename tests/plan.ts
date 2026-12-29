import {test,type TestContext} from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {initializeOrg,appoint,scopeOf} from '../desktop/orgRecords'
import {OrganizationService} from '../desktop/organization'
import {Records} from '../desktop/records'
import type {PlanCommand,PlanEdit,PlanModel} from '../shared/plan'

/** 每个场景占用独立空库。只有重开测试用当次分配的临时路径，其他测试均不落盘。 */
function fixture(t:TestContext,folder?:string) {
  const db=folder?new Records(folder,{initialize:initializeOrg}).db:new DatabaseSync(':memory:')
  t.after(()=>{if (db.isOpen) db.close()})
  if (!folder) {
    db.exec("BEGIN;CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER);INSERT INTO bots VALUES('research','资料 Bot',1)")
    initializeOrg(db,randomUUID())
    db.exec('COMMIT')
  }
  const personal=String(db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()!.id)
  const chief=String(db.prepare('SELECT botId FROM org_posts WHERE scope=?').get(personal)!.botId)
  const projects=['A 商城','B 订单','C 报表'].map(name=>{
    const id=randomUUID()
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(id,name)
    // 总管仅在 A 任职。跨范围目标不能靠其个人身份取得任职、文字或目录。
    const config={skills:['项目跟进'] as ['项目跟进'],engine:'Codex' as const}
    const lead=appoint(db,scopeOf(db,id),{botName:name+'联系人',...config},true)
    const postId=name==='A 商城'?appoint(db,scopeOf(db,id),{botId:chief,...config}):''
    return {scopeId:id,lead,postId}
  })
  return {db,personal,projects,one:new OrganizationService(db),two:new OrganizationService(db)}
}

/** 模拟窗口隔离复制。回执缺失、草案失败和确认失败都不能被空对象吞掉。 */
function request(service:OrganizationService,command:PlanCommand,id:string=randomUUID()) {
  const response=service.handle({op:'plan',requestId:id,command})
  if (response.error) throw Error(response.error)
  if (!response.plan||response.plan.problem) throw Error(response.plan?.problem||'未取得回执')
  return structuredClone(response.plan)
}

/** 构造同一窗口与版本的决定。真正变更的对象只能由服务端打开记录决定。 */
function act(m:PlanModel,edit:PlanEdit):PlanCommand {
  const {sessionId,revision,context,draftId,baseVersion}=m
  return {kind:'edit',scopeId:context.scope.id,sessionId,revision,draftId,baseVersion,edit}
}

/** 同一批各有一段独占文字，可发现把完整原文或其他分句误带入某一子项。 */
function batch(projects:{scopeId:string}[]):PlanCommand {
  return {kind:'batch',message:'A 商城新增登录，B 订单修复翻页，C 报表分析慢查询',
    items:projects.map(({scopeId},index)=>({index,scopeId}))}
}

test('PLAN-01 个人拆单只保留各自分句，取消中项、同号重送、跨窗回放都不能再分派',t=>{
  const {db,one,projects}=fixture(t)
  const cmd=batch(projects)
  const id=randomUUID()
  const first=request(one,cmd,id)
  assert.equal(first.draftIds?.length,3)
  const fragments=['A 商城新增登录','B 订单修复翻页','C 报表分析慢查询']
  const forms=projects.map(({scopeId},i)=>{
    const m=request(one,{kind:'open',entry:'hub',scopeId,draftId:first.draftIds![i]}).model!
    assert.equal(m.form.goal,fragments[i])
    assert.equal(m.form.steps[0].input,fragments[i])
    for (const other of fragments.filter((_,index)=>index!==i)) assert.ok(!JSON.stringify(m).includes(other))
    return m
  })
  // 已切到 C 后不能持 B 的旧窗口号取消。显式重开 B，只处理这一份。
  assert.throws(()=>request(one,act(forms[1],{kind:'cancel',reason:'过期窗口'})),/SCOPE_DENIED/)
  const middle=request(one,{kind:'open',scopeId:projects[1].scopeId,entry:'hub',draftId:forms[1].draftId}).model!
  request(one,act(middle,{kind:'cancel',reason:'先处理两个独立目标'}))
  assert.deepEqual(request(one,cmd,id),first)
  const summary=request(one,{kind:'list'}).list!
  assert.deepEqual(summary.drafts.map(d=>d.goal).sort(),[fragments[0],fragments[2]])
  // 同一请求重送只返回原受理，不能把已取消的第二项再次标为待确认；回查中不带任何分句原文。
  assert.deepEqual(summary.batch?.map(row=>row.status),['open','cancelled','open'])
  assert.ok(fragments.every(fragment=>!JSON.stringify(summary.batch).includes(fragment)))
  assert.deepEqual(request(one,{kind:'split',message:fragments.join('，')}).previous,summary.batch)
  assert.equal(request(one,{kind:'split',message:fragments[0]}).previous,undefined)
  // 另一个入口只看本项目的草案，即便在同一窗口也不能拿到其他项目的整批处置。
  one.handle({op:'visit',targetId:projects[0].scopeId,requestId:randomUUID()})
  assert.equal(request(one,{kind:'list',scopeId:projects[0].scopeId}).list?.batch,undefined)
  // 个人副窗能查看明确的本范围，不能借已知主窗请求号回查混合消息。
  const side=new OrganizationService(db,true)
  side.handle({op:'open',requestId:randomUUID()})
  assert.equal(side.handle({op:'hub',requestId:randomUUID()}).error,'SCOPE_DENIED')
  assert.throws(()=>request(side,cmd,id),/SCOPE_DENIED/)
  assert.equal(db.prepare('SELECT count(*) n FROM plan_batches').get()?.n,1)
  assert.equal(db.prepare('SELECT count(*) n FROM org_work').get()?.n,0)
})

test('PLAN-01 含糊追问、同名范围、混合要求及普通问题先澄清，伪造分句位置或去向整批拒绝',t=>{
  const {db,projects,one}=fixture(t)
  const [a,b]=projects
  const original=batch(projects)
  if (original.kind!=='batch') throw Error()
  // 明确点名不同项目时不可把第二段或混合全文登记在第一段的范围。
  for (const items of [[...original.items,{index:0,scopeId:a.scopeId}],[{index:0,scopeId:b.scopeId}],
    [...original.items,{index:99,scopeId:a.scopeId}]]) assert.throws(()=>request(one,{...original,items}),/SCOPE_DENIED/)
  assert.equal(db.prepare('SELECT count(*) n FROM plan_drafts').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM plan_batches').get()?.n,0)
  // 同名不能自动选第一条，独立命名必须显式匹配，普通提问不产生任务。
  db.prepare("UPDATE org_scopes SET name='A 商城' WHERE id=?").run(b.scopeId)
  const message='A 商城补测试，A 商城和C 报表共同修改，给刚才那个补测试，今天有什么进展？'
  const parts=request(one,{kind:'split',message}).parts!
  assert.equal(parts[0].scopeId,undefined)
  assert.deepEqual(parts.map(row=>row.choices.length),[2,0,0,0])
  assert.deepEqual(parts.map(row=>!!row.followUp),[false,false,true,false])
  const accepted=request(one,{kind:'batch',message,items:[{index:0,scopeId:b.scopeId}]})
  assert.equal(accepted.draftIds?.length,1)
  assert.throws(()=>request(one,{kind:'new',scopeId:b.scopeId,entry:'hub',body:'C 报表分析慢查询'}),/文字指向其他范围/)
})

test('PLAN-01 总管任职、个人任务与故障回滚。重开临时库只补查原确认，不再生成等待工作',t=>{
  const folder=mkdtempSync(join(tmpdir(),'bandi-plan-check-'))
  const {one,db,projects,personal}=fixture(t,folder)
  const [a]=projects
  const m=request(one,{kind:'new',entry:'hub',scopeId:a.scopeId,postId:a.postId,body:'核对登录'}).model!
  assert.equal(m.form.proposer.role,'chief')
  m.form.acceptance='说明核对依据'
  const reviewed=request(one,act(m,{kind:'review',form:m.form})).model!
  const command=act(reviewed,{kind:'confirm',reviewId:reviewed.reviewId!}),id=randomUUID()
  // 模拟最后一项回执失败。版本、工作、草案状态全部回滚后才允许用户按原编号再确认。
  db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON plan_receipts BEGIN SELECT RAISE(ABORT,'模拟本机故障'); END")
  assert.throws(()=>request(one,command,id),/UNAVAILABLE/)
  for (const table of ['lead_tasks','plan_versions','org_work'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get()!.n,0)
  db.exec('DROP TRIGGER fail')
  const saved=request(one,command,id)
  assert.equal(saved.version,1)
  db.close()
  const other=new Records(folder,{initialize:initializeOrg})
  t.after(()=>other.db.close())
  const reopened=new OrganizationService(other.db)
  assert.deepEqual(request(reopened,command,id),saved)
  assert.equal(other.db.prepare('SELECT count(*) n FROM org_work').get()!.n,1)
  // 个人工作没有项目负责人，交付人仍需明确选择且验收不可为空。
  const local=request(reopened,{kind:'new',scopeId:personal,entry:'hub',body:'个人清单'}).model!
  local.form.acceptance='列出本周已知事项'
  const review=request(reopened,act(local,{kind:'review',form:local.form})).model!
  request(reopened,act(review,{kind:'confirm',reviewId:review.reviewId!}))
  const cards=reopened.handle({op:'hub',requestId:randomUUID()}).cards!
  assert.equal(cards[0].lead,null)
  assert.equal(cards[0].delivery.name,'AI 总管')
  assert.equal(cards[1].proposer,'AI 总管')
  assert.equal(other.db.prepare('SELECT count(*) n FROM attempts').get()!.n,0)
})

test('PLAN-01 同一草案先确认后续编辑改为原任务的待比较变更，不能重复创建任务',t=>{
  const {one,two,projects}=fixture(t)
  const {scopeId}=projects[0]
  const first=request(one,{kind:'new',scopeId,entry:'hub',body:'A 商城验证登录'}).model!
  first.form.acceptance='证据可复查'
  const reviewed=request(one,act(first,{kind:'review',form:first.form})).model!
  const other=request(two,{kind:'open',scopeId,entry:'hub',draftId:reviewed.draftId}).model!
  const saved=request(one,act(reviewed,{kind:'confirm',reviewId:reviewed.reviewId!}))
  other.form.feedback='待核对有效期'
  const conflict=two.handle({op:'plan',requestId:randomUUID(),command:act(other,{kind:'save',form:other.form})}).plan!
  // 冲突提示只陈述服务已核实的版号，重复提交未必来自不同窗口。
  assert.match(conflict.problem!,/此草案已确认为 v1/)
  const merged=request(two,act(conflict.model!,{kind:'rebase',form:other.form})).model!
  assert.equal(merged.taskId,saved.taskId)
  assert.equal(merged.baseVersion,1)
  assert.equal(merged.form.feedback,other.form.feedback)
  assert.notEqual(merged.draftId,reviewed.draftId)
  assert.equal(request(one,{kind:'list'}).list!.tasks.length,1)
})

test('PLAN-01 同一补充指向两步，不能仅把文字挪到无关项后标为已纳入。原任务的回执在三处相同',t=>{
  const {one,two,projects}=fixture(t)
  const {scopeId}=projects[0]
  const first=request(one,{kind:'new',entry:'hub',scopeId,body:'核对登录'}).model!
  first.form.acceptance='核验两处来源'
  const [step]=first.form.steps
  first.form.steps.push({...step,key:'next',title:'检查第二来源'},{...step,key:'other',title:'独立说明'})
  const reviewed=request(one,act(first,{kind:'review',form:first.form})).model!
  const taskId=request(one,act(reviewed,{kind:'confirm',reviewId:reviewed.reviewId!})).taskId!
  const body='有效期五分钟'
  const edit=request(one,{kind:'append',taskId,baseVersion:1,scopeId,entry:'hub',body}).model!
  // 尝试用重新比较夹带另一项目身份，不能改变本次追加的草案或冻结范围。
  const tampered={...edit.form,deliveryId:projects[1].lead}
  assert.throws(()=>request(one,act(edit,{kind:'rebase',form:tampered})),/INVALID_REQUEST/)
  const record=act(edit,{kind:'record',body,affected:[step.key,'next']})
  const id=randomUUID()
  const registered=request(one,record,id).model!
  request(one,record,id)
  // 曾仅检查任一步输入含原文，现须保留全部勾选节点的输入。
  registered.form.steps[1].input='未选入补充'
  registered.form.steps[2].input=body
  assert.throws(()=>request(one,act(registered,{kind:'review',form:registered.form})),/原选步骤/)
  const personal=two.handle({op:'open',requestId:randomUUID()}).view!.scope
  two.handle({op:'select',scopeId:personal.id,revision:personal.revision,targetId:scopeId,requestId:randomUUID()})
  for (const entry of ['project','detail','hub'] as const) {
    const result=request(two,{kind:'inspect',entry,scopeId,taskId}).model!
    assert.equal(result.history.events.length,2)
    assert.equal(result.history.events.at(-1)!.requestId,id)
    assert.doesNotMatch(JSON.stringify(result.history),/未选入补充/)
  }
})
