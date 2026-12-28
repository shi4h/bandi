import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {_electron} from 'playwright'
import {button} from './home-check.mjs'
import {installerTree} from './win-portable.mjs'
import {freshAcceptance} from './win-trial-scope.mjs'
import {inspectAcceptance} from './win-accept-state.mjs'
import {confirmTrialExit,verify} from './win-window.mjs'
import {safeJson} from './win-report.mjs'

// 只接受已在本机逐件核准的同一安装候选。构建后按包和清单的完整摘要钉住，禁止借用旧版回执。
const accepted={package:'待构建',manifest:'待核验'}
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
  const stage=process.env.BANDI_WIN_ACCEPTANCE
  if(stage==='stage') {
    const pack=await installerTree('accept')
    return {...pack,stage,recheck:()=>{},proof:{来源:'安装输入树',构建:pack.versions.sha256}}
  }
  assert.equal(stage,'installed')
  const before=inspectAcceptance(),{report,root,executablePath}=before
  assert.deepEqual({package:report.校验.msiSha256,manifest:report.清单摘要},accepted)
  // 实际位置只在内存校对。每次启动前后均比对完整安装树、组件登记和主程序标识。
  const recheck=()=>assert.deepEqual(inspectAcceptance(),before)
  return {stage,executablePath,appDir:join(root,'resources','app'),versions:report.构建,recheck,
    proof:{来源:'当前用户实装',安装:before.installed,构建:report.构建.sha256,包:accepted.package,清单:accepted.manifest}}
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
    const session=freshAcceptance(options)
    counts.profiles++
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
    const first=await open(current,manual)
    const {root,profile,paths,git,database,sample}=current
    let reopened=false
    async function reopen() {
      assert.ok(!reopened)
      confirmTrialExit(first.child)
      reopened=true
      return (await open(current,false)).app
    }
    return {...first,root,profile,paths,git,database,sample,reopen,folder:pack.appDir,projectDelivery:options.mode==='bench'}
  }
  return {counts,fresh,launch}
}

/** 启动固定的单窗实测。基础、双仓与并发各自新建库，最终复核不通过时禁止出具当轮通过记录。 */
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
  const {fresh,launch,counts}=samples(pack,input.mode==='manual')
  try {
    let result
    if(input.scenario==='workbench'){
      const {workbenchWindow}=await import('./workbench-window.mjs')
      const pipe=await listen()
      try {result=await workbenchWindow({control,input,pipe,delivery,launch})}
      finally {pipe.close()}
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
