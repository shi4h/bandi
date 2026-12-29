import assert from 'node:assert/strict'
import {readdirSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {safeJson} from './win-report.mjs'
import {freshDesk} from './w20-desk-order-window.mjs'
import {nativeParents} from './w20-roots-native.mjs'
import {rootsSample} from './w20-roots-sample.mjs'
import {checkBindings,rootsLedger,selected,selectedRoots,unselected} from './w20-desk-roots-ledger.mjs'
import {deskRootsProof} from './w20-desk-roots-proof.mjs'
import {createRoots,noGrants,readBoth,terminal} from './w20-desk-roots-view.mjs'

/** 单次检查绑定的原库。首启只认空白组织，首选后和冷启后都按同一份原号、原目录身份及版本核准。 */
async function inspect(work,blank=false){
  const {ui:{app,profile,database},guard}=work
  guard()
  const view=await app.evaluate(rootsLedger,{profile,database})
  guard()
  if(blank){
    assert.ok(!work.bindings&&same(view,{projects:[],roots:[]}))
    return
  }
  work.bindings=checkBindings(view,work.expected,work.bindings)
}

/** 首窗固定本轮样本、Git 原提交和普通选框范围。重开不从新路径恢复，不允许切换为预置项目或改用另一个库。 */
function bindWindow(work,ui,monitor,cold){
  work.bind(ui)
  if(cold){
    assert.ok(work.ui.app!==ui.app&&work.ui.page!==ui.page&&work.ui.database===ui.database&&work.ui.sample===ui.sample)
  }else{
    work.fixture=rootsSample(ui)
    work.allow=nativeParents(ui)
    work.expected=selectedRoots(ui.sample)
  }
  // 每次核对原件都使用首窗保存的登记。确认前后、截图及切换工作区均不能按同名重取原件。
  work.guard=()=>{
    monitor.check()
    work.bind(ui)
    assert.ok(ui.sample===join(ui.root,'商城研发')&&work.allow(ui.sample)&&same(selectedRoots(ui.sample),work.expected))
    work.fixture.unchanged()
  }
  work.ui={...ui,click:name=>button(ui.page,name).click()}
  work.guard()
}

/** 两轮共用同一无引擎启动器。首窗从产品入口创建并切项目、操作终端，真实退出后再从主导航冷启回查绑定。 */
async function visit(work,cold){
  work.step=cold?'REOPEN':'LAUNCH'
  const {watchMainWindow,confirmTrialExit,resize}=await import('./win-window.mjs')
  const ui=await work.launch({mode:'desk',runtime:'{}'})
  let monitor
  try{
    monitor=watchMainWindow(ui)
    bindWindow(work,ui,monitor,cold)
    work.resize=width=>resize(ui,width)
    ui.page.setDefaultTimeout(16000)
    // 两次都从主会话出发，冷启先核对旧绑定，不靠恢复的窗口刚好停留在项目内。
    await work.resize(cold?1024:1440)
    await work.ui.click('主会话')
    await button(ui.page,'拆分任务').waitFor()
    work.step=cold?'COLD_BINDINGS':'INITIAL'
    await inspect(work,!cold)
    if(!cold){
      await createRoots(work)
      await inspect(work)
    }
    // 检查成员未勾选后再从用户视图逐份打开，既查主界面实际原件也核持久绑定。
    work.step=cold?'COLD_GRANTS':'GRANTS'
    await noGrants(work,cold)
    if(!cold)await work.resize(1280)
    work.reads.push(await readBoth(work,cold))
    if(!cold)await terminal(work)
    work.step='FINAL'
    await inspect(work)
    work.opened+=monitor.check()
    assert.ok(!ui.errors.length)
    work.step='CLOSE'
  }finally{
    monitor?.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  // 冷启控制器重新申请的是启动资格，原库及目录必须保留，任何第三方计量文件都阻断下一步。
  work.bind(ui)
  work.fixture.unchanged()
}

/** 在指定实装根独占完成 T01 本机业务并给出脱敏结果。只接受已通过原入口约束的两次启动，不补发、不补图。 */
async function collect(work){
  assert.ok(work.mode==='desk-roots'&&typeof work.launch==='function')
  work.bind=freshDesk(work)
  await visit(work,false)
  await visit(work,true)
  work.step='REPORT'
  assert.ok(same(readdirSync(work.output).sort(),work.files.slice().sort()))
  // 无副作用依据来自业务只读检查，手动终端只按其自身退出码计数，不算作审批、引擎或任务。
  const report={操作:'脚本代点',来源:'本机业务核对',主窗新增:work.opened,结果:{
    原生角色:work.ui.acceptance,有Git:work.ui.git,双仓绑定:0,系统选父目录:work.picks,手选目录:[...selected],未选目录:[...unselected],
    真实仓库:work.bindings.roots.length,同名来源:work.reads[0],零目录项目:1,原终端位置不变:true,跨范围拒绝回放:2,手动终端退出码:0,
    原库重开:true,原绑定一致:true,重开回查同名来源:work.reads[1],原件一致:true,目录授权:0,任务:0,操作申请:0,
    验证:0,尝试:0,预留:0,已用:0,外发:0,截图:work.files}}
  deskRootsProof(work.mode,report)
  safeJson(report)
  return report
}

/** 仅接受实装控制器给出的用途、启动函数、独占输出及阶段。遇错只向上层报告内部阶段和行号，绝不转发 UI 原文或路径。 */
export async function deskRoots({mode,launch,output,stage}){
  const work={mode,launch,output,stage,step:'ENTRY',files:[],reads:[],picks:0,opened:0}
  try{return await collect(work)}
  catch(error){
    const failure=Error('DESK_ROOTS_'+work.step)
    if(['AssertionError','TimeoutError'].includes(error?.name))failure.name=error.name
    const point=/w20-desk-roots(?:-[a-z]+)?\.mjs:\d+/.exec(error?.stack??'')
    failure.stack=failure.message+(point?'\n'+point[0]:'')
    throw failure
  }
}
