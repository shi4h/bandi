import {build} from 'esbuild'
import {execFileSync,spawnSync} from 'node:child_process'
import {realpathSync} from 'node:fs'
import electron from 'electron'
import {localGitTool} from './file-tools.mjs'
import {windowsWorkbench} from './live-build.mjs'
import {createTestDirectory} from './test-directory.mjs'

// /usr/bin 下的开发工具启动器可能请求安装。只核验已安装的 Apple 命令行工具，允许 Python 在包内链接到实体程序。
function macTestTool(name) {
  const root='/Library/Developer/CommandLineTools/'
  const options={cwd:'/',timeout:3000,killSignal:'SIGKILL',maxBuffer:4096,encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{PATH:'',HOME:'/var/empty',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:''}}
  try {
    const path=realpathSync.native(root+'usr/bin/'+name)
    if(!path.startsWith(root))return ''
    const requirement='-R=anchor apple and identifier "com.apple.'+name+'"'
    execFileSync('/usr/bin/codesign',['--verify','--strict',requirement,path],options)
    const args=name==='git'?['--version']:['-I','-S','-B','--version']
    const version=execFileSync(path,args,options)
    if(version.startsWith(name==='git'?'git version ':'Python 3.'))return path
  } catch {
    // 缺少工具、签名不符或探测超时均交由原用例报告跳过。
  }
  return ''
}

// 系统 Node 可能没有 SQLite，使用已安装的 Electron 同款运行时，不启动应用或打开用户目录。
const suites=['local','input','admission','readonly','events','history','accept','delivery','send','task','memory','dispatch','taskSources','memoryInput','memoryStop','memoryRules','cardReceipts','quick','document','taskDesk','taskProof','taskTrial','versions','feedback','revision','review','exportFile','export']
// 同一项目快速重选也必须等旧访次退出，避免重复撤权。只加入全量回归，保持历史专项统计口径。
suites.push('projectIndex','orgWork','organization','lead','leadTasks','projectLeave.test')
suites.push('planRules','planWork','planService','planRequest','plan')
suites.push('queueMeter','queueSource','queueResources','queueRace','queueFailure','queueEdges','queueRecovery','nativeTurn.test')
suites.push('inboxPersonal','inboxProjects','inboxService')
const brief=['briefOrder','briefAccess','briefProjection','briefSampleTest','briefIsolation','briefService','briefStage']
const checkout=['checkoutFiles','checkoutGit','manualTerminal','checkoutService','checkoutHost']
const approval=['authContext','authLocal','authService','authRecovery','authProjection','authQueue']
const reviews=['reviewSnapshot','reviewChecks','reviewSession','reviewQueue','reviewInbox','reviewLogin','reviewExport','reviewDrift',
  'projectReview.test','projectDelivery.test','projectHandoff.test']
const dual=['providerInstances','liveCodex','projectTracking','dualAdmission','dualProject','projectCodex','projectChange.test','projectSelection.test']
const recovery=['recoveryImpact','recoveryQueue','recoveryExit','recoveryLocation']
// 只有明确要求归档才收集脱敏场景，日常测试不改写记录。审批与只读文件演练分别统计实测项。
const briefReport=process.argv.includes('--brief-report'),fileReport=process.argv.includes('--file-report')
const authReport=process.argv.includes('--auth-report')
const reviewReport=process.argv.includes('--review-report')
const dualReport=process.argv.includes('--dual-report')
const recoveryReport=process.argv.includes('--recovery-report')
const report=briefReport||fileReport||authReport||reviewReport||dualReport||recoveryReport
const fileOnly=fileReport||process.argv.includes('--file'),authOnly=authReport||process.argv.includes('--auth')
const reviewOnly=reviewReport||process.argv.includes('--review')
const dualOnly=dualReport||process.argv.includes('--dual')
const recoveryOnly=recoveryReport||process.argv.includes('--recovery')
// 研发复核用全新的双仓任务。个人文档的同名验收测试仍在原清单中，不能混入本批统计。
const groups=[briefReport&&brief,fileOnly&&checkout,authOnly&&approval,reviewOnly&&reviews,dualOnly&&dual,recoveryOnly&&recovery].filter(Boolean)
if(groups.length>1)throw Error('请分开运行各专项，避免混合验证范围。')
// Windows 命名管道专项只在本机全量回归运行，避免影响其他平台与既有专项证据计数。
const windows=process.platform==='win32'?['windowsClients','cliProcess','agentWorkspaceGit','nativeCheckout','nativeQueue','nativeDelivery','nativeStringCheck','nativeReviewEvidence','nativeReview','nativeReply','nativeControl','nativeFileApproval','nativeApproval','nativePersonalMemory','agentIntent','winParallel.test','w20Roots','w20Delivery.test','w20DeliveryLocal.test',
  'w20DeliveryReading.test','w20DeliveryChoice.test','w20DeskDelivery.test','w20Transfer.test','w20ReceiveDesk.test','w20Platform.test','w20ChatIsolation.test','w20Document.test','w20Exit','w20ReadingPersonal.test','w20LoginForm.test',
  'w20QueueReason.test','w20Permit.test','w20PlanRuleReview.test']:[]
const selected=groups[0]??[...suites,...brief,...checkout,...approval,...reviews,...dual,...recovery,...windows]
// 仅 Mac 默认全量测试补齐合成仓工具。Python 只供依赖 Git 的 DUAL-01 虚构对端使用。
let git=briefReport||authOnly||dualOnly||recoveryOnly?'':localGitTool()
const toolEnv={}
if(process.platform==='darwin'&&!groups.length){
  git=macTestTool('git')
  toolEnv.BANDI_TEST_PYTHON=git?macTestTool('python3'):''
}
await build({entryPoints:selected.map(name=>'tests/'+name+'.ts'),platform:'node',target:'node24',
  bundle:true,outdir:'dist/tests',outExtension:{'.js':'.cjs'}})
// 真实本机策略只能在独立构建中启用。仅全量包含该套离线实例测试，其他套件不可沿用它的能力标记。
if(process.platform==='win32'&&!groups[0]){
  await build({entryPoints:['tests/nativeDocument.ts','tests/nativeRuns.ts','tests/nativeClientScan.ts'],platform:'node',target:'node24',bundle:true,
    outdir:'dist/tests',outExtension:{'.js':'.cjs'},define:windowsWorkbench()})
  selected.push('nativeDocument','nativeRuns','nativeClientScan')
}
// 文件读取和进程探针会替换内置方法。以文件为单位隔离进程，最多四个并行，不共享库或模拟状态。
const files=selected.map(name=>'dist/tests/'+name+'.cjs')
// 版本对照测试只在新建的合成目录内运行，不触碰本机真实客户端。工作线程使用原始模块向临时目录复制测试对象。
if (selected.includes('dualProject')) files.push('scripts/test-dual-tools.mjs')
const area=createTestDirectory('bandi-test-')
let result
try {
  result=spawnSync(electron,['--test','--test-concurrency=4','--test-reporter=spec',...files],{
    env:{...process.env,...area?.env,...toolEnv,Path:'',PATH:'',BANDI_TEST_GIT:git,BANDI_TEST_NODE:process.execPath,ELECTRON_RUN_AS_NODE:'1'},
    stdio:report?'pipe':'inherit',encoding:'utf8'
  })
  process.exitCode=result.status??1
} finally {
  try {
    area?.cleanup()
  } catch(error) {
    // 测试成功时回收失败应阻止归档。测试已失败时保留原退出码和两份诊断。
    if(result?.status===0)throw error
    console.error('测试临时目录回收失败',error)
  }
}
if(report){
  process.stdout.write(result.stdout??'')
  // 子进程失败或异常退出时仅反馈结果，不能用残缺输出覆盖上次完整记录。
  if(result.status!==0)process.stderr.write(result.stderr??'')
  else if(recoveryReport)(await import('./suite-report.mjs')).recordSuite(result.stdout,'p4-recovery')
  else if(dualReport)(await import('./suite-report.mjs')).recordSuite(result.stdout,'p3-dual')
  else if(reviewReport)(await import('./suite-report.mjs')).recordSuite(result.stdout,'p3-review')
  else if(authReport)(await import('./suite-report.mjs')).recordSuite(result.stdout,'p3-auth')
  else if(fileReport)(await import('./file-report.mjs')).recordChecks(result.stdout,!!git)
  else (await import('./brief-report.mjs')).recordChecks(result.stdout)
}
