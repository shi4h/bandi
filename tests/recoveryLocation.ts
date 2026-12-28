import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test,type TestContext} from 'node:test'
import {canLocate,projectPlace} from '../src/organizationLocation'
import {PlanLocalText} from '../src/planLocalText'
import type {PlanForm} from '../shared/planRules'
import {briefFixture} from './briefFixture'

/** 从新建简报演练库走正式项目入口。重启位置必须在当前可见视图里定位，不能拿跨项目简报充当任务卡。 */
function current(t:TestContext){
  const {ids,service}=briefFixture(t)
  const result=service.handle({op:'visit',targetId:ids.store,requestId:randomUUID()})
  assert.equal(result.view?.scope.id,ids.store)
  return result.view!
}

test('恢复负责人只用当前项目的有效任期，空缺、结束、失权和修订过期均回概况',t=>{
  const view=current(t),term=view.terms[0]
  const contact={postId:term.postId!,termId:term.termId}
  const place=projectPlace(view,{contact,fromBrief:false})!
  assert.deepEqual(place,{kind:'lead',scopeId:view.scope.id})
  assert.ok(canLocate(view,place))
  // 同名、同任职甚至相同版本都不能跨项目授予查看权限，任期变更后须由服务提供新的有效现任。
  assert.equal(canLocate({...view,terms:[]},place),false)
  for(const change of [{scopeId:randomUUID()},{endedAt:'2026-01-01'},{readable:false},{leadRevision:term.leadRevision+1}]){
    assert.equal(canLocate({...view,terms:[{...term,...change}]},place),false)
  }
})

test('同一成员改权限后原位置失效，简报跳转只记项目概况',t=>{
  const view=current(t),post=view.posts[0]
  const selection={contact:{postId:post.id},fromBrief:false}
  const place=projectPlace(view,selection)!
  assert.deepEqual(place,{kind:'member',scopeId:view.scope.id,postId:post.id,permission:post.permission})
  assert.ok(canLocate(view,place))
  // 任职号不变也须核对权限修订。失权后不能从缓存文字、角色或简报回填联系人。
  assert.equal(canLocate({...view,posts:[{...post,permission:post.permission+1}]},place),false)
  assert.equal(canLocate({...view,scope:{...view.scope,id:randomUUID()}},place),false)
  assert.deepEqual(projectPlace(view,{...selection,fromBrief:true}),{scopeId:view.scope.id,kind:'overview'})
})

test('原任务与步骤须同时存在，确认新版、撤回或申请失效后不再直达',t=>{
  const view=current(t),card=view.cards[0]
  const stepId=card.steps[0].id
  const place=projectPlace(view,{fromBrief:false,taskId:card.taskId,stepId})!
  assert.equal(place.kind,'task')
  assert.ok(canLocate(view,place))
  // 相同任务号不能代替原版本或原步骤。撤下活动工作后，旧通知仍可能含有署名。
  assert.equal(canLocate({...view,cards:[{...card,version:card.version+1}]},place),false)
  assert.equal(canLocate({...view,work:[]},place),false)
  const work=view.work.find(row=>row.id===stepId)!
  assert.equal(canLocate({...view,work:[{...work,status:'已撤回'}]},place),false)
  assert.equal(canLocate({...view,work:[{...work,approvalExpired:true}]},place),false)
})

/** 构造含旧成员输入的最小分工。字段部分改动后，用户只能带走自己新增的文字。 */
function form():PlanForm{
  const postId=randomUUID()
  return {goal:'原消息',acceptance:'原条件',basis:'',feedback:'',proposer:{role:'user',postId:'',leadRevision:0},
    deliveryId:postId,deliverySkill:'项目跟进',steps:[{key:'a',title:'原步骤',input:'原资料',postId,skill:'项目跟进',
      override:'',resourceIds:[],dependsOn:[],requiresDelivery:true,independent:false}]}
}

test('撤权只留本窗新增的文字，连续插入、替换和删字不带出旧成员对话',()=>{
  const input=new PlanLocalText(),base=form()
  const first={...base,goal:'原加消息'},second={...first,goal:'前原加消息后'}
  input.change(base,base,first)
  input.change(base,first,second)
  assert.equal(input.remaining(second),'前加后')
  // 中间一次撤销不能让相邻旧字取得保留资格。用补充平面字符检查不会截断半个字。
  const final={...base,goal:'前原𠮷消息后'}
  input.change(base,second,final)
  assert.equal(input.remaining(final),'前𠮷后')
  input.change(base,final,base)
  assert.equal(input.remaining(base),'')
})

test('原步骤删除、重比或保存后不再保留旧字段，不把另一步的原文当作本人输入',()=>{
  const input=new PlanLocalText(),base=form()
  const next={...base,steps:[{...base.steps[0],input:'原资料加一项'}]}
  input.change(base,base,next)
  assert.equal(input.remaining(next),'加一项')
  assert.equal(input.remaining(base),'')
  // 已删除的步骤即使复用旧编号也不能找回待复制文字，清除已保存稿件同样生效。
  input.change(base,next,{...base,steps:[]})
  assert.equal(input.remaining(next),'')
  input.change(base,base,next)
  input.clear()
  assert.equal(input.remaining(next),'')
})
