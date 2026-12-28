import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,relative} from 'node:path'
import {application} from './live-build.mjs'
import electron from 'electron'
import {runtime,userProfile} from './live-runtime.mjs'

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

/** 根据 args（string[]）启动手动单窗或指定验收，返回 Promise<void>。Mac 手动入口使用各自的持久库，自动验收使用新建临时库。 */
async function launch(args) {
  const [mode]=args
  if (mode==='--workbench'&&process.platform==='win32') {
    // Windows 使用原双仓控制器，由它继续核对手动、离线、验收与停止参数。
    const controller=spawn('python',['-B','-X','utf8','-m','scripts.workbench_live',...args.slice(1)],{stdio:'inherit'})
    const [code]=await once(controller,'exit')
    process.exitCode=code??1
    return
  }
  const supported=process.platform==='win32'||(mac&&process.arch==='arm64')
  const workbench=mac&&(mode==='--workbench'||mode==='--verify-workbench')
  const verify=['--verify','--stop','--long'].includes(mode)||mac&&mode==='--verify-workbench'
  if (!supported||args.length>1||(args.length&&!verify&&!workbench)) throw Error('UNSUPPORTED')
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'bandi-live-')))
  const created=lstatSync(root,{bigint:true})
  try {
    const folder=join(root,'app'),profile=verify?join(root,'profile'):userProfile(workbench)
    if (verify) mkdirSync(profile)
    await application(folder,profile,workbench,verify)
    // Electron 只得到程序位置和独立环境。运行目录与原生客户端的配置、历史和安装包分开。
    const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:root,TEMP:root,TMP:root,TMPDIR:root,
      USERPROFILE:root,HOME:root,APPDATA:root,LOCALAPPDATA:root,BANDI_CODEX_RUNTIME:runtime()}
    if (verify) return await measure({root,folder,profile,workbench,env:{...env,BANDI_CODEX_MEASURE:'1'}},mode)
    if (workbench) console.log('OnCue 工作台已启动。项目智能体使用本机客户端的登录与模型配置，可能计费。')
    else console.log('仅限虚构资料。点击“验证第三方 Codex”会外发四题，可能计费。')
    const child=spawn(electron,['--user-data-dir='+profile,folder],{cwd:root,env,stdio:'ignore'})
    const [code]=await once(child,'exit')
    if (code!==0) throw Error('EXIT')
  } finally {
    // Mac 仅回收此次手动包。工作台和个人专用库均位于包外，验收保留各批证据。
    if (mac&&!verify) {
      const current=lstatSync(root,{bigint:true})
      if (current.dev!==created.dev||current.ino!==created.ino||realpathSync.native(root)!==root) throw Error('PROFILE')
      rmSync(root,{recursive:true,maxRetries:3})
    }
  }
}

try {await launch(process.argv.slice(2))}
catch {
  console.error('未完成本轮单窗问答，请核对本机构建和客户端。未自动重试。')
  process.exitCode=1
}
