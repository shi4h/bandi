import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname,join} from 'node:path'
import {build} from 'esbuild'
import {passedChecks} from './suite-report.mjs'
import {createTestDirectory} from './test-directory.mjs'

// 缺少二进制时 electron 的默认入口会联网下载。离线复验只使用已经安装好的项目运行时。
const require=createRequire(import.meta.url)
const installed=dirname(require.resolve('electron'))
const electron=join(installed,'dist',readFileSync(join(installed,'path.txt'),'utf8').trim())
const suites=[
  'planRules','briefOrder','briefAccess','briefProjection','leadTasks','memoryRules','feedback',
  'briefService','briefIsolation','briefStage','briefSampleTest','planWork','queueFailure','queueEdges',
  'taskSources','document','review','local','checkoutFiles'
]

// 仅本次子进程使用隔离目录。新建库、样本及编译产物随本轮回收，避开已有验收记录。
const {root,env,cleanup}=createTestDirectory('bandi-w20-',{alwaysIsolate:true})
try {
  await build({entryPoints:suites.map(name=>'tests/'+name+'.ts'),platform:'node',target:'node24',
    bundle:true,outdir:root,outExtension:{'.js':'.cjs'},external:['electron','node-pty']})
  const files=suites.map(name=>join(root,name+'.cjs'))
  const result=spawnSync(electron,['--test','--test-concurrency=2','--test-reporter=spec',...files],{
    env:{...process.env,Path:'',PATH:'',...env,ELECTRON_RUN_AS_NODE:'1',
      BANDI_QUEUE_FAILURE:'',FORCE_COLOR:'0'},
    stdio:['ignore','pipe','inherit'],encoding:'utf8'
  })
  if (result.error) throw result.error
  process.stdout.write(result.stdout)
  process.exitCode=result.status??1
  // Node 跳过用例时也可能正常退出。复用专项校验，只有实际通过数与总数相等才交付成功。
  if (result.status===0) passedChecks(result.stdout)
} finally {
  cleanup()
}
