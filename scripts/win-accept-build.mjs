import {build} from 'esbuild'
import {basename} from 'node:path'
import {build as buildPage} from 'vite'
import {witness} from './auth-proof.mjs'
import {witness as candidateWitness} from './w20-delivery-witness.mjs'
import {briefProbe} from './w20-brief-probe.mjs'
import {historyBanner} from './w20-history-probe.mjs'
import {candidateRoles,needsGit} from './w20-roles.mjs'

// 主入口消费许可之后才允许取本轮目录。即使直接装载服务，也不能根据缺省设置打开日常库。
const guard=String.raw`
const paths=require('node:path'),rootPath=process.env.PATH
if(!rootPath||!/^bandi-org-[a-z0-9]{6}$/i.test(paths.basename(rootPath))||
   rootPath!==process.env.TEMP||process.env.BANDI_W19_PROFILE!==paths.join(rootPath,'profile')||
   process.env.BANDI_W19_SAMPLE!==paths.join(rootPath,'商城研发'))throw Error('同窗范围不符')
const appProfile=paths.join(rootPath,'profile'),sampleRoot=paths.join(rootPath,'商城研发')
`
// 仅服务获得随机通道与工具位置，任何一个非法字段都会终止本次启动。空载绝不能退回演练调度。
/** 从构建用途 w20 生成固定白名单。服务只接受已绑定的一条通道，同时复核当前角色是否有权得到 Git。 */
function serviceGuard(w20) {
  // 旧用途不认识 W20 的历史和目录组。专用服务与主入口分别核对，预加载永远看不到用途参数。
  const extra=w20?candidateRoles:[]
  const modes=['base','bench','p[0124]',...extra].join('|')
  const gitModes=JSON.stringify(['bench',...extra].filter(needsGit))
  return guard+String.raw`
const parts=/^(${modes}):([a-f0-9]{48}\.[a-f0-9]{48})$/.exec(process.env.BANDI_PROJECT_CHANNEL)
const gitTool=process.env.BANDI_WORKBENCH_GIT||''
delete process.env.BANDI_PROJECT_CHANNEL
delete process.env.BANDI_WORKBENCH_GIT
if(!parts||(${gitModes}.includes(parts[1])?!paths.isAbsolute(gitTool):!!gitTool))throw Error('同窗宿主不符')
const [,trialRole,linkName]=parts
`
}

/** 固定四个入口，三档、并发、交付和故障复验均从同一组字节启动。原观察插件只数真实操作，不注入执行结果。 */
export async function acceptSources(trial='accept') {
  const w20=trial==='w20'
  if(!w20&&trial!=='accept')throw Error('验收构建用途不明')
  const options={platform:'node',target:'node24',bundle:true,write:false,logLevel:'silent',external:['electron','node-pty'],
    outdir:'dist',outExtension:{'.js':'.cjs'}}
  const define={__W20_CANDIDATE__:String(w20),__W20_DELIVERY__:String(w20),__WORKBENCH__:'true',__QUEUE_TRIAL__:'true',__RECOVERY_TRIAL__:'true',__AUTH_TRIAL__:'true',
    __DELIVERY_TRIAL__:'true',__PROJECT_TRIAL__:'true',__PROJECT_DELIVERY__:'true',__WIN_ROLE__:'trialRole',
    __FILE_GIT__:'gitTool',__FILE_ROOT__:'sampleRoot',__ORG_PROFILE__:'appProfile',__PROJECT_CHANNEL__:'linkName'}
  // 预载只暴露原工作台已有能力，既不解析服务变量也不接受页面提供的程序入口或通道。
  const preload=await build({...options,entryPoints:['desktop/preload.ts'],
    define:{...define,__ORG_PROFILE__:'"trial"',__FILE_ROOT__:'"trial"'}})
  // 只有简报复验角色可延迟原响应，其余角色直接进入原处理器。主进程在清除通道前固定本次选择。
  // 目录组只观察专用票据用到的两个进程。主进程载入业务模块前取本次角色，其他角色不接管文件入口。
  // 普通实装只在验收主控挂载临时计数表时记录各项目读次数，不保留正文、授权、结果或额外桥接。
  const mainGuard=w20?guard+"\nconst traceBriefRole=process.env.BANDI_PROJECT_CHANNEL?.startsWith('brief:')===true\n"+
    "const countBriefDesk=process.env.BANDI_PROJECT_CHANNEL?.startsWith('desk:')===true\n"+historyBanner('main'):guard
  const main=await build({...options,entryPoints:['desktop/main.ts'],banner:{js:mainGuard},
    define:{...define,__W20_BRIEF__:'traceBriefRole',__W20_COUNT_BRIEF__:'countBriefDesk'},plugins:w20?[briefProbe({countDesk:true})]:[]})
  // 只注入服务，渲染进程无法选择任务数、题目、额度或审批结果。
  const service=await build({...options,entryPoints:['desktop/service.ts'],define,banner:{js:serviceGuard(w20)+(w20?historyBanner('service'):'')},
    inject:['scripts/win-accept-seed.ts','scripts/workbench-setup.ts',...w20?['scripts/w20-setup.ts']:[]],plugins:[w20?candidateWitness():witness()]})
  const entry=await build({...options,entryPoints:{entry:'scripts/win-trial-entry.mjs'},format:'esm',
    outExtension:{'.js':'.mjs'},define:{__WIN_ACCEPTANCE__:'true',__W20_CANDIDATE__:String(w20)}})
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
