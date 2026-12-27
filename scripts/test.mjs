import {build} from 'esbuild'
import {spawnSync} from 'node:child_process'
import electron from 'electron'

// 系统 Node 可能没有 SQLite，使用已安装的 Electron 同款运行时，不启动应用或打开用户目录。
const suites=['local','input','admission','readonly','events','history','accept','delivery','send','task','memory','dispatch','taskSources','memoryInput','memoryStop','memoryRules','cardReceipts','quick','document','taskDesk','taskProof','taskTrial','versions','feedback','revision','review','exportFile','export']
suites.push('projectIndex','orgWork','organization','lead','leadTasks')
suites.push('planRules','planWork','planService','planRequest','plan')
suites.push('queueMeter','queueSource','queueResources','queueRace','queueFailure','queueEdges','queueRecovery')
suites.push('inboxPersonal','inboxProjects','inboxService')
await build({entryPoints:suites.map(name=>'tests/'+name+'.ts'),platform:'node',target:'node24',
  bundle:true,outdir:'dist/tests',outExtension:{'.js':'.cjs'}})
// 文件读取和进程探针会替换内置方法。以文件为单位隔离进程，最多四个并行，不共享库或模拟状态。
const files=suites.map(name=>'dist/tests/'+name+'.cjs')
const result=spawnSync(electron,['--test','--test-concurrency=4','--test-reporter=spec',...files],{
  env:{...process.env,Path:'',PATH:'',ELECTRON_RUN_AS_NODE:'1'},stdio:'inherit'
})
process.exitCode=result.status??1
