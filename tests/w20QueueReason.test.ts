import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {directory} from '../desktop/projectIndex'
import {deliverySource} from '../desktop/projectDelivery'
import {enableQueueReading} from '../desktop/queueReading'
import {itemOf,type Item} from '../desktop/queueRecords'
import {isolateProject} from '../desktop/queueState'
import {groupView} from '../desktop/queueView'
import {Records} from '../desktop/records'
import {bindReview,initializeReview} from '../desktop/reviewRecords'
import type {QueueCommand} from '../shared/queue'
import {plans,windowFor} from './authFixture'
import {seedDelivery} from './reviewFixture'

const blocked='此步骤不能从只读队列启动，请核对引擎、目录和分工。'

/** 每例只用一个全新虚构工作区。按模式启用只读桥或原无桥连接，禁止任何客户端连接，仅回收本例文件。 */
function workspace(t:TestContext,mode:'reading'|'controlled'|'sample'='reading'){
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-queue-reason-'))
  const identity=directory(root).identity
  const {db}=new Records(root,{delivery:true,initialize:initializeReview})
  if(mode!=='sample')isolateProject(db,'delivery')
  let connections=0
  const port=mode==='reading'?enableQueueReading({db,created:true,notify:()=>{},connect(){
    connections++
    throw Error('QUEUE_UNEXPECTED_CONNECT')
  }}):undefined
  const folders:string[]=[]
  t.after(()=>{
    port?.close()
    db.close()
    const file=join(root,'bandi-p3-review.sqlite')
    assert.ok(dirname(root)===parent&&directory(root).identity===identity&&realpathSync.native(file)===file)
    // 专用交付对照只创建空目录。如出现文件或目录被换成链接，不做递归清理。
    for(const folder of folders.reverse()){
      assert.ok(realpathSync.native(folder)===folder)
      rmdirSync(folder)
    }
    unlinkSync(file)
    rmdirSync(root)
    assert.equal(connections,0)
  })
  // 真实分工经本人核对与确认，名额和额度分别增加。读取行详情不意味着取得投递许可。
  const send=windowFor(db)
  const queue=(command:QueueCommand)=>send({op:'queue',command}).queue!
  const view=()=>queue({kind:'list'}).view
  /** 为独立开发和复核登记原交付分工，只验证队列投影，不创建执行尝试或接受结果。 */
  function delivery(){
    const home=join(root,'虚构工程')
    for(const folder of [home,join(home,'前端'),join(home,'服务')]){
      mkdirSync(folder)
      folders.push(folder)
    }
    const source=deliverySource(db,seedDelivery(db,home))
    assert.ok(source)
    bindReview(db,source)
  }
  return {send,queue,view,db,delivery}
}

/** 只由引擎选择区分两份同等条件的待办。返回原任务队列行的读取入口，不改写队列记录。 */
function step(h:ReturnType<typeof workspace>,engine:'Codex'|'Antigravity'){
  const {id,revision}=h.send({op:'open'}).view!.scope
  const {scope}=h.send({op:'project',scopeId:id,revision,name:'虚构书签',botName:'虚构核对员',
    engine,skills:['项目跟进'],selection:[]}).view!
  const scopeId=scope.id,{submit,edit}=plans(h.send,scopeId)
  const draft=submit({kind:'new',scopeId,entry:'project',body:'核对虚构书签'}).model!
  draft.form.acceptance='核对编号'
  draft.form.steps[0].input='仅回答虚构书签编号'
  const reviewed=edit(draft,{kind:'review',form:draft.form}).model!
  const {taskId}=edit(reviewed,{kind:'confirm',reviewId:reviewed.reviewId!})
  assert.ok(taskId)
  const group=()=>h.view().groups.find(entry=>entry.taskId===taskId)!
  const budget=()=>h.queue({kind:'budget',taskId,version:1,amount:1,revision:0})
  return {group,budget,row:()=>group().rows[0]}
}

test('名额和额度均已满足但缺只读入口时，不得声称可调度',t=>{
  const h=workspace(t),entry=step(h,'Antigravity')
  assert.equal(entry.row().status,'等待名额')
  assert.equal(entry.row().reason,'并发名额未设置或已占满。')
  h.queue({kind:'capacity',capacity:1,expected:0})
  assert.equal(entry.row().status,'等待额度')
  assert.equal(entry.row().reason,'任务可用调用次数不足。')
  entry.budget()
  // 原问题仅出现在资源已就绪、没有只读入口的一行。保留原任务状态与本机零占用事实。
  const row=entry.row()
  assert.ok(h.view().reading&&!h.view().simulated&&row.engine==='Antigravity')
  assert.ok(row.status==='等待调度'&&!row.reading&&entry.group().status==='待调度')
  assert.ok(!row.attempts&&!h.view().occupied&&!entry.group().budget.used&&!entry.group().budget.held)
  assert.equal(row.reason,blocked,'QUEUE_NO_READING_READY')
  const {itemId,token}=row
  assert.equal(h.queue({kind:'reading',itemId,token,decision:{action:'status'}}).reading?.state,'blocked')
  assert.deepEqual(entry.row(),row)
})

test('可核对的原步骤仍按原状态开放预览，普通问题后题保留等待前序提示',t=>{
  const h=workspace(t),entry=step(h,'Codex')
  h.queue({kind:'capacity',capacity:1,expected:0})
  entry.budget()
  const row=entry.row()
  assert.ok(row.status==='等待调度'&&row.reason==='可调度，尚未启动。'&&row.reading==='preview')
  const {itemId,token}=row
  assert.equal(h.queue({kind:'reading',itemId,token,decision:{action:'status'}}).reading?.state,'idle')
  // 本人受理不应创建任务或占用名额。第二题缺少入口的原因是第一题尚无结果。
  for(const body of ['虚构首题','虚构后题'])h.queue({kind:'question',body})
  const [first,second]=h.view().groups.find(group=>!group.taskId)!.rows
  assert.equal(first.reading,'preview')
  assert.ok(!second.reading&&second.status==='等待前序'&&second.reason==='同一会话按顺序执行。')
  assert.equal(h.view().occupied,0)
})

test('受控无桥与本机模拟队列均保留原调度说明',t=>{
  for(const mode of ['controlled','sample'] as const){
    const h=workspace(t,mode),entry=step(h,'Antigravity')
    h.queue({kind:'capacity',capacity:1,expected:0})
    entry.budget()
    const row=entry.row()
    assert.equal(h.view().simulated,mode==='sample')
    assert.ok(!h.view().reading&&!row.reading&&row.status==='等待调度'&&row.reason==='可调度，尚未启动。')
  }
})

test('本人换引擎后原普通问题仍可撤回，不再提示可调度或复用旧入口',t=>{
  const h=workspace(t),{scope}=h.send({op:'open'}).view!
  h.queue({kind:'capacity',capacity:1,expected:0})
  h.queue({kind:'question',body:'仅供本机核对的虚构问题'})
  const original=h.view().groups[0].rows[0]
  assert.ok(scope.leadId&&original.reading==='preview')
  // 任职变更不能改投新引擎。保留原问题的撤回权，不创立任务，也不替用户补充验证。
  h.send({op:'configure',scopeId:scope.id,revision:scope.revision,postId:scope.leadId,
    engine:'Antigravity',skills:['项目跟进'],resources:[]})
  const [group]=h.view().groups,[row]=group.rows
  assert.ok(!group.taskId&&row.itemId===original.itemId&&!row.reading&&row.status==='等待调度')
  assert.deepEqual(row.actions,['withdraw'])
  assert.equal(row.reason,'此问题不能从只读队列启动，请核对引擎、目录和分工。')
})

test('真实只读桥不能覆盖专用复核与依赖等待原因',t=>{
  const h=workspace(t)
  h.delivery()
  const [dev,review]=h.view().groups[0].rows
  assert.ok(!dev.reading&&dev.status==='等待复核操作')
  assert.equal(dev.reason,'请回原任务核对指定版本，普通调度不能代为启动测试或复核。')
  assert.ok(!review.reading&&review.status==='等待依赖'&&review.reason==='前置步骤尚未完成。')
})

test('审批、执行中和已失联的行保持实际原因，不因缺少入口而误报',t=>{
  const h=workspace(t),entry=step(h,'Antigravity')
  h.queue({kind:'capacity',capacity:1,expected:0})
  entry.budget()
  // 仅在投影层替换内存输入，避免为了说明文字生成审批、投递和结算记录。
  const item=itemOf(h.db,entry.row().itemId)
  const project=(changes:Partial<Item>)=>groupView(h.db,[{...item,...changes}]).rows[0]
  const approval=project({approvalId:randomUUID()})
  assert.ok(approval.status==='等待授权'&&approval.reason==='原操作需独立处理，不随调用额度放行。')
  for(const [state,status] of [['running','执行中'],['unknown','待核实']] as const){
    const row=project({state,reason:'保留原说明'})
    assert.ok(!row.reading&&row.status===status&&row.reason==='保留原说明')
  }
  assert.equal(entry.row().reason,blocked)
})
