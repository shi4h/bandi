import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test,type TestContext} from 'node:test'
import type {BriefField} from '../shared/brief'
import type {BriefCommand} from '../shared/briefCommand'
import {briefFields} from '../shared/brief'
import {InboxService} from '../desktop/inboxService'
import {OrganizationService} from '../desktop/organization'
import {appoint,scopeOf} from '../desktop/orgRecords'
import {changeLead} from '../desktop/lead'
import {atomic} from '../desktop/queueRecords'
import {recordMark,taskImpact} from '../desktop/briefRecords'
import {BriefReader,proofOf} from '../src/briefRequest'
import {briefFixture} from './briefFixture'

/** 仅在本轮新建库中发送结构化命令。错误也必须匹配原请求，不允许出现其他分支的工作视图。 */
function setup(t:TestContext) {
  const ctx=briefFixture(t)
  const {db,service,ids}=ctx
  /** 受理后只能返回单次简报所需结果，其他项目和任职原文不得随回执附带。 */
  function send(command:BriefCommand) {
    const requestId=randomUUID()
    const result=service.handle({op:'brief',requestId,command})
    assert.equal(result.requestId,requestId)
    assert.deepEqual(Object.keys(result),result.error?['requestId','error']:['requestId','brief'])
    if (result.error) throw Error(result.error)
    assert.ok(result.brief)
    return result.brief
  }
  /** 每次查看都先申请新号。不存在的项目不能通过空选项或先前的成功结果补入。 */
  function begin(fields:BriefField[],scopes=[ids.care]) {
    const {viewId}=send({kind:'begin',scopes,fields})
    assert.ok(viewId)
    return viewId
  }
  /** 只读一个已授权的范围。验证返回对象具有明确查看与范围身份。 */
  function read(viewId:string,scopeId=ids.care) {
    const {card}=send({kind:'read',viewId,scopeId})
    assert.ok(card)
    assert.equal(card.scopeId,scopeId)
    assert.equal(card.viewId,viewId)
    return card
  }
  return {db,service,ids,send,begin,read,records:ctx.records}
}

test('只允许主窗按次查看，不接受重复或空选择、正文、伪造动作和跨范围入口',t=>{
  const {service,records,ids,read,begin}=setup(t)
  const input={op:'brief',requestId:randomUUID(),command:{kind:'begin',scopes:[ids.care],fields:['todo']}}
  const companion=new OrganizationService(records.db,true,true,new InboxService(records))
  assert.equal(companion.handle(input).error,'SCOPE_DENIED')
  assert.equal(new OrganizationService(records.db).handle(input).error,'SCOPE_DENIED')
  // 窗口不授予审批、执行或验收能力。混入原聊天、路径或任职选择也必须被整个拒绝。
  for (const extra of [{scopes:[]},{fields:[]},{fields:['wait','wait']},{scopes:[ids.care,ids.care]},
    {fields:['title']},{body:'正文'},{kind:'dispatch'},{kind:'approve'},{kind:'accept'},{postId:randomUUID()}]) {
    const result=service.handle({...input,command:{...input.command,...extra}})
    assert.equal(result.error,'INVALID_REQUEST')
  }
  const personal=records.identity().scopeId
  assert.throws(()=>read(begin(['todo'],[personal]),personal),/SCOPE_DENIED/)
  assert.throws(()=>read(begin(['todo']),ids.other),/SCOPE_DENIED/)
})

test('按字段单独投影，空缺不返回数字、原项或影响入口；独立项目不带正文和聊天数据',t=>{
  const {ids,read,begin,send}=setup(t)
  const envelope=['at','fields','scopeId','stamp','state','viewId']
  for (const name of Object.keys(briefFields) as BriefField[]) {
    const view=begin([name],[ids.care,ids.press])
    const card=read(view),unknown=read(view,ids.press)
    assert.deepEqual(Object.keys(unknown).sort(),envelope)
    assert.equal(unknown.state,'unknown')
    // 逐字段核验对象的实际键，不能把未选属性设为 undefined 后交给序列化器碰运气。
    const aggregate=name==='todo'?['counts','todo']:name==='due'?['nearest']:[]
    const detail=name==='todo'?[]:name==='impact'?['impact','task']:[name]
    assert.deepEqual(Object.keys(card).sort(),[...envelope,...aggregate,'item'].sort())
    assert.deepEqual(Object.keys(card.item!).sort(),['ref',...detail].sort())
    assert.ok(send({kind:'verify',proof:proofOf(card)}).valid)
    assert.throws(()=>read(view),/REVISION_CONFLICT/)
  }
})

test('同名任务跨项目替换受控引用、挪用查看号、移除后再定位及已结束查看均遭拒',t=>{
  const {service,ids,send,read,begin}=setup(t)
  const viewId=begin(['risk'],[ids.care,ids.weekly])
  const a=read(viewId),b=read(viewId,ids.weekly)
  const proof=proofOf(a),ref=a.item!.ref
  const visit={op:'visit',targetId:ids.care,origin:ref,proof,requestId:randomUUID()}
  // 去掉查看号也必须失败。当前用户仍可主动走原总览或项目入口，不能拿简报印记冒充总览原件。
  assert.equal(service.handle({...visit,proof:undefined}).error,'REVISION_CONFLICT')
  assert.throws(()=>send({kind:'locate',proof,ref:b.item!.ref}),/SCOPE_DENIED/)
  assert.equal(service.handle({...visit,targetId:ids.weekly}).error,'SCOPE_DENIED')
  assert.ok(send({kind:'locate',proof,ref}).jump)
  // 定位和真实打开之间撤权，即使原决定仍在，不能用任一旧按钮进入。
  assert.ok(send({kind:'revoke',scopeId:ids.care,viewId}).valid)
  assert.equal(service.handle(visit).error,'SCOPE_DENIED')
  assert.throws(()=>send({kind:'verify',proof}),/SCOPE_DENIED/)
  assert.ok(send({kind:'verify',proof:proofOf(b)}).valid)
  // 相同选择也使用新查看号。旧页关闭不得注销新查看。
  const next=read(begin(['todo']))
  assert.equal(next.item?.ref.key,ref.key)
  assert.notEqual(next.item?.ref.stamp,ref.stamp)
  assert.throws(()=>send({kind:'locate',proof:proofOf(next),ref}),/SCOPE_DENIED/)
  send({kind:'end',viewId})
  assert.ok(send({kind:'verify',proof:proofOf(next)}).valid)
  service.resetBrief()
  assert.throws(()=>send({kind:'verify',proof:proofOf(next)}),/SCOPE_DENIED/)
})

test('任职换出再换回同一 Bot 仍不复用旧查询。任期、影响和原卡按钮分别重核',t=>{
  const {db,service,ids,send,read,begin}=setup(t)
  const card=read(begin(['wait','impact']))
  const scope=scopeOf(db,ids.care)
  atomic(db,()=>{
    const postId=appoint(db,scope,{botName:'本轮替任',skills:['项目跟进'],engine:'Codex'})
    changeLead(db,scope.id,{postId,leadRevision:scope.leadRevision})
    changeLead(db,scope.id,{postId:scope.leadId!,leadRevision:scope.leadRevision+1})
  })
  const proof=proofOf(card),ref=card.item!.ref
  assert.throws(()=>send({kind:'locate',proof,ref}),/REVISION_CONFLICT/)
  assert.throws(()=>send({kind:'impact',proof,ref,task:card.item!.task!,level:'normal'}),/SCOPE_DENIED/)
  assert.equal(service.handle({op:'visit',targetId:scope.id,proof,requestId:randomUUID()}).error,'SCOPE_DENIED')
  assert.equal(read(begin(['todo'])).todo,1)
})

test('影响需整项授权和原任务版本。建议可明确确认，重送不能产生重复决定，后来的建议不能覆盖用户决定',t=>{
  const {db,ids,send,read,begin}=setup(t)
  const scopeId=ids.store
  const omitted=read(begin(['wait'],[scopeId]),scopeId)
  const task={number:1,version:1}
  // 即使猜对用户可见的编号，缺少影响字段也不能让项目合计接受影响决定。
  assert.throws(()=>send({kind:'impact',ref:omitted.item!.ref,proof:proofOf(omitted),task,level:'normal'}),/SCOPE_DENIED/)
  const card=read(begin(['impact'],[scopeId]),scopeId)
  const change={kind:'impact',proof:proofOf(card),ref:card.item!.ref,task,level:'important'} as const
  for (const invalid of [{number:1,version:2},{number:2,version:1}])
    assert.throws(()=>send({...change,task:invalid}),/SCOPE_DENIED/)
  const target={scopeId,taskId:String(db.prepare('SELECT taskId FROM lead_tasks WHERE scope=?').get(scopeId)?.taskId),version:1}
  const before=db.prepare('SELECT total_changes() AS n').get()!.n
  assert.ok(send(change).valid)
  assert.throws(()=>send(change),/REVISION_CONFLICT/)
  assert.equal(db.prepare('SELECT total_changes() AS n').get()!.n,Number(before)+1)
  // 建议和用户选择在同一原字段内各自留证。用户主动改成别的值须标注为用户指定。
  atomic(db,()=>recordMark(db,target,{field:'impact',source:'suggested',value:'blocker'}))
  assert.deepEqual(taskImpact(db,target),{impact:{level:'important',source:'confirmed'},revision:2})
  const current=read(begin(['impact'],[scopeId]),scopeId)
  send({...change,proof:proofOf(current),ref:current.item!.ref,level:'normal'})
  assert.deepEqual(taskImpact(db,target),{impact:{level:'normal',source:'user'},revision:4})
})

test('截止时间只在原项目指定，日期和时区严格核验；跨窗口旧修订不能覆盖新版或清除其他任务',t=>{
  const {db,ids,service,read,begin,send}=setup(t)
  const secondary=new OrganizationService(db,true,true)
  const scopeId=ids.care
  const before=read(begin(['due']))
  const view=service.handle({op:'visit',targetId:scopeId,requestId:randomUUID()}).view!
  const card=view.cards[0]
  const edit={op:'deadline',scopeId,requestId:randomUUID(),revision:view.scope.revision,taskId:card.taskId,
    version:card.version,dueRevision:card.schedule!.revision,at:'2032-02-29T11:20:00+07:00'}
  assert.equal(secondary.handle(edit).error,'SCOPE_DENIED')
  assert.equal(service.handle({...edit,scopeId:ids.weekly}).error,'SCOPE_DENIED')
  for (const at of ['2031-02-29T10:00:00+08:00','2031-02-28T10:00:00','正文','']) {
    assert.equal(service.handle({...edit,at}).error,'INVALID_REQUEST')
  }
  // 两个窗口核对同一版，后确认者必须刷新。清除仅新增一份原任务期限记录。
  const personal=secondary.handle({op:'open',requestId:randomUUID()}).view!
  assert.ok(secondary.handle({op:'select',requestId:randomUUID(),scopeId:personal.scope.id,
    revision:personal.scope.revision,targetId:scopeId}).view)
  const saved=service.handle(edit).view!.cards[0].schedule!
  assert.deepEqual(saved.due,{state:'known',at:edit.at})
  assert.throws(()=>send({kind:'verify',proof:proofOf(before)}),/REVISION_CONFLICT/)
  assert.equal(secondary.handle({...edit,requestId:randomUUID(),at:null}).error,'REVISION_CONFLICT')
  assert.equal(service.handle({...edit,requestId:randomUUID(),dueRevision:saved.revision,version:2}).error,'REVISION_CONFLICT')
  const removed=secondary.handle({...edit,requestId:randomUUID(),at:null,dueRevision:saved.revision}).view!.cards[0]
  assert.equal(removed.version,card.version)
  assert.deepEqual(removed.schedule!.due,{state:'unset'})
  assert.deepEqual(read(begin(['due'])).nearest,{state:'unset'})
})

/** 使用当前项目的 ES2022 能力分别控制已捕获和继续交付两个时点，不靠系统延迟人为制造竞态。 */
function gate(){
  let resolve!:()=>void
  const promise=new Promise<void>(release=>{resolve=release})
  return {promise,resolve}
}

test('开始回执晚到、项目响应晚到和字段替换均不能让旧卡越过本轮选择',async t=>{
  const {ids,send}=setup(t)
  for (const late of ['begin','read','verify'] as const) {
    const captured=gate(),deliver=gate()
    const reader=new BriefReader(async command=>{
      const answer=send(command)
      if (command.kind===late) {captured.resolve();await deliver.promise}
      return answer
    })
    const prior=reader.read([ids.care],['impact'])
    await captured.promise
    reader.close()
    // 切换到新的独立项目和字段，最后才让原请求通过。新查看的权限必须仍可核对。
    const fresh=new BriefReader(async command=>send(command))
    const cards=await fresh.read([ids.weekly],['todo'])
    deliver.resolve()
    assert.equal(await prior,undefined)
    assert.ok(cards&&await fresh.verify(cards))
    assert.deepEqual(Object.keys(cards[0].item!),['ref'])
    fresh.close()
  }
})
