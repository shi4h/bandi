import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {_electron} from 'playwright'
import {button} from './home-check.mjs'
import {installerTree} from './win-portable.mjs'
import {freshAcceptance} from './win-trial-scope.mjs'
import {inspectAcceptance,inspectEighthCandidate as inspectCandidate} from './win-accept-state.mjs'
import {workspace} from './w20-workspace.mjs'
import {w20Package} from './w20-candidate.mjs'
import {confirmTrialExit,verify} from './win-window.mjs'
import {safeJson} from './win-report.mjs'

// 只接受已在本机逐件核准的同一安装候选。构建后按包和清单的完整摘要钉住，禁止借用旧版回执。
const accepted={package:'7ebc3feacc285891d86b755d48ca4c2efa3dfd7665fc66872fde806ca58ea1f3',
  manifest:'0fbc44d5b596805d9a4b2f9e9dfa0377da337ed5e46810683e24f4d0eb53975d'}
const verified=new WeakMap()

/** 根据本次实际附接的应用和内存中的原根取得包位置，未登记者只能使用开发夹具自己的 app 目录。 */
export function verifiedFolder(app,root) {
  const record=verified.get(app)
  if(!record)return join(root,'app')
  assert.equal(record.root,root)
  return record.folder
}

/** 区分目录预验与实际安装。后者每轮及每次重开都核实原件和文件身份，禁止借上轮记录或自行重装。 */
async function target() {
  const stage=process.env.BANDI_WIN_ACCEPTANCE,w20=process.env.BANDI_W20_CANDIDATE==='1'
  if(stage==='stage') {
    const pack=await installerTree(w20?'w20-r8':'accept')
    return {...pack,stage,w20,recheck:()=>{},proof:{来源:'安装输入树',构建:pack.versions.sha256}}
  }
  assert.equal(stage,'installed')
  // W19 与 W20 分别固定包、清单和构建，产品版本号相同也不能混用安装收据。
  const inspect=w20?inspectCandidate:inspectAcceptance,expected=w20?w20Package:accepted
  const before=inspect(),{report,root,executablePath}=before
  assert.deepEqual({package:report.校验.msiSha256,manifest:report.清单摘要},expected)
  // 实际位置只在内存校对。每次启动前后均比对完整安装树、组件登记和主程序标识。
  const recheck=()=>assert.deepEqual(inspect(),before)
  return {stage,w20,executablePath,appDir:join(root,'resources','app'),versions:report.构建,recheck,
    proof:{来源:'当前用户实装',安装:before.installed,构建:report.构建.sha256,包:expected.package,清单:expected.manifest}}
}

/** 仅在本轮创建的交付库启动。实际程序、资料目录、锁定选框、版本、许可及主窗口都须通过核实。 */
async function open(pack,manual) {
  const {profile,root,env,executablePath}=pack
  const launch={...env,...pack.authorize()}
  const at=performance.now()
  const app=await _electron.launch({executablePath,args:['--user-data-dir='+profile],env:launch,cwd:root,timeout:25000})
  const child=app.process()
  try {
    const version=await verify(app,pack,manual)
    const page=await app.firstWindow(),errors=[]
    page.on('pageerror',error=>errors.push(error.name))
    await button(page,'主会话').waitFor({timeout:15000})
    // 只在业务服务加载后认领新库，切换项目及重开不得更换第一次认领的文件。
    pack.capture()
    verified.set(app,{root,folder:pack.appDir})
    const field=name=>page.getByLabel(name,{exact:true})
    return {app,at,child,version,page,errors,field}
  } catch(error) {
    await app.close().catch(()=>{})
    throw error
  }
}

/** 将一件包绑定到当批不同场景的新样本。重开须原进程已退出，且只认同一控制器保存的原件身份。 */
function samples(pack,manual) {
  const counts={profiles:0,starts:0}
  const random=()=>randomBytes(24).toString('hex')
  /** 只由本轮控制器传入独立管道或基础模式，不让页面传入任何数据库或身份。 */
  function fresh(options={mode:'base',channel:random()+'.'+random()}) {
    // 本人工作区在本批临时父根里检验独立控制器重开。其他用途继续每轮新库，旧任务不被自动恢复。
    const desk=pack.w20&&options.mode==='desk'
    const session=desk?workspace(options.runtime):freshAcceptance(options,pack.w20)
    if(!desk||session.freshDesk)counts.profiles++
    return {...session,trial:true,versions:pack.versions,appDir:pack.appDir,executablePath:pack.executablePath,
      /** 先核对原件再签发新号，未消费的号不能重用。 */
      authorize(){
        if(counts.starts)pack.recheck()
        const grant=session.authorize()
        counts.starts++
        return grant
      }}
  }
  /** 单轮业务最多重开一次。只把虚构资料位置及窗口交给原有验收函数，不传递安装凭据。 */
  async function launch(options) {
    const current=fresh(options)
    // 主动试用没有自动验收的造题步骤，只能创建本批虚构清单。不会选择段落、触发验证或代点发送。
    let checkExcerpt
    if(manual&&options.mode==='bench'){
      const {preparePersonalFixture}=await import('./live-window.mjs')
      checkExcerpt=preparePersonalFixture(current.root)
    }
    // 普通工作区的双仓检查要在新库启动前固定原件并监听。其余场景不建项目通道，不能借用本次资格。
    const deskProject=options.deskProject===true
    if(deskProject)assert.ok(pack.w20&&current.freshDesk&&current.git&&current.acceptance==='desk'&&!manual&&options.mode==='desk')
    const project=deskProject?await (await import('./w20-desk-project.mjs')).openProject(current):undefined
    let first
    try{first=await open(current,manual)}
    catch(error){project?.close();throw error}
    const {root,profile,paths,git,database,sample}=current
    let reopened=false
    /** 首窗已正常退出且原样本可核实才允许签发新号。手动重开沿用本人退出确认，禁止回退到代点模式。 */
    async function reopen() {
      assert.ok(!reopened)
      confirmTrialExit(first.child)
      reopened=true
      checkExcerpt?.()
      return (await open(current,manual)).app
    }
    return {...first,root,profile,paths,git,acceptance:current.acceptance,database,sample,reopen,folder:pack.appDir,project,build:pack.versions.sha256,projectDelivery:deskProject||options.mode==='bench'||/^cut[0-3]$/.test(options.mode)}
  }
  return {counts,fresh,launch}
}

/** 实装工作台手动重开只允许同一批一次，先关闭原提议管道，再等本人退出原库，不为重开登记第二个提议。 */
async function runWorkbench({control,input,listen,delivery,launch,reopen,manualDelivery}) {
  const {workbenchWindow}=await import('./workbench-window.mjs')
  const pipe=await listen()
  let first,result
  /** 首窗启动后保留本轮受控重开函数，不能根据路径或库名寻找旧工作台。 */
  async function start(options) {
    assert.ok(!first)
    first=await launch(options)
    return first
  }
  try{result=await workbenchWindow({control,input,pipe,delivery,launch:start,manualDelivery})}
  finally{pipe.close()}
  if(reopen){
    // 首窗业务异常直接抛出，不在异常清理中重开。重开后只等真实的第二次关闭，禁止脚本代为确认或补投。
    const app=await first.reopen(),child=app.process()
    if(child.exitCode===null&&child.signalCode===null)await once(child,'exit')
    confirmTrialExit(child)
  }
  return result
}

/** 按 args.input 选择单窗用途，每批新库绑定原件。只向原控制器返回经启动前后核实的结果，复核变更只允许本批冷启。 */
export async function acceptWindow(args) {
  const {control,listen,delivery}=args
  let {input}=args
  const pack=await target()
  // 外部复核的两次配置挑战须在实装核实之后。没有正确包体不应消耗这两次额度。
  if(input.preflight===true){
    assert.equal(pack.stage,'installed')
    assert.deepEqual(input,{preflight:true})
    control.write({verified:true})
    input=await control.read(2048,240000)
    assert.deepEqual(input,{scenario:'workbench',mode:'verify'})
    pack.recheck()
  }
  // 同批重开是手动入口独立选项。外层必须明确请求，两帧任一含有额外字段都不能转入自动审批场景。
  const reopen=input.reopen===true
  if(reopen){
    assert.equal(pack.stage,'installed')
    assert.deepEqual(input,{reopen:true})
    control.write({ready:true})
    input=await control.read()
    assert.deepEqual(input,{scenario:'workbench',mode:'manual'})
  }
  const {fresh,launch,counts}=samples(pack,input.mode==='manual')
  try {
    let result
    if(input.scenario==='w20'){
      assert.ok(pack.w20)
      const {exercise}=await import('./w20-window.mjs')
      result=await exercise({input,control,launch,listen,stage:pack.stage})
    }else if(input.scenario==='workbench'&&['w20-refusal-keep','w20-refusal-undo','w20-refusal-command'].includes(input.mode)){
      // 首个命令明确拒绝后，只有本次另选的处理才能生成新号。原服务完成前不重启或交给模拟入口。
      assert.deepEqual(input,{scenario:'workbench',mode:input.mode})
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {refusalInstalled}=await import('./w20-desk-refusal.mjs')
      const {failure}=await import('./w20-window.mjs')
      try{result=await refusalInstalled({mode:input.mode,control,launch,stage:pack.stage})}
      catch(error){failure(error,input.mode);throw error}
    }else if(input.scenario==='workbench'&&['w20-desk-undo','w20-desk-decline'].includes(input.mode)){
      // 原工作区一定要能稳定展示第二项待批，演练用的即时验收和同库重开都不能替代真实服务轮询。
      assert.deepEqual(input,{scenario:'workbench',mode:input.mode})
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {undoInstalled}=await import('./w20-desk-undo.mjs')
      const {failure}=await import('./w20-window.mjs')
      try{result=await undoInstalled({mode:input.mode,control,launch,stage:pack.stage})}
      catch(error){failure(error,input.mode);throw error}
    }else if(input.scenario==='workbench'&&input.mode==='w20-review-drift'){
      // 独立复核的原答必须真实到达，随后只交给已核过的原窗口一次。故障发生在交付前，不能拿提交后的测试替代。
      assert.deepEqual(input,{scenario:'workbench',mode:'w20-review-drift'})
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {reviewDrift}=await import('./w20-review-drift.mjs')
      result=await reviewDrift({control,launch,stage:pack.stage})
    }else if(input.scenario==='workbench'&&input.mode==='w20-ownership'){
      // 双引擎在途归属只在本批空工作区核对，重开由同一处理器只读核账，不受理手动重开。
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {ownership}=await import('./w20-ownership.mjs')
      result=await ownership({control,launch,stage:pack.stage})
    }else if(input.scenario==='workbench'&&input.mode==='w20-timeout'){
      // 真实服务等待时限只在单一已安装原窗观察。没有冷启，不接受预检或重建后的失效。
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {timeoutInstalled}=await import('./w20-timeout.mjs')
      result=await timeoutInstalled({control,launch,stage:pack.stage})
    }else if(input.scenario==='workbench'&&input.mode==='w20-pending-exit'){
      // 两次主窗均由同一处理器核实。重开只读原申请，控制器不能再为第二次启动申请一份提议。
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {pendingExit}=await import('./w20-pending-exit.mjs')
      result=await pendingExit({control,launch,stage:pack.stage})
    }else if(input.scenario==='workbench'&&input.mode==='w20-visit'){
      // 待批换任必须在全新实装库中收到真实提议，独立进入普通工作区。目录预检仍只接受原合成握手。
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {visitInstalled}=await import('./w20-return-check.mjs')
      result=await visitInstalled({control,launch,stage:pack.stage})
    }else if(input.scenario==='workbench'&&input.mode==='w20-brief-live'){
      // 简报和失败交付必须由本轮普通工作区的单一项目管道接收，不允许手动重开继承待批操作。
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {exerciseBrief}=await import('./w20-brief-live.mjs')
      result=await exerciseBrief({control,launch,stage:pack.stage})
    }else if(input.scenario==='workbench'&&input.mode==='w20-desk-fail'){
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {failDesk}=await import('./w20-fail-desk.mjs')
      result=await failDesk({control,launch,stage:pack.stage})
    }else if(input.scenario==='workbench'&&input.mode==='w20-desk-accept'){
      assert.ok(pack.w20&&pack.stage==='installed'&&!reopen)
      const {exerciseDesk}=await import('./w20-desk-exercise.mjs')
      result=await exerciseDesk({control,launch,stage:pack.stage})
    }else if(input.scenario==='workbench'){
      const manualDelivery=pack.w20&&pack.stage==='installed'&&['manual','w20-accept','w20-changed','w20-stale'].includes(input.mode)
      if(input.mode?.startsWith('w20-'))assert.ok(manualDelivery)
      result=await runWorkbench({control,input,listen,delivery,launch,reopen,manualDelivery})
    }else if(input.scenario==='checkout'){
      // 双仓差异必须走专用离线夹具，不能沿用外发控制器或开发目录包。
      assert.equal(pack.stage,'installed')
      assert.deepEqual(input,{scenario:'checkout'})
      const {checkout}=await import('./win-accept-checkout.mjs')
      result=await checkout({launch,listen,runtime:process.env.BANDI_CODEX_RUNTIME})
    }else if(input.scenario==='drift'){
      // 换配置反例必须从专用本机环回环境新开，不能切换运行中的已选中转。
      const {drift}=await import('./win-accept-drift.mjs')
      result=await drift({input,control,listen,launch})
    }else if(input.scenario==='basic'){
      assert.deepEqual(input,{scenario:'basic'})
      const {basic}=await import('./win-accept-basic.mjs')
      const output=join(tmpdir(),'basic')
      mkdirSync(output)
      result=await basic({fresh,output})
    }else{
      const {parallelWindow}=await import('./win-accept-parallel.mjs')
      result=await parallelWindow({control,input,listen,launch})
    }
    // 报告只能进入外层本轮专用目录。运行位置和本机身份始终留在当前进程。
    pack.recheck()
    writeFileSync(join(tmpdir(),'candidate.json'),safeJson({...pack.proof,...counts,原件复核:true}),{flag:'wx'})
    return result
  }finally{pack.release?.()}
}
