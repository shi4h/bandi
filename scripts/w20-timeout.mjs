import assert from 'node:assert/strict'
import {lstatSync,mkdirSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {attach,locate,panel,read,shot} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button,reference,rows,sameLocation} from './home-check.mjs'
import {verifyTarget} from './project-window.mjs'
import {verifyVisit} from './w20-brief-live.mjs'
import {chooseProject} from './w20-delivery-select.mjs'
import {inspect,preserve} from './w20-pending-exit.mjs'
import {guard} from './w20-return-check.mjs'
import {offlineRuntime} from './w20-roles.mjs'
import {timeoutFacts,timeoutShots} from './w20-timeout-proof.mjs'
import {blockedIntent,loss,staleDenial,trackDeadline} from './w20-timeout-state.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

const images=timeoutShots['w20-timeout'].split(' ').map(name=>name+'.png')

/** 保留所有原审批时刻、状态和按钮，遮住任务、申请编号及目录。末图只留同一主窗侧栏，不取其他项目正文。 */
async function capture({ui,output,check},index){
  check()
  const name=images[index],path=join(output,name)
  assert.equal(ui.files.length,index)
  const style=index===4?'body *{visibility:hidden!important} nav.side,nav.side *{visibility:visible!important}':
    'dialog[open]::backdrop{background:#e7e7e8!important} dialog[open] :is(.actionHeader,.actionLocation,'+
    '.actionEvidence h4 small,.actionVersions summary,.detailCard h3 + p){visibility:hidden!important}'
  // 整窗检查保留原尺寸和操作区可见性。截图只在本轮原目录独占落盘，绝不覆盖上次结果。
  await shot(ui,output,name.slice(0,-9),ui.page,async({path:file,...params})=>{
    assert.ok(file===path)
    const data=await ui.page.screenshot({...params,style})
    check()
    writeFileSync(path,data,{flag:'wx'})
    checkImage(path,1280)
  })
}

/** 通过普通工作区逐项核对原双仓和真实单题。确认前必须有 100 秒提示，勿将其解释为批准写入或测试。 */
async function offer(work,control){
  const {ui,ui:{page,project,build},check}=work
  const track=trackDeadline({project,build,control})
  check()
  await chooseProject(page)
  await button(page,'核对虚构项目').click()
  const dialog=page.getByRole('dialog',{name:'虚构项目核对',exact:true})
  const text=await dialog.innerText()
  assert.ok(!text.includes('本机另验原列序')&&text.includes('本工作区保留本轮记录'))
  for(const word of ['小林 · Codex · 本机已选第三方中转','原表头　姓名、电话、房间','约定顺序　姓名、房间、电话',
    '不发送目录、备注和历史','原生只读，写入和测试另行决定','HTTP 明文',
    '收到提议后，请从工作总览打开原项。写入与测试分别授权，两步须在 100 秒内完成。'])assert.ok(text.includes(word))
  await capture(work,0)
  // 唯一一次发送。开始后由原服务自行计时，控制端只有原申请已落地和终止通知，没有补发或续期按钮。
  check()
  await button(dialog,'仅发送本题').click()
  work.origin=await track.received()
  await dialog.waitFor({state:'hidden'})
  const {key,ref}=await locate(ui)
  Object.assign(work,{key,ref,closed:track.closed})
}

/** 先从实际审批页的时间元素核对原十分钟有效区间，全程只保留相对时长。原回合的等待提示另行记录。 */
async function original(work,p){
  const {ui,ui:{page},key,record}=work
  await p.open()
  await verifyTarget(ui,p,false)
  work.original=await read(page,key)
  await inspect(work)
  const interval=await p.evidence.locator('.actionTimes time').evaluateAll(times=>{
    if(times.length!==2||times.some(node=>!node.innerText.trim()||!node.getClientRects().length))return null
    return Date.parse(times[1].dateTime)-Date.parse(times[0].dateTime)
  })
  assert.equal(interval,600000)
  record.原申请有效毫秒=interval
  // 第五候选必须在实际待批面板内说明两层时限，不能用发送前卡片或侧栏的数字替代。
  const notice=p.dialog.locator('.actionNotice')
  assert.ok(await notice.isVisible()&&(await notice.innerText()).includes('收到提议后，写入和测试共用 100 秒。单项申请的有效期不会延长等待'))
  record.原页提示秒=100
  await capture(work,1)
  // 只送原审批协议不支持的操作名，不转向项目控制器、文件执行器或任何外部接口。逐个核对原页和账本。
  for(const [op,label] of [['send','外发意图'],['execute','直接执行意图']]){
    record[label]=await blockedIntent(page,key,op)
    assert.ok(equal(await read(page,key),work.original))
    await inspect(work)
  }
}

/** 不关闭审批页，不修改时钟，不靠调用业务读接口催过期。先记录原服务失联、未决明细及旧页面真实可操作外观。 */
async function observe(work,p){
  const {ui:{page},record}=work
  record.跟踪毫秒=await work.closed
  assert.ok(record.跟踪毫秒>=100000&&record.跟踪毫秒<105000)
  const status=page.locator('nav.side .projectRun')
  // 原生弹窗处于顶层，侧栏此时只能用 DOM 核实更新，后续还要在关闭面板后验可见状态。
  await status.locator('b').filter({hasText:'提议待核实'}).waitFor({state:'attached'})
  const before=await loss(work)
  record.失联毫秒=before.loss
  record.重读前申请=before.expired?'已失效':'待授权'
  const value=await p.evidence.getAttribute('data-action-state')
  assert.ok(value==='pending'||value==='expired')
  // 旧面板若还保留批准入口，原样记录，不点击它。未决出现后才凭原申请主动查询，不能误报为已自动撤下。
  const allow=button(p.dialog,'仅允许本次')
  if(value==='pending'){
    assert.ok(await allow.isVisible())
    record.静置面板=await allow.isEnabled()?'仍可点允许':'待批已锁定'
  }else{
    assert.equal(await allow.count(),0)
    record.静置面板='已失效'
  }
  await capture(work,2)
}

/** 仅在同一业务窗口重读，让原服务重新检查步骤资格。旧拒绝意图须按原号失效，既没有审批决定也没有执行效果。 */
async function invalidated(work,p){
  const {ui,ui:{page},key,record,original}=work
  // 旧面板可能没有收到失联通知。先保存静置状态，再在原步骤关闭并重开核对卡，避免把脚本读账误认成页面刷新。
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  await p.open('write','expired')
  const current=await read(page,key)
  verifyVisit(original,current)
  const row=await loss(work,true)
  record.失效毫秒=row.end
  await p.state('write','expired')
  await p.evidence.getByText('步骤或授权已变化，请重新核对。',{exact:true}).waitFor()
  assert.deepEqual(await p.dialog.locator('footer button').allTextContents(),['返回任务'])
  await verifyTarget(ui,p,false)
  await capture(work,3)
  // 确认过期后也不发送 allow:true。服务必须明确拒绝过时的拒绝意图，既不能答复成功也不能以断开代替。
  record.旧拒绝意图=await staleDenial(page,{key,original,current,expired:row.expired})
  assert.ok(equal(current,await read(page,key)))
  await loss(work,true)
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
}

/** 侧栏待核实与旧总览撤下分别核对。仍可点进的目标只能是原队列未决项，不能据此重发、重批或打开新任务。 */
async function history(work){
  const {ui:{page},ref,key}=work
  const status=page.getByRole('region',{name:'虚构项目提议',exact:true})
  await status.getByText('提议待核实',{exact:true}).waitFor()
  await status.getByText('未重发，远端可能仍在执行。',{exact:true}).waitFor()
  assert.equal(await status.locator('button').count(),0)
  await capture(work,4)
  // 总览读取按原申请印记，另核唯一仍有效的原占用。当前页面来回切换不能制造新的申请。
  await button(page.getByRole('toolbar',{name:'快捷导轨',exact:true}),'快捷进入总览').click()
  await sameLocation(page,ref,'expired')
  const {item,target}=await sameLocation(page,await reference(await rows(page,1)),'live')
  assert.ok(item.kind==='unknown'&&item.scopeId===key.scopeId&&item.version===key.version)
  assert.ok(target.page==='queue'&&target.taskId===key.taskId)
  await loss(work,true)
}

/** 只接受本机实装单题的完整运行时及全新独占根。人工工作区、预检和旧登记均不启用，同一测试无第二次启动。 */
function prepare(stage,control){
  const root=tmpdir(),runtime=process.env.BANDI_CODEX_RUNTIME
  assert.ok(stage==='installed'&&stage===process.env.BANDI_WIN_ACCEPTANCE&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(typeof control?.read==='function'&&typeof control.write==='function'&&runtime&&runtime!=='{}'&&!offlineRuntime(runtime))
  let spec
  try{spec=JSON.parse(runtime)}catch{throw Error('实装运行时无效')}
  // 项目运行时不能从本机全局账号、个人历史或命令行读取回退配置。
  const keys=['binary','cli','home','node','python','repo','scratch']
  assert.ok(spec&&equal(Object.keys(spec).sort(),keys)&&keys.every(key=>
    typeof spec[key]==='string'&&/^[a-z]:\\[^:*?"<>|]+/i.test(spec[key])))
  assert.ok(/\\bandi-questions-[a-z0-9_]{8}$/i.test(spec.scratch))
  assert.ok(realpathSync.native(root)===root&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root)))
  for(const file of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(root,file),{throwIfNoEntry:false}))
  const output=join(root,'shots')
  mkdirSync(output)
  return {runtime,output}
}

/** 普通工作区真实提议的一库一窗对照。只在全部观测完成后正常收尾，不用关闭、重载或调整时限触发申请失效。 */
export async function timeoutInstalled({launch,control,stage}){
  const {runtime,output}=prepare(stage,control)
  const raw=await launch({mode:'desk',runtime,deskProject:true})
  const watch=watchMainWindow(raw)
  try{
    const ui=await attach(raw,1280),protect=await guard(ui,output,watch),originals=preserve(ui,output)
    const work={ui,output,record:{},check:()=>{
      protect()
      originals(ui)
      assert.ok(!raw.errors.length&&!ui.errors.length&&watch.check()===0)
    }}
    // 完整保留审批待决、自然断管与主动重读的真实先后。在原窗口完成拒收对照，不能用退出回执代替。
    const p=panel(ui.page)
    await offer(work,control)
    await original(work,p)
    await observe(work,p)
    await invalidated(work,p)
    await history(work)
    assert.ok(equal(ui.files,images)&&equal(readdirSync(output).sort(),[...images].sort()))
    const timeout=timeoutFacts({场景:'T07',原申请:1,发送前提示秒:100,...work.record,
      失效原因:'步骤或授权已变化',自然到期:false,重开:0,提议待核实:true,开发结算:'未收到',旧入口:'已失效',
      未决尝试:1,保留占用:1,批准:0,拒绝:0,领取:0,回执:0,写入:0,命令:0,复核:0,补发:0})
    const result={frames:work.origin.frames,bytes:work.origin.bytes,timeout,images,extra:0}
    safeJson(result)
    return result
  }finally{
    watch.end()
    raw.project?.close()
    await finishFiles(raw)
    confirmTrialExit(raw.child)
  }
}
