import assert from 'node:assert/strict'
import {lstatSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {fileURLToPath} from 'node:url'
import {button} from './home-check.mjs'
import {attach} from './auth-window.mjs'
import {calls} from './auth-proof.mjs'
import {reviewPanel,reviewShot} from './review-window.mjs'
import {ledger} from './review-proof.mjs'
import {finishFiles} from './file-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'
import {beforeReviewDrift} from './project-delivery-window.mjs'
import {bind} from './w20-qualification.mjs'
import {beginDesk} from './w20-desk-exercise.mjs'
import {snapshots} from './w20-ownership.mjs'
import {ownershipState} from './w20-ownership-state.mjs'
import {driftChannel} from './w20-review-drift-channel.mjs'
import {driftState} from './w20-review-drift-state.mjs'
import {driftFiles} from './w20-review-drift-files.mjs'
import {driftDelivery,reviewDriftShots} from './w20-review-drift-proof.mjs'

/** 四次只读采样均固定到同一实装库。只有首帧、原生候选和原服务签收之间的状态差异允许进入本反例。 */
async function sample(work,ui,stale){
  work.guard(ui)
  const {profile,database}=ui,review=work.packet.review
  const current=await ui.app.evaluate(driftState,{profile,database,review,stale})
  // 需与原归属观察器在首帧实际见到的预留完全吻合。冷启后的待核实占用不得产生新尝试或事件。
  assert.ok(same(work.active.attempts,current.attempts),'DRIFT_ATTEMPT')
  if(work.before){
    const {unknown, current:state,...fixed}=current
    const {unknown:prior,current:stamp,...baseline}=work.before
    assert.ok(prior===0&&unknown===Number(stale)&&same(fixed,baseline),'DRIFT_ORIGINAL')
    if(!stale)assert.ok(state===stamp,'DRIFT_BEFORE')
  }
  work.guard(ui)
  return current
}

/** 绑定普通工作区、真实提议和独立复核。只在收到原服务的申请和原生答复后才允许触碰本轮后端约定。 */
function observe(first,work,control){
  const compare=snapshots(),{profile,database}=first
  return driftChannel(control,async(stage,packet)=>{
    work.guard(first)
    if(stage==='candidate'){
      // 原服务仍在等待本次预留，源、意见和测试均与正文首帧一致。改完直接交给原管道，不再发送核权探针。
      assert.ok(packet===work.packet&&work.before&&work.output,'DRIFT_EARLY')
      await sample(work,first,false)
      work.files.edit()
      return
    }
    const actual=await first.app.evaluate(ownershipState,{profile,database,stage,...packet})
    compare(stage,actual)
    work.guard(first)
    if(stage==='active'){
      assert.ok(work.output&&!work.before,'DRIFT_STAGE')
      work.files.active()
      work.packet=packet
      work.active=actual
      work.before=await sample(work,first,false)
    }
  })
}

/** 仅原版截图目录有权接收脱敏图片。前置三图由普通交付驱动保存，错误、重读及冷启各一次。 */
async function photograph(ui,work,index){
  work.guard(ui)
  const name=reviewDriftShots[index],path=join(work.output,name)
  assert.ok(!lstatSync(path,{throwIfNoEntry:false}),'DRIFT_IMAGE_EXISTS')
  await reviewShot(ui,work.output,name.slice(0,-'-1280.png'.length))
  checkImage(path,1280)
  work.guard(ui)
}

/** 任务服务的可见占用也须与只读账本一致。只用公开的列表查询，禁止发送核实、恢复、重试或人为结算命令。 */
async function queue(page,target){
  const result=await page.evaluate(async({scopeId,taskId})=>{
    const requestId=crypto.randomUUID()
    const reply=await window.organization({op:'queue',requestId,command:{kind:'list'}})
    if(reply?.requestId!==requestId||reply.error||!reply.queue)throw Error('DRIFT_QUEUE')
    const {capacity,occupied,groups,simulated}=reply.queue.view
    if(groups.length!==1||groups[0].scopeId!==scopeId||groups[0].taskId!==taskId)throw Error('DRIFT_GROUP')
    // 原服务只有预留，没有确认启动时刻，不能把模型已答复直接当作应用已核实启动。
    const [{rows,status,budget:{limit,used,held}}]=groups
    const reviewers=rows.filter(row=>row.engine==='Antigravity')
    return {capacity,occupied,simulated,status,limit,used,held,
      agents:reviewers.map(row=>[row.status,row.attempts,row.signals.length])}
  },target)
  assert.deepEqual(result,{capacity:1,occupied:1,simulated:false,status:'待核实',limit:3,used:2,held:1,
    agents:[['待核实',0,0]]})
}

/** 旧版两项均失效，但此前 01 的本机核对时间及两项原测试观察仍可追溯。失效后不能再领取或签收。 */
async function staleView(p){
  await p.state(2,'stale')
  assert.deepEqual(await p.dialog.locator('footer button').allTextContents(),['返回任务','重新核对'])
  await p.absent('允许两次验证和一次复核','交给 Antigravity 复核','模拟独立复核','重新取证','运行本版测试',
    '核对意见 01','核对意见 02','提交本版验收','验收此版本','退回修改')
  const notice=p.dialog.locator('header .deliveryNotice')
  assert.equal(await notice.innerText(),'原件或基线已变化。旧回执只对应原版，继续核对需新建隔离试验。')
  // 签收前即发生变化，不能显示“已通过”的独立复核收件。两张旧测试回执与新结论分开核对。
  assert.equal(await p.body.getByText('Antigravity 独立复核 · 通过',{exact:true}).count(),0)
  assert.deepEqual(await p.body.locator('.deliveryCheck .mute').allTextContents(),['字段顺序正确','房间列保留空值，电话仍在第三列'])
  assert.deepEqual(await p.body.locator('.deliveryCheck .deliveryGood').allTextContents(),['通过','通过'])
  const issues=p.body.locator('.opinions details')
  assert.deepEqual(await issues.locator('summary').allTextContents(),
    ['意见 01　核对电话与房间列顺序 · 已失效','意见 02　补充房间号为空的测试 · 已失效'])
  assert.deepEqual(await issues.locator('.mute').allTextContents(),Array(2).fill('对应依据　旧依据已失效，仅保留此前记录'))
  assert.equal(await issues.nth(0).locator('p.small').count(),1)
  assert.equal(await issues.nth(1).locator('p.small').count(),0)
  await issues.nth(1).locator('summary').scrollIntoViewIfNeeded()
}

/** 核对实际首版原审批、二版补测和全部事件，不能仅凭失效标签或操作数排除部分签收。 */
async function recorded(ui){
  const {导出:task}=await ledger(ui)
  const [a,b]=task.版本
  assert.deepEqual([task.分工版,task.尝试总数,task.复核次数,task.未结束,task.版本.length],[1,3,1,1,2])
  assert.deepEqual(task.决定.map(item=>item.动作),['准备','退回','准备','核对01','测试'])
  // 首版退回而未审核，二版未签收。先前逐条核对的唯一 01 只能以历史记录保留。
  assert.deepEqual([a.版,a.阶段,a.测试项,a.原操作?.原写入回执及后态一致,a.复核,a.提交],[1,'已退回',1,true,null,null])
  assert.deepEqual([b.版,b.阶段,b.测试项,b.测试来源,b.尝试绑定,b.意见核对,b.复核,b.复核回执,b.提交,b.决定],
    [2,'旧依据失效',2,'本机内存用例',true,['01'],null,null,null,null])
  assert.ok(a.决定&&a.决定<=b.取证&&b.测试,'DRIFT_TIMES')
  assert.deepEqual(calls(ui),{写入:1,命令启动:1,命令正常退出:1})
  return task
}

/** 首次交付前改变磁盘，宿主须返回未知。自动刷新早到时按原窗的更新警告继续手动重读，不能把告警本身当成签收。 */
async function interrupted(ui,work,p){
  const alert=p.dialog.getByRole('alert').first()
  await alert.waitFor()
  assert.ok(['尚未核实本次结果，请重新核对记录，不要重复提交。','交付记录已更新。请重新核对后再决定。'].includes(await alert.innerText()),'DRIFT_WARNING')
  await p.absent('核对意见 02','提交本版验收','验收此版本','允许两次验证和一次复核')
  await photograph(ui,work,3)
  // 重新核对只重读当前任务。原服务保留一份未知的复核占用，不能以失败为由退款或重派。
  await p.step('重新核对',2,'stale')
  await staleView(p)
  await photograph(ui,work,4)
  await p.close()
  await queue(ui.page,work.active.target)
  work.after=await sample(work,ui,true)
  work.task=await recorded(ui)
  work.files.check()
}

/** 首启只走普通工作区新建分工和两次独立审批，不允许通过专用演练回包、缓存密钥或已有登记进入。 */
async function initial(launch,control,work){
  const raw=await launch({mode:'desk',runtime:process.env.BANDI_CODEX_RUNTIME,deskProject:true})
  const monitor=watchMainWindow(raw)
  try{
    assert.ok(raw.project&&raw.projectDelivery&&raw.git&&raw.acceptance==='desk','DRIFT_DESK')
    const base=bind(raw,tmpdir(),false)
    work.build=raw.build
    work.guard=ui=>{base(ui);assert.ok(!lstatSync(join(ui.profile,'meter.jsonl'),{throwIfNoEntry:false}),'DRIFT_EXTRA')}
    work.files=driftFiles(raw)
    const channel=observe(raw,work,control)
    const {ui,output,session,evidence}=await beginDesk({initial:raw,control:channel})
    const start=ui.files.length,guard=work.guard,protect=bind(raw,output,false)
    work.output=output
    work.guard=current=>{guard(current);protect(current)}
    // 整个验收只准同一真实主窗。收到确认后的唯一终态和在途原身份须完整对应。
    const original=()=>{
      work.guard(ui)
      assert.ok(monitor.check()===0&&!raw.errors.length&&!ui.errors.length,'DRIFT_WINDOW')
    }
    const review=async()=>assert.ok(channel.terminal(await session)===work.packet,'DRIFT_ORIGIN')
    const context=await beforeReviewDrift({ui,output,review,original})
    const {target}=work.active
    assert.ok(['scopeId','taskId','version'].every(key=>context.target[key]===target[key]),'DRIFT_TARGET')
    await interrupted(ui,work,context.p)
    original()
    work.images=ui.files.slice(start)
    assert.deepEqual(work.images,reviewDriftShots.slice(0,5))
    return {result:await session,evidence,calls:calls(ui)}
  }finally{
    monitor.end()
    raw.project?.close()
    await finishFiles(raw)
    confirmTrialExit(raw.child)
  }
}

/** 第二次只打开原项目。不给运行配置或项目通道，前后分别复算原任务与预留，旧答复不能经重启恢复签收资格。 */
async function cold(launch,work){
  const raw=await launch({mode:'desk',runtime:'{}'}),monitor=watchMainWindow(raw)
  try{
    assert.ok(!raw.project&&!raw.projectDelivery&&raw.build===work.build&&raw.acceptance==='desk','DRIFT_COLD')
    work.guard(raw)
    work.files.check()
    const ui=await attach(raw,1280),{page}=ui,{target}=work.active
    // 先查原未知态仍在，再从同一工作区的实际项目入口重读二版，禁止注入任务选择或替代回执。
    assert.ok(same(await sample(work,ui,true),work.after),'DRIFT_REOPEN')
    const project=button(page.getByRole('navigation',{name:'工作空间',exact:true}),'导出服务')
    await project.waitFor()
    assert.ok(await project.getAttribute('data-scope-id')===target.scopeId,'DRIFT_PROJECT')
    await project.click()
    const p=reviewPanel(page,target)
    await p.open(2,'stale')
    await staleView(p)
    await photograph(ui,work,5)
    await p.close()
    await queue(page,target)
    // 冷启前后不增加核实、测试、复核或验收。原本机账本、物理后态及原三项尝试均须独立一致。
    assert.ok(same(await recorded(ui),work.task)&&same(await sample(work,ui,true),work.after),'DRIFT_REPLAY')
    work.files.check()
    assert.ok(!raw.errors.length&&!ui.errors.length&&monitor.check()===0,'DRIFT_COLD_WINDOW')
    work.images.push(...ui.files)
  }finally{
    monitor.end()
    await finishFiles(raw)
    confirmTrialExit(raw.child)
  }
}

/** 唯一实装反例。一次新库，两次真实启动。两次挑战及一次复核均由原适配器完成，只修改本批服务约定一次。 */
export async function reviewDrift({launch,control,stage}){
  const root=tmpdir(),runtime=process.env.BANDI_CODEX_RUNTIME
  assert.ok(stage==='installed'&&process.env.BANDI_WIN_ACCEPTANCE===stage&&process.env.BANDI_W20_CANDIDATE==='1'&&
    control&&runtime&&runtime!=='{}','DRIFT_MODE')
  assert.ok(dirname(root)===fileURLToPath(new URL('../release',import.meta.url))&&
    /^bandi-w20-[a-z0-9_]{8}$/.test(basename(root))&&realpathSync.native(root)===root,'DRIFT_ROOT')
  for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(root,name),{throwIfNoEntry:false}),'DRIFT_USED')
  const work={}
  const {result,evidence,calls:count}=await initial(launch,control,work)
  await cold(launch,work)
  const {task,after,images}=work,[a,b]=task.版本
  // 当批只有原审批和六张完整脱敏交付图。签收前丢失的肯定结果不能作为可提交的旧复核证明。
  for(const name of reviewDriftShots)checkImage(join(work.output,name),1280)
  const delivered={宽度:1280,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:task.分工版,...count,
    用户备注保留:true,服务约定未变:false,用户修改保留:true,虚构用例单独新增:true,
    首版:{阶段:a.阶段,测试项:a.测试项,原回执一致:a.原操作.原写入回执及后态一致,独立复核:!!a.复核,已提交:!!a.提交},
    二版:{阶段:b.阶段,测试项:b.测试项,意见核对:b.意见核对,复核尝试:task.复核次数,复核回执:Number(!!b.复核),
      已提交:!!b.提交,已验收:!!b.决定,核对意见均失效:true},计量:after.meter,截图:images}
  const drift={开发在途绑定:true,复核正文在途绑定:true,原肯定候选同源:true,首次交付前等长改动:1,正式回包转交:1,
    服务结果:result.review,本机尝试待核实:after.unknown,同库冷启:1,冷启新增尝试:0,冷启新增投递:0,额外窗口:0}
  driftDelivery(delivered,drift)
  const report={evidence,settled:result.settled,delivered}
  safeJson({report,drift})
  return {...result,report,drift}
}
