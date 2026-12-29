import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {planForm,type PlanContext,type PlanForm,type PlanStep} from '../shared/planRules'
import {PlanRuleError,reviewPlan,validateDraft} from '../desktop/planRules'
import {orgSourceLabel} from '../shared/orgLabels'

/** 构造虚构成员，任职和公共身份使用不同编号，避免测试把身份相同误作任职有效。 */
function post(name:string,resources:string[]=[]):PlanContext['posts'][number]{
  return {name,id:randomUUID(),botId:randomUUID(),skills:['资料整理','代码复核'],resources,engine:'Codex',permission:1}
}

/** 构造一个任职明确的步骤，依赖由本版逻辑编号表示，不能使用外部工作或许可作为前序。 */
function step(key:string,title:string,postId:string,dependsOn:string[]=[]):PlanStep{
  return {key,title,input:'',postId,skill:'资料整理',override:'',resourceIds:[],dependsOn,
    requiresDelivery:false,independent:false}
}

/** 先列复核再列上游，附加不依赖交付人的独立分支，验证排序与最小影响范围。 */
function fixture(){
  const visible=randomUUID(),restricted=randomUUID()
  const chief=post('总管'),lead=post('小林',[visible]),executor=post('研发',[visible,restricted])
  const reviewer=post('复核'),other=post('小林'),idle=post('无关成员')
  const context:PlanContext={
    scope:{kind:'project',id:randomUUID(),name:'虚构商城',leadId:lead.id,leadRevision:3,revision:7},
    chiefBotId:chief.botId,posts:[chief,lead,executor,reviewer,other,idle],
    resources:[{id:visible,name:'共享目录',version:'v1',available:true},
      {id:restricted,name:'执行者专用',version:'v2',available:true},
      {id:randomUUID(),name:'未选目录',version:'v3',available:true}]
  }
  const write=step('write','准备资料',executor.id)
  write.input='只供执行者的字段'
  write.resourceIds=[visible,restricted]
  const check=step('check','核对依据',lead.id,['write'])
  check.requiresDelivery=true
  const review=step('review','复核交付',reviewer.id,['check'])
  review.independent=true
  const free=step('free','独立工作',other.id)
  const form:PlanForm={goal:'编制周报',acceptance:'列出差异',basis:'公开摘要',feedback:'待查来源',
    proposer:{role:'lead',postId:lead.id,leadRevision:3},deliveryId:lead.id,deliverySkill:'资料整理',
    steps:[review,write,check,free]}
  return {context,form,chief,lead,executor,reviewer,other,idle,write,check,review,free}
}

/** 本地交接只能列出接手人获授的原件。两个同名仓即便索引相同也不能靠名称或版本自动转交。 */
test('本机接手预览及变更清单按重名短号区分来源，快照不保存显示用的别名',()=>{
  const {context,form,write}=fixture()
  context.native=true
  const [granted,other]=context.resources
  other.name=granted.name
  other.version=granted.version
  const first=orgSourceLabel(granted,context.resources),second=orgSourceLabel(other,context.resources)
  const initial=reviewPlan(context,form)
  assert.notEqual(first,second)
  assert.ok(initial.handover.includes('可见目录　'+first))
  assert.ok(!initial.handover.join('').includes(second))
  assert.deepEqual(initial.snapshot.resources.map(r=>r.name),[granted.name,other.name])
  // 执行者仍有另一仓权限，接手人没有。改为只选另一仓后原可见项消失，不能自动授予同名的新来源。
  write.resourceIds=[other.id]
  const changed=reviewPlan(context,form,initial.snapshot)
  assert.ok(changed.handover.includes('可见目录　无'))
  assert.ok(changed.changes.some(line=>line.includes(first+'、'+second+' → '+second)))
})

test('PLAN-01 个人和项目四种提议来源按身份核对，现任兼任交付须另有有效能力',()=>{
  const {context,form,chief,lead,executor}=fixture()
  const old=reviewPlan(context,form)
  assert.equal(old.snapshot.proposer,old.snapshot.delivery)
  context.scope.leadRevision++
  assert.throws(()=>validateDraft(context,form),/任期/)
  // 普通成员提议不依赖负责人入口，不能伪装成总管或用户。
  form.proposer={role:'member',postId:executor.id,leadRevision:0}
  assert.equal(reviewPlan(context,form).snapshot.proposer,executor.name)
  form.proposer.role='chief'
  assert.throws(()=>reviewPlan(context,form),/总管/)
  form.proposer.postId=chief.id
  assert.equal(reviewPlan(context,form).snapshot.proposer,chief.name)
  // 个人空间的首任是总管，不是项目负责人。团队也不能充当项目范围。
  context.scope.kind='personal'
  form.proposer.role='user'
  assert.throws(()=>reviewPlan(context,form),/用户/)
  form.proposer.postId=''
  assert.equal(reviewPlan(context,form).snapshot.proposer,'用户')
  form.proposer={role:'lead',postId:lead.id,leadRevision:4}
  assert.throws(()=>validateDraft(context,form),/任期/)
  context.scope.kind='team'
  assert.throws(()=>validateDraft(context,form),/单一项目/)
  assert.equal(old.snapshot.form.proposer.leadRevision,3)
})

test('PLAN-01 零交付、双交付、缺目标、越权角色或夹带审批均不可保存',()=>{
  const {context,form,lead,write}=fixture()
  for(const patch of [{goal:' '},{acceptance:'\t'},{steps:[]},{deliveryId:''},{deliveryId:[lead.id,lead.id]},
    {deliveryIds:[lead.id]},{approvalId:'旧许可'},{confirmed:true},{scopeId:context.scope.id}]){
    assert.ok(!planForm.safeParse({...form,...patch}).success)
    assert.throws(()=>validateDraft(context,{...form,...patch} as PlanForm),PlanRuleError)
  }
  // 仅知道不在本范围的任职标识，或选择未授予的能力，不能代替当前有效资格。
  assert.throws(()=>validateDraft(context,{...form,deliveryId:randomUUID()}),/当前范围/)
  assert.throws(()=>validateDraft(context,{...form,deliverySkill:'项目跟进'}),/能力/)
  assert.throws(()=>validateDraft(context,{...form,steps:[{...write,skill:'需求分析'}]}),/能力/)
  assert.throws(()=>validateDraft(context,{...form,steps:[{...write,postId:randomUUID()}]}),/当前范围/)
  // 阻断在步骤中隐藏其他任务标识和确认意图。
  assert.ok(!planForm.safeParse({...form,steps:[{...write,taskId:'其他方案'}]}).success)
  assert.ok(!planForm.safeParse({...form,steps:[{...write,key:'跨域:任务'}]}).success)
})

test('PLAN-01 只登记无环、前序完整且执行者独立的复核图，允许多步共用前序',()=>{
  const {context,form,review,write,free}=fixture()
  const valid=reviewPlan(context,form)
  assert.deepEqual(valid.order,['write','check','review','free'])
  // 序号和名称都不构成有效前序，重复依赖也不能借此虚增完成证据。
  for(const dependsOn of [['missing'],['review'],['write','write'],[]]){
    review.dependsOn=dependsOn
    assert.throws(()=>validateDraft(context,form),PlanRuleError)
  }
  review.dependsOn=['check']
  write.dependsOn=['review']
  assert.throws(()=>reviewPlan(context,form),/循环依赖/)
  write.dependsOn=[]
  // 间接依赖不能自审，换成另一执行者后多分支可以共用一条上游。
  const original=review.postId
  review.postId=write.postId
  assert.throws(()=>reviewPlan(context,form),/自审/)
  review.postId=original
  free.dependsOn=[write.key]
  review.dependsOn.push(free.key)
  assert.deepEqual(reviewPlan(context,form).order,['write','check','free','review'])
  free.key=review.key
  assert.throws(()=>reviewPlan(context,form),/编号不能重复/)
})

test('PLAN-01 接手只见明确字段及获授目录，快照不因后续编辑或成员默认值变化被改写',()=>{
  const {context,form,executor,write}=fixture()
  Object.assign(executor,{draft:'前任私聊标记',memories:['前任记忆标记']})
  write.override='Antigravity'
  const {snapshot,handover}=reviewPlan(context,form)
  const text=handover.join('\n')
  // 管理员核对的资料与接手人可见资料不同，不返回执行步骤私有输入或其他目录。
  for(const value of [form.goal,form.acceptance,form.feedback,form.basis,'共享目录','原操作许可'])assert.ok(text.includes(value))
  assert.doesNotMatch(text,/只供执行者|执行者专用|未选目录|私聊标记|记忆标记/)
  assert.doesNotMatch(JSON.stringify(snapshot),/私聊标记|记忆标记|未选目录|无关成员/)
  assert.equal(snapshot.resources.length,2)
  assert.equal(executor.engine,'Codex')
  // 单次引擎覆盖不改变默认值。确认后改草稿、成员和目录，也不能覆盖旧快照。
  executor.engine='Antigravity'
  write.override=''
  context.resources[0].version='v3'
  form.goal='不同任务'
  assert.equal(snapshot.posts.find(p=>p.id===executor.id)?.engine,'Codex')
  assert.equal(snapshot.form.steps[1].override,'Antigravity')
  assert.equal(snapshot.resources[0].version,'v1')
  assert.equal(snapshot.form.goal,'编制周报')
})

test('PLAN-01 目录授权、来源有效性和完整版本缺一不可，失效后不能由其他成员补权',()=>{
  const {context,form,executor,write}=fixture()
  const source=context.resources[0]
  const base=reviewPlan(context,form).snapshot
  source.available=false
  assert.throws(()=>reviewPlan(context,form),/刷新档案/)
  source.available=true
  source.version=''
  assert.throws(()=>validateDraft(context,form),/刷新档案/)
  source.version='新来源'
  // 来源变化只影响引用步骤及下游。执行者失去授权后交付人的权限不能代替。
  assert.deepEqual(reviewPlan(context,form,base).affected,['write','check','review'])
  executor.resources=executor.resources.filter(id=>id!==source.id)
  assert.throws(()=>reviewPlan(context,form),/未获/)
  write.resourceIds=[source.id,source.id]
  assert.throws(()=>reviewPlan(context,form),/重复/)
})

test('PLAN-01 同名改派、交接变化与权限变化只影响所需步骤，整体验收变化重验所有分支',()=>{
  const {context,form,other,lead,free}=fixture()
  const base=reviewPlan(context,form).snapshot
  form.deliveryId=other.id
  const changed=reviewPlan(context,form,base)
  assert.deepEqual(changed.affected,['check','review'])
  assert.ok(changed.changes.join('').includes(other.id.slice(-6)))
  assert.doesNotMatch(changed.handover.join(''),/共享目录|执行者专用/)
  // 改交接意见或交付人权限不会重启上游准备和另一独立分支。
  form.deliveryId=lead.id
  form.feedback='增加一次核实'
  assert.deepEqual(reviewPlan(context,form,base).affected,['check','review'])
  form.feedback=base.form.feedback
  lead.permission++
  assert.deepEqual(reviewPlan(context,form,base).affected,['check','review'])
  // 改变整体验收标准后，原先无关的步骤也必须重新检查。
  form.acceptance='列明每份材料的时间'
  const revised=reviewPlan(context,form,base)
  assert.equal(revised.affected.length,4)
  assert.ok(revised.affected.includes(free.key))
})

test('PLAN-01 新增、删除和重连依赖均列明差异，改输入与本次引擎不触及无关分支',()=>{
  const {context,form,write,check,free}=fixture()
  const base=reviewPlan(context,form).snapshot
  write.input='改用新字段'
  write.override='Antigravity'
  const edited=reviewPlan(context,form,base)
  assert.deepEqual(edited.affected,['write','check','review'])
  assert.match(edited.changes.join(''),/只供执行者的字段.*改用新字段.*Codex.*Antigravity/)
  // 替换前序时旧节点和关联下游均须冻结，不能漏掉新版已删除的逻辑步骤。
  form.steps=form.steps.filter(s=>s.key!==write.key)
  form.steps.push(step('replace','另行收集',write.postId))
  check.dependsOn=['replace']
  const replaced=reviewPlan(context,form,base)
  assert.match(replaced.changes.join(''),/前序.*准备资料.*另行收集/)
  assert.match(replaced.changes.join(''),/新增步骤.*删除步骤/)
  assert.deepEqual(new Set(replaced.affected),new Set(['write','check','review','replace']))
  assert.ok(!replaced.affected.includes(free.key))
})

test('PLAN-01 仅重选提议人、移动步骤或调整列表位置均不形成新版本',()=>{
  const {context,form,review,write}=fixture()
  review.dependsOn.push(write.key)
  const base=reviewPlan(context,form).snapshot
  form.proposer={role:'user',postId:'',leadRevision:0}
  assert.throws(()=>reviewPlan(context,form,base),/原方案相同/)
  // 不改变逻辑编号和依赖集合，不能以无效改版绕过暂停或重新取得执行机会。
  form.steps.reverse()
  write.resourceIds.reverse()
  review.dependsOn.reverse()
  assert.throws(()=>reviewPlan(context,form,base),/原方案相同/)
})
