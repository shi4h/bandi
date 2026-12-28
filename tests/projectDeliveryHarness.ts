import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import type {TestContext} from 'node:test'
import {projectReturn as deliveryReason} from '../shared/review'
import {reviewRoute} from '../desktop/providers/project'
import {ProviderInstances,type ReviewPort} from '../desktop/providers/registry'
import type {DatabaseSync} from 'node:sqlite'
import type {ReviewTarget} from '../shared/review'
import {observeProjectHandoff} from '../desktop/projectDelivery'
import {exportExample} from '../desktop/reviewChecks'
import {exportHarness} from './reviewExportHarness'

/** 只为本次确认分工挂载内存回包。经过与专用服务相同的实例选择，不用模拟审批替代独立意见。 */
export function reviewInstance(db:DatabaseSync,target:ReviewTarget,review:ReviewPort) {
  const providers=new ProviderInstances(),{scopeId}=target
  providers.register({scopeId,engine:'Antigravity',driverKind:'fixture',instanceId:'review',
    ports:{review},available:()=>true})
  providers.select(scopeId,'review','review')
  const route=reviewRoute(db,providers,target)
  assert.ok(route)
  return {providers,route}
}

/** 只在本轮离线单测中构造允许的首行候选，供两次独立审批核对。无外部客户端，不证明任何真实引擎能力。 */
export function deliveryProposal(t:TestContext) {
  const h=exportHarness(t,'delivery'),run=h.proposal
  assert.ok(run)
  const links={thread:'a'.repeat(64),turn:'b'.repeat(64),installation:'c'.repeat(64)}
  const start={attemptId:run.attemptId,case:'W17-1234567890abcdef',links}
  // 提议通道只能提出申请。实际修改及命令必须继续由本机服务核准，不能让夹具直接写入结果。
  run.start(start)
  run.publish({...start,answer:{case:start.case,columns:['姓名','房间','电话'],test:'columns'}})
  return h
}

/** 通过原服务各批准一次，待文件和固定命令均有实际回执后结算，再准备首版。此时没有提交或复核。 */
export async function firstDelivery(t:TestContext) {
  const h=deliveryProposal(t)
  await h.approve()
  assert.equal(h.proposal!.finish(),'done')
  const first=await h.act('prepare')
  assert.deepEqual(first.available,['return'])
  return h
}

/** 经本人退回和独立补测取得二版。connect 可绑定待测专用通道，默认仅为离线对端展示本次交接入口。 */
export async function readyDelivery(t:TestContext,connect?:(h:Awaited<ReturnType<typeof firstDelivery>>)=>void) {
  const h=await firstDelivery(t)
  // 只给当前新连接登记一次查询。用例重开时不会自动重建，更不会借此生成发送许可或实际回执。
  if (connect) connect(h)
  else observeProjectHandoff(h.db,()=>true)
  await h.act('return',deliveryReason)
  writeFileSync(h.extra,exportExample,{flag:'wx'})
  const second=await h.act('prepare')
  assert.deepEqual(second.available,['test'])
  // 只运行本机两项测试。保留两窗和当前身份，交接须另由宿主凭授权核准。
  const ready=await h.act('test')
  assert.deepEqual(ready.available,['handoff'])
  return h
}
