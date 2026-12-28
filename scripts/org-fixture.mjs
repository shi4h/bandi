import {cpSync,existsSync,lstatSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {build} from 'esbuild'
import electron from 'electron'
import {_electron} from 'playwright'
import {copyTerminalRuntime} from './terminal-runtime.mjs'
import {prepareFileSample} from './file-sample.mjs'
import {localGitTool} from './file-tools.mjs'
import {orgSample} from './org-sample.mjs'

/** 将本地构建复制到新包，先核对入口及其直接资源。构建清空输出时可能复制到空目录，不能等启动超时才报错。 */
function copyInterface(folder) {
  const source=resolve('dist/ui'),target=join(folder,'ui')
  const missing='演练包的页面或资源不完整。请等 npm run build 成功后再运行实窗验证。'
  if (!existsSync(join(source,'index.html'))) throw Error(missing)
  cpSync(source,target,{recursive:true})
  // 以副本为准，避免源目录在复制期间切换版本。只检查本仓构建生成的本地脚本和样式，不请求其他资源。
  const entry=join(target,'index.html')
  if (!existsSync(entry)) throw Error(missing)
  const paths=[...readFileSync(entry,'utf8').matchAll(/(?:src|href)="\.\/(assets\/[\w.-]+\.(?:js|css))"/g)]
  if (!paths.some(([,path])=>path.endsWith('.js'))||paths.some(([,path])=>!existsSync(join(target,path)))) throw Error(missing)
}

/** 单独编译审批服务。只有新建的项目提议包持有一次性管道，主进程和预载无法生成申请或发起投递。 */
async function bundle({folder,define,approval,delivery,plugins,project,workbench}) {
  const entries=['desktop/main.ts','desktop/preload.ts','desktop/orgWork.ts','desktop/leadTasks.ts','desktop/planWork.ts']
  const service='desktop/service.ts'
  const options={outdir:folder,outExtension:{'.js':'.cjs'},define,
    bundle:true,platform:'node',target:'node24',external:['electron','node-pty']}
  if(workbench){
    const {buildWorkbench}=await import('./workbench-build.mjs')
    return buildWorkbench({options,entries,service,plugins})
  }
  if (!approval) return build({...options,entryPoints:[...entries,service],plugins})
  // 审批开关为编译期常量，造样函数只在本包服务中可解析，不能由窗口或运行时环境开启。
  await build({...options,entryPoints:entries})
  if (project) {
    // 两段随机量只供本次本机进程握手，既无第三方配置也没有模型权限。仅注入服务，不复用问答提供方。
    const isolated={...define,__PROJECT_TRIAL__:'true',__PROJECT_CHANNEL__:JSON.stringify(project)}
    return build({...options,define:isolated,entryPoints:[service],inject:['tests/projectInject.ts'],plugins})
  }
  const inject=delivery?'tests/reviewInject.ts':'tests/authInject.ts'
  await build({...options,entryPoints:[service],inject:[inject],plugins})
}

/** 单独准备本轮空包和虚构资料。预检、审批、交付、独立提议使用各自的造样入口，不复用旧库或历史回合。 */
export async function prepareFixture({queue=false,plugins=[],checkout=false,noGit=false,approval=false,delivery=false,dualFiles=false,recovery=false,project,workbench=false}={}){
  if(workbench&&(!project||!delivery||!process.env.BANDI_CODEX_RUNTIME))throw Error('缺少同窗专用宿主')
  if (project&&(!approval||dualFiles||recovery||noGit||typeof delivery!=='boolean'||typeof project!=='string'||!/^([a-f0-9]{48})\.[a-f0-9]{48}$/.test(project)))
    throw Error('受控提议必须使用当前独立审批包与全新本机通道')
  if (dualFiles&&(!checkout||queue||approval||delivery||noGit||plugins.length)) throw Error('双引擎预检需要无执行端的独立双仓包')
  approval=approval||delivery
  queue=queue||approval
  checkout=checkout||approval
  // 与打包实窗共用基础造样；审批、恢复、队列和检出仍由当前构建选项独立控制。
  const {root,profile,folder,sample,env}=orgSample()
  const database=join(profile,delivery?'bandi-p3-review.sqlite':approval?'bandi-p3-auth.sqlite':'bandi-p2.sqlite')
  const define={__ORG_PROFILE__:JSON.stringify(profile),__QUEUE_TRIAL__:JSON.stringify(queue)}
  // 只在独立恢复包中保留每扇窗的最小位置引用。与旧包各用新目录，不读取其他窗口或真实应用的存储。
  if (recovery) define.__RECOVERY_TRIAL__='true'
  if (approval) define.__AUTH_TRIAL__='true'
  const git=checkout&&!noGit?localGitTool():''
  // 两仓交接必须有可核实的实际基线，缺工具就停止本批样本，不降级为手写版本或调用其他程序。
  if ((delivery||dualFiles||project)&&!git) throw Error('无法核实双仓基线，请检查本机 Git。')
  if (delivery) define.__DELIVERY_TRIAL__='true'
  // 仅显式提供独立通道和双仓时使用新流程。主进程只知道等待时限有别，随机通道本身仍仅随服务编译。
  const projectDelivery=!!project&&delivery
  if (projectDelivery) define.__PROJECT_DELIVERY__='true'
  // 只在本轮新建的目录造样。手动终端运行文件随专用包复制，不修改本地软件、原仓和普通预览。
  // 双引擎预检只复用 W15 的模板备注与 W16 的服务仓库。以上编译开关和建库选择仍保持关闭。
  const paths=checkout?prepareFileSample({sample,root,git,approval:approval||dualFiles,delivery:delivery||dualFiles||!!project,projectDelivery}):undefined
  if (checkout) {
    copyTerminalRuntime(folder)
    Object.assign(define,{__FILE_ROOT__:JSON.stringify(sample),__FILE_GIT__:JSON.stringify(git)})
  }
  // 普通应用不带组织试验资格，测试包也不能选用已有资料库。
  writeFileSync(join(folder,'package.json'),JSON.stringify({name:'bandi-org-test',main:'main.cjs'}))
  copyInterface(folder)
  // 本机定位和一次性通道仅交给本次宿主。固定构建不写入安装位置、临时目录或本次随机握手。
  if(workbench)Object.assign(env,{BANDI_CODEX_RUNTIME:process.env.BANDI_CODEX_RUNTIME,
    BANDI_PROJECT_CHANNEL:project,BANDI_WORKBENCH_GIT:git,...(process.env.BANDI_CODEX_MEASURE==='1'?{BANDI_CODEX_MEASURE:'1'}:{})})
  await bundle({folder,define,approval,delivery,plugins,project,workbench})
  return {root,folder,sample,profile,paths,git:!!git,database,queue,env}
}

/** 按原演练选项启动本轮开发窗口。返回样本和受限重开入口，安装形态验证只共用准备阶段。 */
export async function fixture(options={}){
  const {root,folder,sample,profile,paths,git,database,queue,env}=await prepareFixture(options)
  /** 只允许重开本函数刚创建的试验包，绝不接受外部传入的配置路径或切换到普通应用。 */
  async function launch() {
    if (![root,folder,profile].every(path=>lstatSync(path).isDirectory())) throw Error('试验目录已变化')
    return _electron.launch({executablePath:electron,args:['--user-data-dir='+profile,folder],env})
  }
  const app=await launch()
  // 关闭后 Playwright 会销毁应用控制实例。提前保留本次进程的只读退出依据，避免再从已销毁实例取句柄。
  const original=app.process()
  let reopened=false
  /** 原进程已退出才允许本次试验重开一次。绝不沿用外部目录或另一个运行中的服务。 */
  async function reopen() {
    if (!queue||reopened||original.exitCode===null) throw Error('需先结束本轮队列窗口并保留原试验库')
    // 审批包不探测旧队列库，也不接受指向另一份库的软硬链接。
    const info=lstatSync(database,{throwIfNoEntry:false})
    if (!info?.isFile()||info.nlink!==1)
      throw Error('需先结束本轮队列窗口并保留原试验库')
    reopened=true
    return launch()
  }
  return {app,profile,folder,sample,root,reopen,paths,git:!!git,database,...(options.project&&options.delivery?{projectDelivery:true}:{})}
}
