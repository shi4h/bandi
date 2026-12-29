import {lstatSync,readdirSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,win32} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {identity} from './w20-project-originals.mjs'
import {offlineRuntime} from './w20-roles.mjs'
import {safeJson} from './win-report.mjs'
import {samples,prepareLocal,recheck,cleanChat} from './w20-cross-context-local.mjs'
import {crossTarget,crossProof} from './w20-cross-context-proof.mjs'

/** 仅核对本次主控运行时的固定形状，不访问传入的程序或配置。目录预检只准全离线，实装严禁环回和占位路径。 */
export function validRuntime(stage,runtime){
  if(typeof runtime!=='string'||!runtime||runtime.length>8192)return false
  if(stage==='stage')return offlineRuntime(runtime)
  if(stage!=='installed'||offlineRuntime(runtime))return false
  try{
    const input=JSON.parse(runtime),keys=['home','python','cli','node','repo','binary','scratch']
    if(!same(Object.keys(input).sort(),keys.sort())||!keys.every(k=>typeof input[k]==='string'&&win32.isAbsolute(input[k])))return false
    return /^bandi-questions-[a-z0-9_]{8}$/.test(win32.basename(input.scratch))&&
      !/^bandi-(?:w20-loop|drift)-[a-z0-9_]{8}$/i.test(win32.basename(win32.normalize(input.home)))
  }catch{return false}
}

/** 只允许本次独占目录里的一次原历史角色启动。启动前确认无既有工作区，原角色、通道和运行时由控制器提供。 */
function batch({stage,spec,role}){
  if(process.env.BANDI_W20_CANDIDATE!=='1'||stage!==process.env.BANDI_WIN_ACCEPTANCE||
    !same(Object.keys(spec).sort(),['channel','mode','runtime'])||spec.mode!==role||!/^[a-f0-9]{48}\.[a-f0-9]{48}$/.test(spec.channel)||
    spec.runtime!==process.env.BANDI_CODEX_RUNTIME||!validRuntime(stage,spec.runtime))throw Error('CROSS_CONTEXT_MODE')
  const parent=tmpdir()
  if(!/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent)))throw Error('CROSS_CONTEXT_ROOT')
  const before=identity(parent)
  if(readdirSync(parent).some(name=>/^(?:bandi-org-|workspace-w20\.json$|\.w20-created$|result\.json$|failed\.json$|failure\.json$)/i.test(name)))
    throw Error('CROSS_CONTEXT_USED')
  // 只按物理身份复查本批工作区和库文件。数据库内容仍只由原 contextWindow 在实装核验时读取。
  return ui=>{
    const {root,profile,database}=ui
    if(dirname(root)!==parent||!/^bandi-org-[A-Za-z0-9]{6}$/.test(basename(root))||profile!==join(root,'profile')||
      database!==join(profile,'bandi-p3-review.sqlite')||ui.git!==false||ui.acceptance!==role||ui.project||ui.projectDelivery!==false)
      throw Error('CROSS_CONTEXT_ROLE')
    const ids=()=>[identity(root),identity(profile),identity(database,true)],initial=ids()
    return ()=>{
      if(tmpdir()!==parent||!same(before,identity(parent))||!same(initial,ids()))throw Error('CROSS_CONTEXT_CHANGED')
    }
  }
}

/** 本机建项和任职核对不得开始验证、生成投影或预先放置选段文件。只查本轮确切路径，连替身链接也拒绝。 */
function quiet({root,profile}){
  for(const file of [join(profile,'meter.jsonl'),join(profile,'context.json'),join(root,'personal-question')])
    if(lstatSync(file,{throwIfNoEntry:false}))throw Error('CROSS_CONTEXT_EARLY')
}

/** 记录本题完成后的原始计量与时钟。重查两项目和窗口退出均不应引发任何追加、覆盖或重验。 */
function original(profile){
  const read=()=>['meter.jsonl','context.json'].map(name=>{
    const path=join(profile,name),id=identity(path,true)
    if(lstatSync(path).size>=65536)throw Error('CROSS_CONTEXT_SIZE')
    return {id,bytes:readFileSync(path)}
  })
  const saved=read()
  return ()=>{if(!same(saved,read()))throw Error('CROSS_CONTEXT_EXTRA')}
}

/** 仅实装调用原 contextWindow 一次。保持四证、出处、输入白名单及全部计时起点，额外项目回查在计时结束后进行。 */
async function deliver({ui,count,entries,usage,check}){
  const {contextWindow}=await import('./w20-context-window.mjs')
  check()
  const history=await contextWindow({ui,count})
  const fixed=original(ui.profile)
  const ledger=usage(ui.profile,['verify','verify','verify','verify','ask'])
  // 原控制器已重载同一主会话。先核实可见答复，再由原项目入口回查同一草稿，不允许补答或通过其他账号核对。
  const hits=await cleanChat(ui.page,entries,count+1)
  const checked=await recheck(ui.page,entries,count+1)
  fixed()
  check()
  return {fixed,ledger,history,more:{外部标记命中:hits,重载后回查:checked,重载后计量新增:0}}
}

/** 统一驱动一次新批次。预检结束在本地回查，正式批只交付已验清单。失败信息仅保留固定阶段和模块行号。 */
export async function crossContext({mode,stage,launch,options,usage}){
  let point='独占范围'
  try{
    const {role,count}=crossTarget(mode),spec=options(role)
    const bind=batch({stage,spec,role})
    const {watchMainWindow,confirmTrialExit}=await import('./win-window.mjs')
    const ui=await launch(spec)
    let watch,check,local,observed,opened
    try{
      check=bind(ui)
      watch=watchMainWindow(ui)
      check()
      quiet(ui)
      ui.page.setDefaultTimeout(15000)
      // 只经过两个新任职的可见操作建立对照，原主会话历史由核对过摘要的候选程序自行创建。
      point='本地任职'
      const entries=samples()
      local=await prepareLocal(ui.page,entries,count)
      check()
      quiet(ui)
      if(watch.check()||ui.errors.length)throw Error('CROSS_CONTEXT_LOCAL')
      if(stage==='installed'){
        point='答复及任职回查'
        observed=await deliver({ui,count,entries,usage,check})
      }
      opened=watch.check()
      if(ui.errors.length)throw Error('CROSS_CONTEXT_PAGE')
    }finally{
      watch?.end()
      await ui.app.close()
      confirmTrialExit(ui.child)
    }
    // 窗口退出后仍无新增计量才能签发结果。预检不出正式组的历史核对或传输字段。
    point='退出计量'
    check()
    if(stage==='stage'){
      quiet(ui)
      return {操作:'脚本代点',来源:'本机业务核对',主窗新增:opened,预检档位:count,跨项目:local}
    }
    observed.fixed()
    const report={操作:'脚本代点',来源:'真实第三方 Codex',主窗新增:opened,
      跨项目:{...local,...observed.more},对照:observed.history,实传:observed.ledger}
    crossProof(mode,report,()=>{})
    safeJson(report)
    return report
  }catch(error){
    // 选择器错误可能带出标记或页面文字。仅继承原历史核对的封闭阶段，并保留新驱动源码行号用于定位。
    const message=/^历史验收未通过，阶段为[\u4e00-\u9fff]{1,10}$/.test(error?.message)?error.message:'历史验收未通过，阶段为'+point
    const clean=new Error(message),at=/(w20-cross-context(?:-local|-proof)?\.mjs:\d+)/.exec(error?.stack??'')
    if(at)clean.stack='Error: '+message+'\n    at '+at[1]
    throw clean
  }
}
