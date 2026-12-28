import {build} from 'esbuild'
import {createHash} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'

// 仅运行于新建的同窗候选。主进程和服务在加载任何业务逻辑前核实各自所属临时根。
const guard=String.raw`
const rootPath=process.env.PATH, paths=require('node:path')
if(!rootPath||!/^bandi-org-[a-z0-9]{6}$/i.test(paths.basename(rootPath))||
  rootPath!==process.env.TEMP||paths.dirname(__dirname)!==rootPath)throw Error('同窗目录不符')
const appProfile=paths.join(rootPath,'profile'),sampleRoot=paths.join(rootPath,'商城研发')
`
const serviceGuard=guard+String.raw`
const linkName=process.env.BANDI_PROJECT_CHANNEL,gitTool=process.env.BANDI_WORKBENCH_GIT
delete process.env.BANDI_PROJECT_CHANNEL
delete process.env.BANDI_WORKBENCH_GIT
if(!/^[a-f0-9]{48}\.[a-f0-9]{48}$/.test(linkName)||!paths.isAbsolute(gitTool))throw Error('同窗宿主不完整')
`

/** 每一轮均编译同一套不可由页面启用的能力。审批只走原宿主，个人、项目、复核使用各自实例。 */
export async function buildWorkbench({options,entries,service,plugins}) {
  const define={...options.define,__WORKBENCH__:'true',__ORG_PROFILE__:'appProfile',__FILE_ROOT__:'sampleRoot',
    __FILE_GIT__:'gitTool',__PROJECT_TRIAL__:'true',__PROJECT_CHANNEL__:'linkName'}
  // 预载只识别能力，不能引用主进程的启动变量。其余本机运行模块沿用唯一工作区根。
  await build({...options,define:{...define,__ORG_PROFILE__:'"trial"',__FILE_ROOT__:'"trial"'},
    entryPoints:['desktop/preload.ts']})
  await build({...options,define,banner:{js:guard},entryPoints:entries.filter(name=>!name.endsWith('/preload.ts'))})
  await build({...options,define,banner:{js:serviceGuard},entryPoints:[service],plugins,
    inject:['tests/projectInject.ts','scripts/workbench-setup.ts']})
}

/** 只比较本轮编译的桌面入口和页面字节，避免把目录或握手随机数带入同版结论。 */
export function identity(folder) {
  const hash=createHash('sha256')
  for(const path of readdirSync(folder,{recursive:true}).sort()) {
    if(!/\.(?:cjs|css|js|html|svg|json)$/.test(path))continue
    const bytes=readFileSync(join(folder,path))
    hash.update(JSON.stringify([path,bytes.length])).update(bytes)
  }
  return hash.digest('hex')
}
