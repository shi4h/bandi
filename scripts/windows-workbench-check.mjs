import {spawnSync} from 'node:child_process'
import {constants,copyFileSync,lstatSync,mkdirSync,mkdtempDisposableSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {checkTrialProfile,checkWindowsDirectory,windowsEnvironment,windowsWorkbench} from './live-runtime.mjs'
import {isolatedPaths} from './org-sample.mjs'

const args=['--workbench','--native']
const repo=resolve(import.meta.dirname,'..')

/** 临时安装根还会作为唯一的 PATH 项，禁止分隔符或父级跳转。 */
export function checkParent(parent) {
  windowsEnvironment(parent,{LOCALAPPDATA:parent})
  if(parent.includes(';'))throw Error('PROFILE')
  checkWindowsDirectory(parent)
}

/** 只查本批已关闭的库，缺表或曾有一次尝试都不通过。 */
function checkEmpty(file,tables) {
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    for(const table of tables) {
      if(db.prepare('SELECT 1 FROM '+table+' LIMIT 1').get())throw Error('ACTIVITY')
    }
  } finally {db.close()}
}

/** 使用固定 npm 入口布局。回执仅记录探测类别，任何业务参数都直接失败。 */
function installProbe(root,bin) {
  const folder=join(bin,'node_modules/@google/gemini-cli/bundle')
  mkdirSync(folder,{recursive:true})
  copyFileSync(process.execPath,join(bin,'node.exe'),constants.COPYFILE_EXCL)
  writeFileSync(join(folder,'gemini.js'),
    String.raw`const {appendFileSync}=require('node:fs')
const {basename}=require('node:path')
const cwd=process.cwd()
const valid=process.argv.length===3&&process.argv[2]==='--version'&&process.env.CI==='1'&&
  basename(cwd).startsWith('bandi-client-version-')&&['USERPROFILE','HOME','TEMP'].every(key=>process.env[key]===cwd)
appendFileSync(${JSON.stringify(join(root,'probes'))},valid?'version\n':'rejected\n')
if(!valid)process.exit(1)
console.log('0.0.0-c11')
`,{flag:'wx'})
}

/** 只使用本轮新目录。启动、回查和清理均不能传入用户目录。 */
export function workbenchTrial() {
  const parent=tmpdir()
  if(process.platform==='win32')checkParent(parent)
  const area=mkdtempDisposableSync(join(realpathSync.native(parent),'oncue-c11-'))
  const root=area.path,created=lstatSync(root,{bigint:true})
  function verifyRoot() {
    const current=lstatSync(root,{bigint:true})
    if(!current.isDirectory()||current.dev!==created.dev||current.ino!==created.ino||
      current.birthtimeNs!==created.birthtimeNs||realpathSync.native(root)!==root)throw Error('ROOT')
  }
  function remove() {
    verifyRoot()
    area.remove()
  }
  function check(result) {
    if(result.error||result.signal!==null||result.status!==0)throw Error('EXIT')
    verifyRoot()
    const profile=checkTrialProfile(root)
    const probes=join(root,'probes'),info=lstatSync(probes)
    if(!info.isFile()||info.nlink!==1||info.size>4096)throw Error('PROBE')
    const log=readFileSync(probes,'utf8')
    if(!/^(version\n){2,}$/.test(log))throw Error('PROBE')
    const settings=join(profile,'personal-engine.json')
    if(!lstatSync(settings,{throwIfNoEntry:false})||JSON.parse(readFileSync(settings,'utf8')).choice!=='Gemini')throw Error('CHOICE')
    checkEmpty(join(profile,'bandi-p2.sqlite'),['attempts','chat_history','queue_items','queue_attempts','queue_calls'])
    checkEmpty(join(profile,'local-projects-v1.sqlite'),['jobs','agent_traces','sessions'])
    return log.trim().split('\n').length
  }
  try {
    verifyRoot()
    const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,ProgramFiles:root,TMPDIR:root}
    for(const key of isolatedPaths)env[key]=root
    env.PATH=join(root,'nodejs')
    installProbe(root,env.PATH)
    return {env,check,remove}
  } catch(error) {
    remove()
    throw error
  }
}

function run() {
  if(process.argv.length!==2)throw Error('ARGS')
  windowsWorkbench(args,process.platform,process.arch)
  if(!lstatSync(join(repo,'dist/ui/index.html'),{throwIfNoEntry:false})?.isFile())throw Error('BUILD')
  const trial=workbenchTrial()
  try {
    console.log('Windows 原生实窗，合成客户端。仅操作设置，请勿输入、发送或添加项目。')
    console.log('设置 → 本机客户端。确认无默认、无中转，只有 Gemini v0.0.0-c11 可选。')
    console.log('点击重新检测，待完成后设 Gemini 为默认。关闭设置，点击标题栏退出。')
    const result=spawnSync(process.execPath,['scripts/live-codex.mjs',...args],{cwd:repo,env:trial.env,stdio:'ignore',shell:false})
    return trial.check(result)
  } finally {trial.remove()}
}

if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename) {
  try {
    const count=run()
    console.log('C11 机器检查通过。合成版本查询 '+count+' 次，已选 Gemini，调用记录 0，启动器退出码 0。')
  } catch(error) {
    const messages=new Map([
      ['ARGS','C11 不接受参数，请从仓库根目录直接运行。'],
      ['UNSUPPORTED','C11 需要 Windows x64 和 x64 Node。'],
      ['BUILD','请在仓库根目录先完成 npm.cmd --offline run build。'],
      ['EXIT','原生入口未正常退出，请核对本地构建、Electron 和退出方式。'],
      ['PROBE','版本查询次数不足或出现其他调用。'],
      ['CHOICE','未选择合成 Gemini。'],
      ['ACTIVITY','本轮存在会话或调用记录。']
    ])
    console.error(messages.get(error.message)??'C11 未通过，请核对临时目录、客户端选择、验收记录和回收状态。')
    process.exitCode=1
  }
}
