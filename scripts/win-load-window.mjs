import assert from 'node:assert/strict'
import {constants,copyFileSync,mkdirSync,readFileSync,realpathSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {installerTree} from './win-portable.mjs'
import {manifestOf,complete} from './win-msi-files.mjs'
import {safeJson,checkImage} from './win-report.mjs'
import {ready,trialHome,input} from './win-input.mjs'

const width=1440
const flags=process.argv.slice(2)
const installed=flags.includes('--installed')
const probe=flags.includes('--probe')
const orders=['014','140','401']
const temp=(installed?'实窗包':'普通包')+'-中文草稿-1440.png'

/** 只向当前宿主发送一行脱敏 JSON。不允许将输入框、系统路径或原始进程标识暴露给取样端。 */
function send(row) {
  process.stdout.write(JSON.stringify(JSON.parse(safeJson(row)))+'\n')
}

/** 在当前样本按实际档位同步采进程和输入，返回统一图名的原始读数，保留与预览相同的宽度及动作。 */
async function measure(ui,stage,count,metrics) {
  const folder=join(stage.root,'试样'+count)
  mkdirSync(folder)
  // 同时启动计时与进程观测。测量按实耗记录，网页同步包含产品防抖，不折算成模型速度。
  const started=performance.now()
  const [samples,result]=await Promise.all([metrics(ui.app),wait(1300).then(()=>
    input({...ui,trial:stage.trial===true},width,folder,'并发'+count))])
  // 输入驱动会按产品选择不同的临时文件，核实来源和尺寸后才换成按并发档位命名的归档名。
  assert.deepEqual(result.截图,[temp])
  checkImage(join(folder,temp),width)
  const elapsed=Math.round(performance.now()-started)
  return {并发:count,采样毫秒:elapsed,应用抽样:samples,输入:{...result,截图:['中文草稿-'+count+'.png']}}
}

/** 在给定产品的新窗口中等待控制器依次发出档位，返回编辑准备时间与三档读数。试探模式只检查入口和隔离。 */
async function observe(pack,adapter) {
  const channel=probe?null:createInterface({input:process.stdin,crlfDelay:Infinity})
  const lines=channel?.[Symbol.asyncIterator]()
  try {
    return await adapter.inWindow(pack,async ui=>{
      // 两个产品的预载权限不同。试用入口须在动作前确认独有的选框和桥接，不能沿用预览断言。
      const elapsed=pack.trial===true?await trialHome(ui,true):await ready(ui)
      assert.equal(await ui.field('草稿').inputValue(),'')
      await adapter.resize(ui,width)
      if(probe)return {入口:true}
      // 先就绪再受理负载编号。只有实际进程均同时停在本轮环回请求时，宿主才提交 1 或 4。
      send({ready:true})
      const samples=[]
      // 只接受三种循环次序，使每种负载各占一次首位。不得从管道携带输出目录或任意并发数。
      const pending=new Set(['0','1','4'])
      while(pending.size) {
        const cmd=await lines.next()
        assert.ok(!cmd.done&&pending.delete(cmd.value))
        const n=Number(cmd.value)
        samples.push(await measure(ui,pack,n,adapter.idle))
        send({done:n})
      }
      assert.ok(orders.includes(samples.map(row=>row.并发).join('')))
      return {启动至可编辑毫秒:elapsed,实测:samples}
    })
  } finally {channel?.close()}
}

/** 只运行静态验包输入树的独立副本，既不打开 MSI 也不操作已安装应用。两次启动均由入口强制创建新资料库。 */
async function trial() {
  const pack={...installerTree(),isolatedEntry:true}
  try {
    const manifest=complete(manifestOf(dirname(pack.executablePath)))
    // 只在本轮全部文件与已核清单相同时测量，不能用不同版本的普通目录包冒充测试安装输入。
    const index=resolve('docs/evidence/p4-win-msi-checked/manifest.json')
    assert.ok(JSON.stringify(manifest)===JSON.stringify(JSON.parse(readFileSync(index,'utf8'))))
    const adapter=await import('./win-window.mjs')
    const result=await observe(pack,adapter)
    if(probe)return send(result)
    // 再开时禁用旧资料。此次策略不承诺安装后的持久化，旧稿不得被新测试环境捞回。
    await adapter.inWindow(pack,async ui=>{
      await ready(ui)
      assert.equal(await ui.field('草稿').inputValue(),'')
      return {}
    })
    // 回执由外层全部通过后取证。夹具只在自己的临时根，不主动触发真实模型。
    const next=await publishGate()
    if(next)saveScreenshots(pack,result.实测)
    send({窗口:result,重开使用新库:true})
  } finally {pack.release()}
}

/** 使用安装核验端的工厂启动全新样本。重开仍用同一安装原件和另一空库，不能从命令行指定程序或资料位置。 */
async function installedTrial() {
  const {withInstalledTrial}=await import('./win-installed.mjs')
  const adapter=await import('./win-window.mjs')
  // 样本根只在当前控制进程内传递。工厂会在闭窗后复核安装位置和清单，全部通过才允许发送测量。
  const {runs,counts,report,files}=await withInstalledTrial(async fresh=>{
    const pack=fresh()
    assert.equal(pack.trial,true)
    const result=await observe(pack,adapter)
    if(probe)return {result}
    // 为与原负载基线一致，第二次只检查独立的新库。原库草稿恢复由实窗专项验证。
    const other=fresh()
    assert.equal(other.trial,true)
    assert.equal(other.executablePath,pack.executablePath)
    for(const key of ['root','profile','database'])assert.notEqual(other[key],pack[key])
    // 只校验隔离重开，避免把另一个启动过程混入主体的可编辑耗时。
    await adapter.inWindow(other,async ui=>{
      await trialHome(ui,true)
      assert.equal(await ui.field('草稿').inputValue(),'')
      return {}
    })
    return {root:pack.root,result}
  })
  // 试探只验证一窗，不形成任何性能基线。正式测量两个新库均应恰好消费一次启动许可。
  assert.deepEqual(counts,{profiles:probe?1:2,starts:probe?1:2})
  const proof={安装包摘要:report.校验.msiSha256,清单摘要:report.清单摘要,逐件一致:files,
    新建配置:counts.profiles,启动次数:counts.starts}
  if(probe)return send({...runs.result,安装核对:proof})
  // 本轮先交原始读数；宿主确认无错档、无异常计数且所有环回进程退出后才会下发存图许可。
  const receipt={窗口:runs.result,重开使用新库:true,安装核对:proof}
  const save=await publishGate({closed:true,receipt})
  if(save)saveScreenshots(runs,runs.result.实测)
  send({archived:save})
}

/** 发送关窗通知，实装另附原件和测量回执。仅在宿主核准后返回存图标记，断管或格式异常不写仓库。 */
async function publishGate(message={closed:true}) {
  const lines=createInterface({input:process.stdin,crlfDelay:Infinity})
  try {
    send(message)
    const row=await lines[Symbol.asyncIterator]().next()
    assert.ok(!row.done&&['archive','check'].includes(row.value))
    return row.value==='archive'
  } finally {lines.close()}
}

/** 以实测顺序选择固定组别，三张图片写入全新证据目录，任何已有目录或额外用户数据都不得覆盖。 */
function saveScreenshots(pack,rows) {
  const order=rows.map(row=>row.并发).join('')
  assert.ok(orders.includes(order))
  const prefix=installed?'p4-win-single-load':'p4-win-load'
  const root=resolve('docs/evidence',prefix+(order===orders[0]?'':'-'+order))
  assert.equal(realpathSync.native(dirname(root)),dirname(root))
  // 固定目录一经创建便不可重用，所以归档前要再核实全部原图，不能只凭已通过的第一张图占位。
  const inputs=[0,1,4].map(n=>[join(pack.root,'试样'+n,temp),join(root,'中文草稿-'+n+'.png')])
  for(const [file] of inputs)checkImage(file,width)
  mkdirSync(root)
  for(const [file,target] of inputs)copyFileSync(file,target,constants.COPYFILE_EXCL)
}

try {
  // 仅允许固定开关，拒绝多余参数或重复选项。两种入口都不接受使用者指定的路径。
  assert.ok(flags.every(flag=>['--installed','--probe'].includes(flag))&&new Set(flags).size===flags.length)
  if(installed)await installedTrial()
  else await trial()
} catch(error) {
  // 错误只报告脚本行号和预置阶段，不复制页面内容、截图、系统地址或外部进程返回。
  const location=error.stack?.match(/(?:win-[a-z-]+\.mjs):(\d+):\d+/)?.[0]??'WINDOW'
  console.error(location)
  process.exitCode=1
}
