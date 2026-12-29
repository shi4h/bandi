import assert from 'node:assert/strict'
import {listenDesk,relayReview} from './project-channel.mjs'
import {bindOriginals} from './w20-project-originals.mjs'

// 保留桌面首启入口供现有控制器与回归使用。独立交付的后态专用入口不从这里签发。
export {bindOriginals}

/** 有效的首启确认后才把题号送入服务。预留、核权和回报均受本次尝试号限制，断开直接留待核实。 */
async function proposal({control,host,check,caseId}) {
  check()
  host.write({case:caseId,login:false,delivery:true,manualDelivery:true})
  const reserved=await host.read()
  assert.deepEqual(Object.keys(reserved),['reserved'])
  const attemptId=reserved.reserved
  assert.match(attemptId,/^[a-f0-9-]{36}$/)
  control.write(reserved)
  // 原生客户端核准后仍需在同一任务获取本次外发许可。禁止上级直接跳到最终提议。
  const permit=await control.read()
  assert.deepEqual(permit,{case:caseId,attemptId,links:permit.links})
  check()
  host.write(permit)
  assert.deepEqual(await host.read(),{permitted:true})
  check()
  control.write({permitted:true})
  let frames=0,bytes=0
  for(;;){
    const row=await control.read()
    assert.ok(row.case===caseId&&row.attemptId===attemptId)
    if(!Object.hasOwn(row,'progress')){
      assert.ok(frames>0&&row.answer)
      assert.deepEqual(row,{...permit,answer:row.answer})
      check()
      host.write(row)
      break
    }
    // 进度不含正文。相邻顺序、累计字节、尝试与仍在跟踪必须同时成立，不能把停止变成继续。
    const {progress}=row
    assert.deepEqual(row,{case:caseId,attemptId,progress:{seq:++frames,bytes:progress.bytes}})
    assert.ok(frames<=32&&Number.isSafeInteger(progress.bytes)&&progress.bytes>bytes)
    bytes=progress.bytes
    host.write(row)
    const ack=await host.read()
    assert.deepEqual(ack,{seq:frames,tracking:true})
    control.write(ack)
  }
  assert.deepEqual(await host.read(),{offered:true})
  return {frames,bytes}
}

/** 等原服务核实写测决定。本人拒绝或明确测试失败均结束本次交接，不得放出补样或复核权限。 */
async function decision({host,control,files,current,settle}) {
  const outcome=await host.read(2048,105000)
  if(outcome.settled==='failed'){
    assert.deepEqual(outcome,{settled:'failed'})
    current()
    files.check(true)
    return outcome
  }
  if(outcome.settled==='stopped'){
    assert.deepEqual(outcome,{settled:'stopped'})
    return outcome
  }
  assert.deepEqual(outcome,{settled:'done'})
  settle(true)
  const unused={...outcome,review:'unused'}
  // 等待时间只针对本人是否补样。服务原有审批、交接和复核时限仍独立生效。
  const first=await host.read(2048,0,true)
  if(first===null)return unused
  assert.deepEqual(first,{example:true})
  current()
  files.provide()
  host.write({provided:true})
  const next=await host.read(4096,0,true)
  if(next===null)return unused
  assert.deepEqual(Object.keys(next),['review'])
  current()
  files.check(true)
  // 两次挑战和一次正式复核都必须重查原服务，任何其他聊天、个人资料、任职或任务都没有此权限。
  const review=await relayReview(control,host,next.review)
  return {...outcome,review}
}

/** 只为已在本进程新建的个人工作区绑定一次项目连接。调用方在启动前监听，在原工作区登记完成后才进行握手。 */
export async function openProject(scope) {
  const files=bindOriginals(scope)
  const pipe=await listenDesk(scope.env.BANDI_PROJECT_CHANNEL)
  let used=false,notify,settle
  const confirmed=new Promise(resolve=>{settle=resolve})
  // 对外只提供已落地的提议通知，脚本及本人均不能据此替业务服务结算或批准写测。
  const offered=new Promise(resolve=>{notify=resolve})
  /** 等本机已安装服务和本批登记双向确认后开启单次入口。未手动开始就关窗按未使用处理，不创建模型会话。 */
  async function run(control,build) {
    assert.ok(!used&&/^[a-f0-9]{64}$/.test(build))
    used=true
    const seal=scope.deskIdentity()
    const current=()=>assert.ok(scope.deskIdentity()===seal)
    const host=await pipe.connected
    assert.deepEqual(await host.read(),{hello:pipe.nonce})
    files.check()
    current()
    host.write({desk:pipe.nonce})
    assert.deepEqual(await host.read(),{ready:true})
    const start=await host.read(2048,0,true)
    if(start===null)return {unused:true}
    assert.deepEqual(start,{begin:true})
    current()
    files.check()
    control.write({begin:true,build})
    const frame=await control.read()
    assert.deepEqual(Object.keys(frame),['case'])
    assert.match(frame.case,/^W17-[0-9a-f]{16}$/)
    // 题号只在原任务原尝试内流转。即使父进程仍在，重开或再次调用也没有第二张通行凭据。
    const check=()=>{current();files.check()}
    const receipt=await proposal({control,host,check,caseId:frame.case})
    notify(frame.case)
    try {
      const result=await decision({host,control,files,current,settle})
      return {...receipt,...result}
    } finally {settle(false)}
  }
  // 只读通知没有驱动结算的能力。服务拒绝、提前断开或关闭都不允许改报开发已完成。
  return {run,offered,confirmed:async()=>assert.equal(await confirmed,true),close:pipe.close}
}
