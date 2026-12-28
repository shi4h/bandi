import {buildSync} from 'esbuild'
import {basename} from 'node:path'

const options={platform:'node',target:'node24',bundle:true,write:false,logLevel:'silent',external:['electron','node-pty']}
const capabilities={__QUEUE_TRIAL__:'true',__RECOVERY_TRIAL__:'true',__FILE_GIT__:'""',
  __AUTH_TRIAL__:'false',__DELIVERY_TRIAL__:'false',__PROJECT_TRIAL__:'false',__PROJECT_DELIVERY__:'false'}

// 当前入口若漏传环境，原服务会按普通库打开。本版在加载业务模块前拒绝，不容许回退或从页面补路径。
const guard=`{
  const path=require('node:path'),root=process.env.PATH
  if(!root||!/^bandi-org-[a-z0-9]{6}$/i.test(path.basename(root))||
    process.env.BANDI_W19_PROFILE!==path.join(root,'profile')||
    process.env.BANDI_W19_SAMPLE!==path.join(root,'商城研发'))throw Error('实窗配置不完整')
}`

/** 编译不含本机路径、目录内容与启动号的固定入口。主进程和服务只接收核验后的两项路径，预载仅识别能力。 */
export function trialSources() {
  const define={...capabilities,__ORG_PROFILE__:'process.env.BANDI_W19_PROFILE',__FILE_ROOT__:'process.env.BANDI_W19_SAMPLE'}
  const output={outdir:'dist',outExtension:{'.js':'.cjs'}}
  // 未打开的授权能力在编译期固定关闭。手动终端和模拟队列共用同一宿主，绝不随用户配置打开项目投递。
  const runtime=buildSync({...options,...output,entryPoints:['desktop/main.ts','desktop/service.ts'],define,banner:{js:guard}})
  const preload=buildSync({...options,...output,entryPoints:['desktop/preload.ts'],
    define:{...capabilities,__ORG_PROFILE__:'"trial"',__FILE_ROOT__:'"trial"'}})
  // 入口单独打包，只需核验消费端。不能让预载读环境，不能照搬含本轮临时目录的演练包。
  const entry=buildSync({...options,entryPoints:['scripts/win-trial-entry.mjs'],format:'esm',outfile:'dist/entry.mjs'})
  const files=new Map()
  for(const result of [runtime,preload,entry])for(const file of result.outputFiles){
    const name=basename(file.path)
    if(files.has(name)||!file.contents.length)throw Error('实窗构建文件重复或为空')
    files.set(name,file.contents)
  }
  // 任一构建缺失都拒绝整包，不能回退使用普通 dist 下旧入口。
  if(files.size!==4||['main.cjs','preload.cjs','service.cjs','entry.mjs'].some(name=>!files.has(name)))
    throw Error('实窗构建不完整')
  return files
}
