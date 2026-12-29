import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {NativeDelivery,nativeDeliveryFeedback,nativeDeliveryStatus} from '../desktop/nativeDelivery'
import {prepareDeliveryCheck,runDeliveryCheck} from '../desktop/nativeDeliveryCheck'
import {liveApproval} from '../desktop/nativeDeliveryWrite'
import {restoreApprovedText} from '../desktop/exportFile'
import {inspect} from '../desktop/exportTarget'
import {directory} from '../desktop/projectIndex'
import {nativeDeliveryCommand,type DeliveryTest} from '../shared/nativeDelivery'
import {fixture,gitRequired,initial,openDelivery} from './nativeDeliveryFixture'
import {releaseGitSample} from './reviewRepo'
import './nativeDeliveryBoundary'

const doubled='export const twice = n => n * 2;\n'

test('同一项目依次取写入、实测和独立复核依据，退回两条意见，新分工逐项核实后才可本人验收',gitRequired,async t=>{
  const {db,delivery,develop,review,read,target,decide,proof,publish,root}=fixture(t)
  assert.deepEqual(read().available,[])
  const approvals:string[]=[]
  await develop(doubled,async(request,current)=>{
    assert.equal(current?.(),true)
    approvals.push(request.detail)
    return '允许一次'
  })
  // 测试派生程序和标准输入均须出现在第二份独立许可。开发者文字或检查结果不能替代复核。
  assert.equal(approvals.length,2)
  assert.ok(approvals[0].includes(root.path)&&approvals[0].includes(doubled))
  assert.ok(approvals[1].includes(process.execPath)&&approvals[1].includes('twice(-3)'))
  assert.equal(read().editions[0].checks?.exitCode,0)
  assert.equal(read().editions[0].stage,'reviewing')
  assert.ok(!read().available.includes('submit'))
  await review()
  const current=read()
  assert.deepEqual(current.editions[0].parts?.map(part=>part.tokens),[73,undefined])
  assert.ok(current.available.includes('submit'))
  const submitted=decide({...proof(),op:'submit'})
  assert.equal(submitted.editions[0].stage,'pending')
  const reasons=['补充负数用例','保留零值用例并补充运算说明']
  const command={...proof(),op:'return' as const,reasons}
  assert.ok(delivery.handle({...command,reasons:[reasons[0],reasons[0]]}).error)
  assert.equal(decide(command).editions[0].stage,'returned')
  assert.equal(decide(command).editions.length,1)
  assert.ok(delivery.handle({...command,reasons:['另一条意见']}).error)
  const {scopeId,taskId}=target()
  assert.equal(nativeDeliveryFeedback(db,scopeId,taskId,1),'#1 '+reasons[0]+'\n#2 '+reasons[1])
  // 沿原任务改版并刷新本例目录档案。即使旧版曾经复核通过，新版也不能借用原回执。
  publish('twice.mjs 改成加法形式。twice(-7)=-14，twice(0)=0，twice(8)=16。')
  assert.ok(delivery.handle(command).error)
  assert.equal(nativeDeliveryStatus(db,scopeId,taskId,2),undefined)
  await develop('export const twice = n => n + n;\n')
  await review()
  const second=read()
  assert.equal(second.editions.length,2)
  const issues=second.editions[1].issues
  assert.deepEqual(issues.map(row=>row.body),reasons)
  assert.ok(delivery.handle({...proof(),op:'submit'}).error)
  for(const issue of issues)decide({...proof(),op:'resolve',issue:issue.id})
  decide({...proof(),op:'submit'})
  const done=decide({...proof(),op:'accept'})
  assert.deepEqual(done.available,[])
  assert.equal(nativeDeliveryStatus(db,scopeId,taskId,2),'accepted')
  assert.equal(db.prepare("SELECT count(*) n FROM plan_events WHERE kind='verified'").get()?.n,1)
  assert.equal(db.prepare("SELECT count(*) n FROM plan_events WHERE kind='received'").get()?.n,0)
})

test('拒测不丢失已写材料，撤销需要另一张许可且响应丢失时不得重复写入',gitRequired,async t=>{
  const {develop,read,proof,decide,file,delivery}=fixture(t,'develop')
  let count=0
  await assert.rejects(develop(doubled,async()=>++count===1?'允许一次':'拒绝'),/未获有效许可/)
  const view=read()
  assert.equal(readFileSync(file,'utf8'),doubled)
  assert.equal(view.editions[0].checks?.status,'refused')
  assert.deepEqual(view.available,['prepareUndo'])
  const first=decide({...proof(),op:'prepareUndo'}).undo!
  assert.ok(first.patch.includes(initial))
  const command={...proof(),op:'undo' as const,ticket:first.ticket}
  delivery.clear()
  assert.ok(delivery.handle(command).error)
  assert.equal(readFileSync(file,'utf8'),doubled)
  const next=decide({...proof(),op:'prepareUndo'}).undo!
  const confirmed={...proof(),op:'undo' as const,ticket:next.ticket}
  assert.equal(decide(confirmed).editions[0].stage,'undone')
  assert.equal(readFileSync(file,'utf8'),initial)
  // 同号回放只能回看现状，不能覆盖用户撤销后在原文件继续做的修改。
  writeFileSync(file,'本人继续编辑\n')
  assert.equal(decide(confirmed).editions[0].undo?.status,'succeeded')
  assert.equal(readFileSync(file,'utf8'),'本人继续编辑\n')
})

test('新库文字成果缺一条答复不得收件，按原尝试封存后重开只能读取对应任务',gitRequired,async t=>{
  const {db,base,queue,attempt,read,proof,target,decide,delivery}=fixture(t,'text')
  for(const index of [0,1]) {
    const {run,end}=attempt(index)
    run.submitted?.()
    run.started?.()
    run.text('第 '+(index+1)+' 份独立回报')
    run.ended?.('completed')
    end()
    if(!index)assert.deepEqual(read().available,[])
  }
  assert.deepEqual(read().available,['collect'])
  const collect={...target(),op:'collect' as const,requestId:randomUUID(),stamp:read().stamp}
  assert.equal(decide(collect).editions[0].parts?.length,2)
  assert.ok(!nativeDeliveryCommand.safeParse({...collect,command:'外部命令'}).success)
  const submit={...proof(),op:'submit' as const}
  assert.ok(delivery.handle({...submit,scopeId:randomUUID()}).error)
  assert.equal(decide(submit).editions[0].stage,'pending')
  const accept={...proof(),op:'accept' as const}
  await queue.close()
  db.close()
  const reopened=openDelivery(base)
  try {
    const service=new NativeDelivery(reopened,()=>{})
    assert.ok(service.handle(accept).error)
    const page=service.handle({...target(),op:'read',requestId:randomUUID()}).view!
    assert.equal(page.editions[0].stage,'pending')
    const result=service.handle({...accept,stamp:page.stamp})
    assert.equal(result.view?.editions[0].stage,'accepted')
  } finally {reopened.close()}
})

test('原件或同目录其他文件变化后，旧版按钮、撤销预览和已取得的测试结果都不能继续使用',gitRequired,async t=>{
  const {delivery,develop,read,proof,decide,root,file}=fixture(t,'develop')
  await develop(doubled)
  const permit=decide({...proof(),op:'prepareUndo'}).undo!
  const earlier=proof()
  writeFileSync(join(root.path,'其他.mjs'),'export const other = 1;\n')
  assert.ok(delivery.handle({...earlier,op:'undo',ticket:permit.ticket}).error)
  assert.ok(delivery.handle({...earlier,op:'submit'}).error)
  assert.equal(readFileSync(file,'utf8'),doubled)
  assert.equal(read().editions[0].stage,'stale')
})

test('本人拒绝修改后不写盘、不询问下一步、不保留可执行的旧许可',gitRequired,async t=>{
  const {develop,read,file}=fixture(t,'develop')
  let asked=0
  await assert.rejects(develop(doubled,async()=>{asked++;return '拒绝'}),/未许可写入/)
  assert.equal(asked,1)
  assert.equal(readFileSync(file,'utf8'),initial)
  const view=read()
  assert.equal(view.editions[0].stage,'rejected')
  assert.equal(view.editions[0].approvedAt,undefined)
  assert.deepEqual(view.available,[])
})

test('审批等待期间即便点了同意，用户先行更改也不会被旧补丁覆盖',gitRequired,async t=>{
  const {develop,read,file}=fixture(t,'develop')
  const edit='用户先行修改\n'
  await assert.rejects(develop(doubled,async()=>{
    writeFileSync(file,edit)
    return '允许一次'
  }),/已失效/)
  assert.equal(readFileSync(file,'utf8'),edit)
  assert.equal(read().editions[0].writtenAt,undefined)
})

test('用户断言未通过保留真实非零退出码，不得提交或把文字解释改作通过',gitRequired,async t=>{
  const {develop,read,delivery,proof}=fixture(t,'develop')
  await assert.rejects(develop('export const twice = n => n * 4;\n'),/没有通过/)
  const view=read()
  assert.equal(view.editions[0].checks?.status,'failed')
  assert.ok(view.editions[0].checks?.exitCode)
  assert.deepEqual(view.available,['prepareUndo'])
  assert.ok(delivery.handle({...proof(),op:'submit'}).error)
})

test('没有实际复核依据时即使得到肯定首行也不可验收',gitRequired,async t=>{
  const {develop,review,read,delivery,proof}=fixture(t)
  await develop(doubled)
  await assert.rejects(review('[PASS]'),/独立复核未通过/)
  assert.equal(read().editions[0].review?.text,'[PASS]')
  assert.equal(read().editions[0].stage,'rejected')
  assert.ok(delivery.handle({...proof(),op:'submit'}).error)
})

test('重新授权、变更客户端和撤销前原件变动均使旧票失效，不按相同名称继续',gitRequired,async t=>{
  const {db,develop,read,decide,delivery,proof,target,file,steps}=fixture(t,'develop')
  await develop(doubled)
  const original=proof()
  const permit=decide({...original,op:'prepareUndo'}).undo!
  const undo={...proof(),op:'undo' as const,ticket:permit.ticket}
  assert.ok(delivery.handle(undo,()=>false).error)
  writeFileSync(file,'另一版原件\n')
  assert.ok(delivery.handle(undo).error)
  assert.equal(readFileSync(file,'utf8'),'另一版原件\n')
  assert.equal(read().editions[0].stage,'stale')
  // 旧账号同名复任不应看到旧正文。只改变本例授权版本，检查原请求不会获准也不会泄漏材料。
  db.prepare('UPDATE org_posts SET permission=permission+1 WHERE scope=? AND id=?').run(target().scopeId,steps[0].postId)
  const denied=delivery.handle({...target(),requestId:randomUUID(),op:'read'})
  assert.ok(denied.error)
  assert.equal(denied.view,undefined)
})

test('撤销发布前先行编辑、移开原件后撤权，两条失败路径都不覆盖本人材料',t=>{
  const parent=realpathSync.native(tmpdir()),base=mkdtempSync(join(parent,'bandi-undo-'))
  const id=directory(base).identity,file=join(base,'example.mjs')
  t.after(()=>{
    assert.equal(dirname(base),parent)
    assert.equal(directory(base).identity,id)
    releaseGitSample(base)
  })
  writeFileSync(file,doubled,{flag:'wx'})
  const issued=inspect(file)
  writeFileSync(file,'另一份内容\n')
  assert.throws(()=>restoreApprovedText(issued,initial,()=>{},randomUUID()),/SOURCE_CHANGED/)
  assert.equal(readFileSync(file,'utf8'),'另一份内容\n')
  let checks=0
  // 第三次检查在原件刚移入受保护目录后，模拟窗口已经失去归属。不得把此时的空位当作新文件许可。
  assert.throws(()=>restoreApprovedText(inspect(file),initial,()=>{
    if(++checks===3) {
      assert.equal(existsSync(file),false)
      throw Error('SOURCE_CHANGED')
    }
  },randomUUID()),/SOURCE_CHANGED/)
  assert.equal(checks,3)
  assert.equal(readFileSync(file,'utf8'),'另一份内容\n')
})

test('一次审批最长五分钟，时间回拨或授权短暂失效不能恢复旧许可',t=>{
  const start=Date.now()
  t.mock.timers.enable({apis:['Date'],now:start})
  const expires=liveApproval(()=>{})
  assert.equal(expires(),true)
  t.mock.timers.setTime(start+300000)
  assert.equal(expires(),false)
  t.mock.timers.setTime(start)
  assert.equal(expires(),false)
  let valid=true
  const permission=liveApproval(()=>{if(!valid)throw Error('SCOPE_DENIED')})
  assert.equal(permission(),true)
  valid=false
  assert.equal(permission(),false)
  valid=true
  assert.equal(permission(),false)
})

test('数值断言去重并限制纯四则运算，不能经表达式、路径或用户命令取得其他权限',()=>{
  const request={root:tmpdir(),path:'price.mjs',text:'export const price=(x)=> (x + 5) / 2;',question:'price(3)=4，price(3)=4'}
  const check=prepareDeliveryCheck(request)
  assert.match(check.description,/断言 1 项/)
  for(const expression of ['x.x','(x)(4)','x + x()','x + 1 // x','x + 1; import x','x + 1 /* */','x+1; process.exit()'])
    assert.throws(()=>prepareDeliveryCheck({...request,text:'export const price=x=>'+expression+';'}))
  assert.throws(()=>prepareDeliveryCheck({...request,question:'other(2)=1'}))
  assert.throws(()=>prepareDeliveryCheck({...request,root:dirname(process.execPath)}),/SOURCE_CHANGED/)
})

test('无断言 JS 只解析语法，其他文本不执行项目指令，参数被调换不得启动',async()=>{
  for(const text of ['throw Error("禁止真正运行");','普通资料','<<<<<<< 未解决']) {
    const code=text.startsWith('throw')
    const request={root:tmpdir(),path:code?'logic.js':'资料.md',text,question:'仅做有限检查'}
    const check=prepareDeliveryCheck(request),signal=new AbortController().signal
    const result:DeliveryTest={status:'allowed',command:check.command,input:check.input,
      description:check.description,requestedAt:new Date().toISOString()}
    await assert.rejects(runDeliveryCheck(request,check,{...result,input:text+'其他'},signal),/SOURCE_CHANGED/)
    await runDeliveryCheck(request,check,result,signal)
    assert.equal(result.status,text.startsWith('<')?'failed':'passed')
    assert.match(check.description,/未执行/)
  }
})
