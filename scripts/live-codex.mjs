import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {dirname,join,relative,resolve} from 'node:path'
import {build} from 'esbuild'
import electron from 'electron'

const mac=process.platform==='darwin'

/** 返回当前 Python、Node 和问答客户端位置的 JSON 字符串，依赖缺失返回空串。启动时只定位程序。 */
function runtime() {
  const locate=String.raw`
import json,sys
from pathlib import Path
from scripts.codex_selected import question_binary, question_entry
print(json.dumps(dict(home=str(Path.home()),python=sys.executable,cli=str(question_entry().parent),
                      binary=str(question_binary()))))
`
  // Mac 系统 python3 可能早于 3.11，按 PATH 查找已安装且具备 tomllib 的解释器。
  const candidates=mac?['python3','python3.14','python3.13','python3.12','python3.11']:['python.exe']
  for (const python of candidates) {
    try {
      const body=execFileSync(python,['-B','-X','utf8','-c',locate],{encoding:'utf8',
        stdio:['ignore','pipe','ignore'],timeout:10000,windowsHide:true})
      return JSON.stringify({...JSON.parse(body),node:dirname(process.execPath),repo:resolve('.')})
    } catch { /* 只在本机寻找可用解释器，全部缺失时仍可查看草稿。 */ }
  }
  return ''
}

/** 返回手动问答专用目录（string）。首次创建标志，重开核实标志、数据库及辅助文件，路径异常时拒绝启动。 */
function userProfile() {
  const base=mac?join(homedir(),'Library','Application Support'):process.env.LOCALAPPDATA
  if (mac&&relative(base,realpathSync.native(base))) throw Error('PROFILE')
  const profile=join(base,'Bandi-Codex-Fiction-v1')
  const marker=join(profile,'fiction.scope')
  if (!existsSync(profile)) {
    mkdirSync(profile)
    writeFileSync(marker,'bandi-codex-fiction-1',{flag:'wx'})
  }
  // 仅验目录标记会漏掉被单独替换成链接的库。服务启动可能收紧未结束尝试，必须在打开 SQLite 前拒绝。
  if (!lstatSync(profile).isDirectory()||relative(profile,realpathSync.native(profile))) throw Error('PROFILE')
  for (const file of [marker,...['','-wal','-shm','-journal'].map(suffix=>join(profile,'bandi-p1.sqlite'+suffix))]) {
    const info=lstatSync(file,{throwIfNoEntry:false})
    if (info&&(!info.isFile()||info.nlink!==1||relative(file,realpathSync.native(file)))) throw Error('PROFILE')
  }
  // 无标记的同名目录不自动补标记或回退到已有业务库。
  if (readFileSync(marker,'utf8')!=='bandi-codex-fiction-1') throw Error('PROFILE')
  return profile
}

/** 在 folder（string）构建绑定 profile（string）的应用，返回 Promise<void>。workbench（boolean）仅为问答工作台启用组织和本地队列。 */
async function application(folder,profile,workbench) {
  mkdirSync(folder)
  writeFileSync(join(folder,'package.json'),JSON.stringify({name:'bandi-codex',main:'main.cjs'}))
  cpSync(resolve('dist/ui'),join(folder,'ui'),{recursive:true})
  // 服务以外的构建不导入驱动和进程启动逻辑，One 的许可随服务打包保留。
  const define=workbench?{__ORG_PROFILE__:JSON.stringify(profile),__QUEUE_TRIAL__:'true',__WORKBENCH__:'"questions"'}:
    {__LIVE_PROFILE__:JSON.stringify(profile)}
  const options={bundle:true,platform:'node',target:'node24',outdir:folder,outExtension:{'.js':'.cjs'},
    define,external:['electron','node-pty'],logLevel:'silent'}
  await build({...options,entryPoints:['desktop/main.ts','desktop/preload.ts']})
  await build({...options,entryPoints:['desktop/service.ts'],inject:['scripts/workbench-setup.ts']})
}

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

/** 根据 args（string[]）启动手动单窗或指定验收，返回 Promise<void>。个人专用库可重开，同窗手动库仅本次有效。 */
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
    const temporary=verify||workbench
    const folder=join(root,'app'),profile=temporary?join(root,'profile'):userProfile()
    if (temporary) mkdirSync(profile)
    await application(folder,profile,workbench)
    // Electron 只得到程序位置和独立环境。运行目录与原生客户端的配置、历史和安装包分开。
    const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:root,TEMP:root,TMP:root,TMPDIR:root,
      USERPROFILE:root,HOME:root,APPDATA:root,LOCALAPPDATA:root,BANDI_CODEX_RUNTIME:runtime()}
    if (verify) return await measure({root,folder,profile,workbench,env:{...env,BANDI_CODEX_MEASURE:'1'}},mode)
    if (workbench) console.log('临时工作台退出后清理本次资料。项目队列为本地模拟，个人问答需单独验证。')
    console.log('仅限虚构资料。点击“验证第三方 Codex”会外发四题，可能计费。')
    const child=spawn(electron,['--user-data-dir='+profile,folder],{cwd:root,env,stdio:'ignore'})
    const [code]=await once(child,'exit')
    if (code!==0) throw Error('EXIT')
  } finally {
    // Mac 仅回收此次手动包及其中的临时工作台。个人专用库位于包外，验收保留各批证据。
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
