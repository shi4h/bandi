import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,relative,resolve} from 'node:path'
import {build} from 'esbuild'
import electron from 'electron'

/** 只定位当前 Python、Node 和固定问答客户端。启动及查看草稿不读取凭据，不把位置打印到终端。 */
function runtime() {
  const locate=String.raw`
import json,sys,shutil
from pathlib import Path
from scripts.codex_selected import question_binary
print(json.dumps(dict(home=str(Path.home()),python=sys.executable,cli=str(Path(shutil.which('codex.cmd')).parent),
                      binary=str(question_binary()))))
`
  // 依赖缺失仍保留本地预览。只有验证按钮可以尝试启动外部问答控制器。
  try {
    const body=execFileSync('python.exe',['-B','-X','utf8','-c',locate],{encoding:'utf8',
      stdio:['ignore','pipe','ignore'],timeout:10000,windowsHide:true})
    return JSON.stringify({...JSON.parse(body),node:dirname(process.execPath),repo:resolve('.')})
  } catch {return ''}
}

/** 用户启动只持有此入口新建的独立资料库，重开核实专用标志。验收始终绕开该位置另建空库。 */
function userProfile() {
  const profile=join(process.env.LOCALAPPDATA,'Bandi-Codex-Fiction-v1')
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

/** 主进程、预载和服务锁定同一新目录。普通构建没有宿主注入点，页面无法动态打开真实通道。 */
async function application(folder,profile) {
  mkdirSync(folder)
  writeFileSync(join(folder,'package.json'),JSON.stringify({name:'bandi-codex',main:'main.cjs'}))
  cpSync(resolve('dist/ui'),join(folder,'ui'),{recursive:true})
  // 服务以外的构建不导入驱动和进程启动逻辑，One 的许可随服务打包保留。
  const options={bundle:true,platform:'node',target:'node24',outdir:folder,outExtension:{'.js':'.cjs'},
    define:{__LIVE_PROFILE__:JSON.stringify(profile)},external:['electron','node-pty'],logLevel:'silent'}
  await build({...options,entryPoints:['desktop/main.ts','desktop/preload.ts']})
  const setup=join(folder,'setup.ts')
  const source=JSON.stringify(resolve('desktop/providers/liveCodex.ts').replaceAll('\\','/'))
  writeFileSync(setup,'export {LiveCodex as __LIVE_SETUP__} from '+source,{flag:'wx'})
  await build({...options,entryPoints:['desktop/service.ts'],inject:[setup]})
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

/** 用户主动拉起个人单窗。专用库可重新打开，外部授权每次重新取得，任何故障不自动重启。 */
async function launch(args) {
  const verify=args.length===1&&['--verify','--stop','--long'].includes(args[0])
  if (process.platform!=='win32'||args.length&&!verify) throw Error('UNSUPPORTED')
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'bandi-live-')))
  const folder=join(root,'app'),profile=verify?join(root,'profile'):userProfile()
  if (verify) mkdirSync(profile)
  await application(folder,profile)
  // Electron 只得到程序位置和独立环境。运行目录与原生客户端的配置、历史和安装包分开。
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:root,TEMP:root,TMP:root,
    USERPROFILE:root,HOME:root,APPDATA:root,LOCALAPPDATA:root,BANDI_CODEX_RUNTIME:runtime()}
  if (verify) return measure({root,folder,profile,env:{...env,BANDI_CODEX_MEASURE:'1'}},args[0])
  console.log('仅限虚构资料。点击“验证第三方 Codex”会外发四题，可能计费。')
  const child=spawn(electron,['--user-data-dir='+profile,folder],{cwd:root,env,stdio:'ignore'})
  const [code]=await once(child,'exit')
  if (code!==0) throw Error('EXIT')
}

try {await launch(process.argv.slice(2))}
catch {
  console.error('未完成本轮单窗问答，请核对本机构建和客户端。未自动重试。')
  process.exitCode=1
}
