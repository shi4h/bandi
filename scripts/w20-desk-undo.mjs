import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {isDeepStrictEqual as equal} from 'node:util'
import {after,prior,snapshot} from './auth-proof.mjs'
import {attach,locate,panel,read,shot} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {verifyTarget} from './project-window.mjs'
import {chooseProject} from './w20-delivery-select.mjs'
import {undoFacts,undoShots} from './w20-desk-undo-proof.mjs'
import {audit} from './w20-desk-undo-state.mjs'
import {inspect} from './w20-pending-exit.mjs'
import {pendingObserver,endedWhilePending} from './w20-pending-exit-state.mjs'
import {identity,expected} from './w20-project-originals.mjs'
import {guard} from './w20-return-check.mjs'
import {offlineRuntime} from './w20-roles.mjs'
import {bind} from './w20-transfer.mjs'
import {verifiedFolder} from './win-accept-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

/** 只收本轮实装、一次提议和一个从未登记的临时根。原生客户端运行时不能借用旧库、个人工作区或安装前环回。 */
function prepare(mode,control,stage){
  assert.ok(typeof mode==='string'&&Object.hasOwn(undoShots,mode))
  return {...prepareDesk(control,stage),images:undoShots[mode].split(' ').map(name=>name+'.png')}
}

/** 同一实装双仓通道共用的首启检查。调用方先核对应模式，原有实装、全新根、单题和空输出目录约束不变。 */
export function prepareDesk(control,stage){
  const root=tmpdir(),runtime=process.env.BANDI_CODEX_RUNTIME
  assert.ok(stage==='installed'&&process.env.BANDI_WIN_ACCEPTANCE===stage&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(typeof control?.read==='function'&&typeof control.write==='function')
  assert.ok(runtime&&runtime!=='{}'&&!offlineRuntime(runtime))
  // 只检查运行时的结构，不读取配置内容，错误不能回显原配置或目录。
  let spec
  try{spec=JSON.parse(runtime)}catch{throw Error('DESK_UNDO_RUNTIME')}
  const keys=['binary','cli','home','node','python','repo','scratch']
  assert.ok(spec&&equal(Object.keys(spec).sort(),keys)&&keys.every(k=>typeof spec[k]==='string'&&/^[a-z]:\\[^:*?"<>|]+/i.test(spec[k])))
  assert.ok(/\\bandi-questions-[a-z0-9_]{8}$/i.test(spec.scratch))
  // 失败旁证与截图只在同一个新根独占写入。若见已有标记或历史旁证，本次不能借用或覆盖。
  assert.ok(realpathSync.native(root)===root&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root)))
  for(const file of ['workspace-w20.json','.w20-created','desk-undo-proof.json'])assert.ok(!lstatSync(join(root,file),{throwIfNoEntry:false}))
  const output=join(root,'shots')
  mkdirSync(output)
  return {runtime,output}
}

/** 起初复用工作区未写入守卫。批准后模板允许在原文件号上变为指定后态，服务端原件、库、目录和用户备注不允许变化。 */
export async function protect(work,watch){
  const {ui,output,raw}=work
  const before=await guard(ui,output,watch),window=await bind(ui,output)
  before()
  const {root,profile,paths,sample,folder}=ui
  const pathsAtStart=[tmpdir(),sample,join(sample,'前端'),join(sample,'服务')]
  const dirs=pathsAtStart.map(dir=>identity(dir))
  const template=identity(paths.template,true),agreement=identity(paths.agreement,true)
  /** 按预期实物效果逐次核验，失败不从有变动的新位置重新建立基线。 */
  return ()=>{
    window()
    assert.ok(watch.check()===0&&!raw.errors.length&&verifiedFolder(ui.app,root)===folder)
    assert.ok(equal(dirs,pathsAtStart.map(dir=>identity(dir))))
    if(!work.wrote)before()
    // 撤销成功必须真正恢复原表头和原备注。拒绝或失联时则必须保留已生效的写入。
    expected(paths.template,work.wrote&&!work.reversed?after:prior,template)
    expected(paths.agreement,'姓名,房间,电话\n',agreement)
    assert.ok(!lstatSync(join(profile,'meter.jsonl'),{throwIfNoEntry:false}))
    assert.ok(!lstatSync(join(sample,'前端','空房间号用例.csv'),{throwIfNoEntry:false}))
  }
}

/** 按各场景固定时点仅取原窗核对面板。原反向审批保持 1280，拒测分支另以预定宽度核图，遮住路径和标识。 */
export async function capture(work,index){
  const {ui,output,images,check}=work
  check()
  const name=images[index],file=join(output,name)
  assert.ok(basename(name)===name&&[1024,1280,1440].includes(ui.width)&&name.endsWith('-'+ui.width+'.png'))
  assert.equal(ui.files.length,index)
  const style='dialog[open]::backdrop{background:#e7e7e8!important} dialog[open] :is(.actionHeader,.actionLocation,'+
    '.actionEvidence h4 small,.actionVersions summary,.actionPrior summary,.actionArgs ol,.actionTimes span:nth-child(n+3),'+
    '.actionReceiptId,.detailCard h3 + p){visibility:hidden!important}'
  await shot(ui,output,name.slice(0,-9),ui.page,async({path,...params})=>{
    assert.ok(path===file)
    const data=await ui.page.screenshot({...params,style})
    check()
    writeFileSync(file,data,{flag:'wx'})
    checkImage(file,ui.width)
  })
}

/** 复用普通首启握手和原控制端的单题守卫。仅把待决定时原服务断开分类为可核实的失联，其他异常不可顶替故障。 */
export async function offer(work,control){
  const {ui,ui:{page,project,build},check}=work
  const observer=pendingObserver(control,build)
  work.terminal=project.run(observer,build).then(result=>({result}),error=>({lost:endedWhilePending(error)}))
    .then(outcome=>{work.closed=outcome;return outcome})
  check()
  await chooseProject(page)
  await button(page,'核对虚构项目').click()
  const dialog=page.getByRole('dialog',{name:'虚构项目核对',exact:true})
  const text=await dialog.innerText()
  // 不选择附加命令，也不授权把后端、手填内容或过往记录交给原生进程。
  assert.ok(!text.includes('本机另验原列序')&&text.includes('本工作区保留本轮记录'))
  for(const word of ['小林 · Codex · 本机已选第三方中转','原表头　姓名、电话、房间','约定顺序　姓名、房间、电话',
    '不发送目录、备注和历史','原生只读，写入和测试另行决定','HTTP 明文'])assert.ok(text.includes(word))
  check()
  await button(dialog,'仅发送本题').click()
  const id=await Promise.race([project.offered,work.terminal.then(()=>{throw Error('NO_OFFER')})])
  work.origin=observer.offered(id)
  await dialog.waitFor({state:'hidden'})
  work.key=(await locate(ui)).key
}

/** 原批准只有一次，入口必须是总览定位的原申请。核过完整目标、两个摘要和原回执后才点击预览，不同意命令。 */
export async function writeOnce(work){
  const {ui,key,p,check}=work
  await p.open()
  await verifyTarget(ui,p,false)
  work.original=await read(ui.page,key)
  await inspect(work)
  await capture(work,0)
  // 只在同一份申请和同一版原件上作决定，读回失配或连接中止均不得再次点击。
  assert.ok(!work.closed&&equal(work.original,await read(ui.page,key)))
  check()
  await p.click('仅允许本次')
  await p.state('write','succeeded')
  work.wrote=true
  check()
  const data=await snapshot(ui,after,1,0,true)
  assert.ok(equal(data.动作.map(row=>[row.类型,row.状态]),[['写入','成功']]))
  assert.ok(equal([data.允许,data.拒绝,data.已领取,data.回执],[1,0,1,1]))
  await capture(work,1)
}

/** 静置超过四个轮询间隔后只读原面板，不导航、刷新或修改时钟。即使首帧已失效也如实等待和取证，不抢点。 */
async function preview(work){
  const {p,check}=work
  check()
  assert.ok(!work.closed)
  await p.click('预览反向差异')
  await p.dialog.locator('.actionBody > .actionEvidence[data-action-kind="undo"]').waitFor()
  const start=performance.now()
  await delay(1250)
  work.span=Math.floor(performance.now()-start)
  assert.ok(work.span>=1200&&work.span<100000)
  // 旧轮询把撤销误识别成异常命令。不得强求必须见到短暂的 pending，实际稳定状态和原账本必须相符。
  const state=await p.evidence.getAttribute('data-action-state')
  assert.ok(state==='pending'||state==='expired')
  await capture(work,2)
  await audit(work,state)
  return state
}

/** 首次核实和最终回读必须为同一反向申请和同一原写入回执。只读取原服务，任何失败都不得通过再次决定修复。 */
async function linkage(work,state){
  const {p,key,original,ui:{page},origin,check}=work
  check()
  const view=await page.evaluate(async target=>{
    const requestId=crypto.randomUUID()
    const result=await window.actionApproval({op:'read',requestId,target})
    if(result.requestId!==requestId||result.desk?.entries.length!==2)throw Error('DESK_UNDO_READ')
    const {attemptId,entries:[base,undo]}=result.desk
    // 不回传正文、路径、参数或许可，标识只在本次运行内核对，不能送入报告。
    if(base.kind!=='write'||base.state!=='succeeded'||!base.receiptId||undo.kind!=='undo'||
      undo.approvalId===base.approvalId||undo.originalId!==base.approvalId||undo.originalReceiptId!==base.receiptId||
      undo.version!==base.resultVersion||base.finishedAt>undo.createdAt)throw Error('DESK_UNDO_LINK')
    return {attemptId,first:base.approvalId,receipt:base.receiptId,reverse:undo.approvalId,state:undo.state,
      received:!!undo.receiptId&&undo.receiptId!==base.receiptId}
  },key)
  assert.ok(view.attemptId===origin.attempt&&view.first===original.approvalId&&view.state===state&&view.received===(state==='succeeded'))
  const marker=[view.receipt,view.reverse]
  assert.ok(!work.seen||equal(work.seen,marker))
  work.seen=marker
  // 以实际页面核对独立许可、原操作及两个完整摘要，不能只根据最终首行推断撤销申请曾经成立。
  await p.evidence.getByText('关联原操作 '+view.first.slice(0,8),{exact:true}).waitFor()
  await p.evidence.getByText('关联正向写入回执 '+view.receipt.slice(0,8),{exact:true}).waitFor()
  assert.ok(await p.evidence.locator('.actionPatch pre').textContent()==='@@ -1 +1 @@\n-姓名,房间,电话\n+姓名,电话,房间')
  const fields=await p.evidence.locator('.actionField bdi').allTextContents()
  assert.ok(fields[0]===dirname(work.ui.paths.template)&&fields[1]==='导出模板.csv')
  const hashes=await p.evidence.locator('.actionVersions dd').allTextContents()
  const hash=value=>createHash('sha256').update(value).digest('hex')
  assert.ok(equal(hashes.slice(1,3),[hash(after),hash(prior)]))
  check()
}

/** 已失效时不按任何决定按钮。先观察原页和原服务，完成唯一一次故障取证，调用栈以固定错误中止。 */
async function lost(work){
  const {ui:{page},p,terminal}=work
  assert.ok(equal(await terminal,{lost:true}))
  await p.state('undo','expired')
  await p.evidence.getByText('步骤或授权已变化，请重新核对。',{exact:true}).waitFor()
  assert.ok(equal(await p.dialog.locator('footer button').allTextContents(),['返回任务']))
  await linkage(work,'expired')
  // 被动观察型故障只取原步骤和原主窗。第二次核实不得改变原失联占用，也不触发拒绝或补发。
  await page.locator('nav.side .projectRun b').filter({hasText:'提议待核实'}).waitFor({state:'attached'})
  await audit(work,'expired')
  await capture(work,3)
}

/** 确认原待批仍稳定才做单独的反向决定。拒绝保留正向差异，两组均不得执行命令、转复核或把原开发认作完成。 */
async function conclude(work){
  const {p,mode,check,terminal,origin}=work
  await p.state('undo','pending')
  await linkage(work,'pending')
  assert.ok(await button(p.dialog,'仅批准本次撤销').isEnabled()&&await button(p.dialog,'拒绝').isEnabled())
  await audit(work,'pending')
  assert.ok(!work.closed)
  check()
  const allow=mode==='w20-desk-undo'
  if(allow){
    await p.click('仅批准本次撤销')
    await p.state('undo','succeeded')
    work.reversed=true
  }else await p.refuse('undo','保留本次已写入的表头，不运行测试。')
  // 必须收到原控制器正常停止，并核对与首次观测相同的进度。退出、丢帧和未决均不可替代。
  const {frames,bytes}=origin
  assert.ok(equal(await terminal,{result:{settled:'stopped',frames,bytes}}))
  const state=allow?'succeeded':'denied'
  await linkage(work,state)
  await audit(work,state)
  await capture(work,3)
}

/** 仅从已交叉核过的四个时点形成白名单结果。失败旁证不代发成功帧，也不猜测开发 Token 或费用。 */
function record(work,fault){
  const {mode,output,origin:{frames,bytes},images,ui,check}=work
  check()
  assert.ok(equal(ui.files,images)&&equal(readdirSync(output).sort(),[...images].sort()))
  const approved=Number(work.reversed===true)
  const undo=undoFacts(mode,{场景:'T07',分支:mode==='w20-desk-undo'?'单独撤销':'拒绝撤销',原申请:1,
    写入:1,写入回执:1,反向申请:1,关联原写入:true,静置毫秒:work.span,静置面板:fault?'已失效':'待授权',
    反向批准:approved,反向拒绝:Number(!fault&&!approved),反向领取:approved,反向回执:approved,
    撤销:approved,已写保留:!approved,备注保留:true,原尝试:fault?'待核实':'已停止',
    保留占用:Number(fault),命令:0,复核:0,补发:0,故障:fault?'预览即失联':null},fault)
  const result={frames,bytes,undo,images,extra:0}
  if(fault){
    // 单独留存真实故障，不让失败回执进入通过清单，保留原图和本批账本供独立核实。
    const file=join(tmpdir(),'desk-undo-proof.json')
    writeFileSync(file,safeJson({操作:'脚本代点',开发结算:'未收到',...result}),{flag:'wx'})
    throw Error('DESK_UNDO_LOST')
  }
  safeJson(result)
  return {...result,settled:'stopped'}
}

/** 普通实装一库一启。首批故障即停，所有决定均在同一窗同一步的真实按钮上完成，不准重建任务或重发。 */
export async function undoInstalled({mode,launch,control,stage}){
  const {runtime,output,images}=prepare(mode,control,stage)
  const raw=await launch({mode:'desk',runtime,deskProject:true})
  const watch=watchMainWindow(raw)
  try{
    const ui=await attach(raw,1280),work={mode,raw,ui,images,output,p:panel(ui.page)}
    work.check=await protect(work,watch)
    await offer(work,control)
    await writeOnce(work)
    const fault=await preview(work)==='expired'
    if(fault)await lost(work)
    else await conclude(work)
    return record(work,fault)
  }finally{
    watch.end()
    raw.project?.close()
    await finishFiles(raw)
    confirmTrialExit(raw.child)
  }
}
