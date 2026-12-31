import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,relative} from 'node:path'
import {application} from './live-build.mjs'
import {developmentWorkspace,liveMode,macElectron,nativeEnvironment,runtime} from './live-runtime.mjs'

const mac=process.platform==='darwin'

/** 只读本次临时验收计数，未经调用的阶段没有记录。用户入口不写此文件。 */
function meters(profile) {
  const file=join(profile,'meter.jsonl')
  return existsSync(file)?readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[]
}

/** 仅明确指定实窗验收才载入自动化。与手动入口共享服务、审批与实际投递，不为联测预填通过项。 */
async function measure(options,mode) {
  const stop=mode==='--stop',long=mode==='--long'
  const {profile,root}=options
  const {checkLiveWindow}=await import('./live-window.mjs')
  const count=()=>meters(profile).filter(m=>m.stage==='ask').length
  try {
    const result=await checkLiveWindow({...options,count,stop,long})
    // 断管时最后一题可能没有计量回报，不能把未取得用量视为未发送或零费用。
    if ((!stop&&count()!==(long?3:2))||(stop&&![2,3].includes(count()))||meters(profile).length!==count()+4)
      throw Error('COUNT')
    console.log(JSON.stringify(result))
    // 仅输出临时批次名以便在本机核验截图，不记录目录、身份和原始请求。
    console.log('核验批次',relative(tmpdir(),root))
    if (stop&&result.stop?.passed!==true) throw Error('UNKNOWN')
  } catch (error) {
    if (/^实窗未通过（[\u4e00-\u9fff]+）$/.test(error.message)) console.log(error.message)
    throw Error('WINDOW')
  } finally {
    console.log(JSON.stringify(meters(profile)))
    const rejected=join(profile,'blocked.log')
    if (existsSync(rejected)) console.log('拒绝阶段',readFileSync(rejected,'utf8').trim())
  }
}

/** 根据 args（string[]）启动原生工作台或指定的历史验证，返回 Promise<void>。普通问答与主窗共用本机客户端，不读中转运行时。 */
async function launch(args) {
  const {mode,workbench,verify}=liveMode(args)
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'bandi-live-')))
  const created=lstatSync(root,{bigint:true})
  try {
    const electron=mac&&!verify?macElectron(root):(await import('electron')).default
    const folder=join(root,'app')
    const {profile,offline}=verify?{profile:join(root,'profile'),offline:false}:developmentWorkspace(root,mode)
    if (verify) mkdirSync(profile)
    await application(folder,profile,workbench,verify,offline)
    // Electron 只得到程序位置和独立环境。运行目录与原生客户端的配置、历史和安装包分开。
    const env=verify?{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:root,TEMP:root,TMP:root,TMPDIR:root,
      USERPROFILE:root,HOME:root,APPDATA:root,LOCALAPPDATA:root,BANDI_CODEX_RUNTIME:runtime()}:nativeEnvironment(root)
    if (verify) return await measure({root,folder,profile,workbench,env:{...env,BANDI_CODEX_MEASURE:'1'}},mode)
    console.log(offline?'离线体验使用独立临时库，已关闭客户端发现，退出后清除本次项目关联、草稿及设置。':
      '正在启动本机多引擎工作台。请在设置中确认客户端和分工，仅使用虚构资料，可能计费。')
    const child=spawn(electron,['--user-data-dir='+profile,folder],{cwd:root,env,stdio:'ignore'})
    const [code]=await once(child,'exit')
    if (code!==0) throw Error('EXIT')
  } finally {
    // Mac 回收此次开发包和随包创建的体验库。日常专库位于包外，验收保留各批证据。
    if (mac&&!verify) {
      const current=lstatSync(root,{bigint:true})
      if (current.dev!==created.dev||current.ino!==created.ino||realpathSync.native(root)!==root) throw Error('PROFILE')
      rmSync(root,{recursive:true,maxRetries:3})
    }
  }
}

try {await launch(process.argv.slice(2))}
catch (error) {
  const messages=new Map([
    ['UNSUPPORTED','当前平台或启动参数不受支持。Intel Mac 仅支持 npm run live:workbench。'],
    ['TRANSLATED','请使用与 Apple 芯片匹配的原生 arm64 Node 和 Electron 启动工作台。'],
    ['EXPLICIT_WORKBENCH','离线体验请显式运行 BANDI_DISABLE_CLI=1 npm run live:workbench。'],
    ['ELECTRON_MISSING','缺少 Electron 的 path.txt 或本地程序。请在项目根目录手动运行 pnpm exec install-electron，可能需要联网下载。'],
    ['ELECTRON','本项目 Electron 不可用或版本、架构不匹配，请核对已安装的 '+process.arch+' 运行时。'],
    ['PROFILE','无法核实工作台数据目录或临时目录，请检查目录和文件身份。']
  ])
  const fallback=mac&&process.argv[2]==='--workbench'?'工作台未能正常启动或退出，请核对构建、运行时和数据目录权限。':
    '未完成本轮单窗问答，请核对本机构建和客户端。未自动重试。'
  console.error(mac&&messages.get(error.message)||fallback)
  process.exitCode=1
}
