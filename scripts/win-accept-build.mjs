import {build} from 'esbuild'
import {basename} from 'node:path'
import {build as buildPage} from 'vite'
import {witness} from './auth-proof.mjs'

// 主入口消费许可之后才允许取本轮目录。即使直接装载服务，也不能根据缺省设置打开日常库。
const guard=String.raw`
const paths=require('node:path'),rootPath=process.env.PATH
if(!rootPath||!/^bandi-org-[a-z0-9]{6}$/i.test(paths.basename(rootPath))||
   rootPath!==process.env.TEMP||process.env.BANDI_W19_PROFILE!==paths.join(rootPath,'profile')||
   process.env.BANDI_W19_SAMPLE!==paths.join(rootPath,'商城研发'))throw Error('同窗范围不符')
const appProfile=paths.join(rootPath,'profile'),sampleRoot=paths.join(rootPath,'商城研发')
`
// 仅服务获得随机通道与工具位置，任何一个非法字段都会终止本次启动。空载绝不能退回演练调度。
const serviceGuard=guard+String.raw`
const parts=/^(base|bench|p[0124]):([a-f0-9]{48}\.[a-f0-9]{48})$/.exec(process.env.BANDI_PROJECT_CHANNEL)
const gitTool=process.env.BANDI_WORKBENCH_GIT||''
delete process.env.BANDI_PROJECT_CHANNEL
delete process.env.BANDI_WORKBENCH_GIT
if(!parts||(parts[1]==='bench'?!paths.isAbsolute(gitTool):!!gitTool))throw Error('同窗宿主不符')
const [,trialRole,linkName]=parts
`

/** 固定四个入口，三档、并发、交付和故障复验均从同一组字节启动。原观察插件只数真实操作，不注入执行结果。 */
export async function acceptSources() {
  const options={platform:'node',target:'node24',bundle:true,write:false,logLevel:'silent',external:['electron','node-pty'],
    outdir:'dist',outExtension:{'.js':'.cjs'}}
  const define={__WORKBENCH__:'true',__QUEUE_TRIAL__:'true',__RECOVERY_TRIAL__:'true',__AUTH_TRIAL__:'true',
    __DELIVERY_TRIAL__:'true',__PROJECT_TRIAL__:'true',__PROJECT_DELIVERY__:'true',__WIN_ROLE__:'trialRole',
    __FILE_GIT__:'gitTool',__FILE_ROOT__:'sampleRoot',__ORG_PROFILE__:'appProfile',__PROJECT_CHANNEL__:'linkName'}
  // 预载只暴露原工作台已有能力，既不解析服务变量也不接受页面提供的程序入口或通道。
  const preload=await build({...options,entryPoints:['desktop/preload.ts'],
    define:{...define,__ORG_PROFILE__:'"trial"',__FILE_ROOT__:'"trial"'}})
  const main=await build({...options,entryPoints:['desktop/main.ts'],define,banner:{js:guard}})
  // 只注入服务，渲染进程无法选择任务数、题目、额度或审批结果。
  const service=await build({...options,entryPoints:['desktop/service.ts'],define,banner:{js:serviceGuard},
    inject:['scripts/win-accept-seed.ts','scripts/workbench-setup.ts'],plugins:[witness()]})
  const entry=await build({...options,entryPoints:{entry:'scripts/win-trial-entry.mjs'},format:'esm',
    outExtension:{'.js':'.mjs'},define:{__WIN_ACCEPTANCE__:'true'}})
  // 拒绝丢件、重件和多余入口。所有载荷来自本次构建内存，安装目录不接受任何后置拷贝。
  const files=new Map()
  for(const batch of [main,service,preload,entry])for(const file of batch.outputFiles) {
    const name=basename(file.path)
    if(files.has(name)||!file.contents.length)throw Error('同窗构建件异常')
    files.set(name,file.contents)
  }
  if(files.size!==4||['main.cjs','service.cjs','preload.cjs','entry.mjs'].some(name=>!files.has(name)))
    throw Error('同窗入口不完整')
  // 并行设计会话会重建共享 dist。此处独立从本轮 Vite 构建取件，不读、不写、不清空其他会话的产物。
  const {output}=await buildPage({build:{write:false},logLevel:'silent'})
  for(const part of output) {
    const name='ui/'+part.fileName
    const bytes=Buffer.from(part.type==='chunk'?part.code:part.source)
    if(files.has(name)||!bytes.length)throw Error('同窗页面文件异常')
    files.set(name,bytes)
  }
  return files
}
