import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {checkProjectFiles} from './project-window.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'
import {drift,pending,reject,undo} from './w20-delivery-approval.mjs'
import {interrupt,recover,retained} from './w20-delivery-recovery.mjs'
import {offlineRuntime} from './w20-roles.mjs'

const previews=['w20-preflight-accept','w20-preflight-changed','w20-preflight-stale']
const actions=['w20-deny-write','w20-deny-command','w20-undo','w20-drift','w20-recovery','w20-queue','w20-dependency',...previews]

/** 仅限 W20 候选的本机离线参数。真实问答运行时、外部工作台和普通角色不得借此驱动生成提议。 */
function offline(mode,runtime) {
  assert.ok(actions.includes(mode)&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(['stage','installed'].includes(process.env.BANDI_WIN_ACCEPTANCE))
  if(previews.includes(mode))assert.equal(process.env.BANDI_WIN_ACCEPTANCE,'stage')
  assert.ok(offlineRuntime(runtime),'仅允许本次离线项目样本')
}

/** 复用工作台的按钮与单次预留协议，仅由本机生成随机合成关联。无引擎进程，无外发，也不冒充实传。 */
async function proposal(ui,pipe,id,manualDelivery) {
  const host=await pipe.connected
  assert.deepEqual(await host.read(),{hello:pipe.nonce})
  const dialog=ui.page.getByRole('dialog',{name:'虚构项目核对'})
  await button(ui.page,'核对虚构项目').click()
  await button(dialog,'仅发送本题').click()
  // 先由服务确认本人须操作的入口确实被本脚本点过，随后才允许登记本轮合成提议标识。
  assert.deepEqual(await host.read(),{begin:true})
  host.write({case:id,login:false,delivery:true,...manualDelivery?{manualDelivery:true}:{}})
  const {reserved}=await host.read()
  assert.match(reserved,/^[0-9a-f-]{36}$/)
  const stamp=()=>randomBytes(32).toString('hex')
  const proof={case:id,attemptId:reserved,links:{thread:stamp(),turn:stamp(),installation:stamp()}}
  host.write(proof)
  assert.deepEqual(await host.read(),{permitted:true})
  // 单帧数字进度和固定表头仅复用离线演练的边界。不得将这个数当成原生流量、用量或实传延迟。
  host.write({case:id,attemptId:reserved,progress:{seq:1,bytes:100}})
  assert.deepEqual(await host.read(),{seq:1,tracking:true})
  host.write({...proof,answer:{case:id,columns:['姓名','房间','电话'],test:'columns'}})
  assert.deepEqual(await host.read(),{offered:true})
  return {host,attempt:reserved}
}

/** 新建并检查本次单窗审批。仅角色 cut1 至 cut3 负责中断，普通拒绝和反向许可不触发故障。 */
async function authorize(ui,options) {
  const {mode,pipe,id,role,output,runtime}=options
  const {host,attempt}=await proposal(ui,pipe,id,previews.includes(mode))
  if(previews.includes(mode)){
    assert.equal(role,'cut0')
    const {preflight}=await import('./w20-delivery-preflight.mjs')
    return {result:await preflight({ui,host,output,runtime,mode})}
  }
  const stage=await pending(ui)
  if(mode==='w20-recovery'){
    const previous=await interrupt(ui,stage,role)
    return {reopen:{role,output,previous,attempt}}
  }
  if(mode==='w20-deny-write'||mode==='w20-deny-command')
    return {result:await reject(ui,host,stage,mode==='w20-deny-write')}
  // 撤销和重审会产生不同于正常交付的操作链，服务必须拒绝结算。仅关本端管道会在对端尚未处理断管时误读仍在运行。
  assert.ok(mode==='w20-undo'||mode==='w20-drift')
  const report=mode==='w20-undo'?await undo(ui,stage):await drift(ui,output,stage)
  // 原协议在原件或决定失效时无成功确认，先等对端关闭，再独立查原占用。任何完成、停止或超时都不得通过。
  host.write({verify:true})
  assert.equal(await host.read(2048,10000,true),null)
  pipe.close()
  assert.ok(await retained(ui,attempt))
  return {result:{...report,原回合待核实:true}}
}

/** 每次只给新库开一条随机本机管道。正常退出后才能重开原库，失败时仅清理本次管道和进程。 */
async function sample(options,role,width) {
  const {launch,listen,runtime,mode}=options
  const id='W17-'+randomBytes(8).toString('hex')
  const output=join(tmpdir(),'evidence-'+id)
  mkdirSync(output)
  const pipe=await listen()
  let first,ui,watch,run
  try{
    first=await launch({mode:role,channel:pipe.project,runtime})
    watch=watchMainWindow(first)
    ui=await attach(first,width)
    checkProjectFiles(ui,output,true)
    // 任何审批前必须通过本批根、双仓、安装原件、单窗和离线角色检查。
    run=await authorize(ui,{mode,pipe,id,role,output,runtime})
    watch.check()
    assert.deepEqual([...first.errors,...ui.errors],[])
  }finally{
    watch?.end()
    pipe.close()
    if(first)await finishFiles(first)
  }
  confirmTrialExit(first.child)
  return run.reopen?recover(ui,run.reopen):run.result
}

/** 由当前候选启动器传入固定场景和离线运行位置。返回仅含原窗状态、动作计数和固定来源的脱敏记录。 */
export async function localProject({mode,launch,listen,runtime}) {
  offline(mode,runtime)
  if(mode==='w20-queue'||mode==='w20-dependency'){
    // 通用模拟队列不挂接提议管道，不能向开发授权模式提交模拟回执。
    const {queue,dependency}=await import('./w20-delivery-queue.mjs')
    const execute=mode==='w20-queue'?queue:dependency
    return {操作:'脚本代点',来源:'本机模拟队列',外发:0,结果:await execute(launch)}
  }
  const options={mode,launch,listen,runtime}
  const start={操作:'脚本代点',来源:previews.includes(mode)?'本机合成提议及合成意见，仅安装前排练':'本机合成提议',外发:0}
  if(mode!=='w20-recovery')return {...start,结果:await sample(options,'cut0',1280)}
  // 依次完成三次独立故障，不把一次重开的状态当作另一个时点的证据。
  const reports=[]
  for(const [role,width] of [['cut1',1440],['cut2',1280],['cut3',1024]])
    reports.push(await sample(options,role,width))
  return {...start,结果:reports}
}
