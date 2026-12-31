import {copyFileSync,cpSync,mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {build} from 'esbuild'
import {execFileSync} from 'node:child_process'

/** 统一 Windows 开发与实装的本机能力。只有本地工作台服务能注册客户端，旧实装的演练开关不在此集合。 */
export function windowsWorkbench() {
  return {__WORKBENCH__:'"questions"',__QUEUE_TRIAL__:'true',__CLI_SETTINGS__:'true',__NATIVE_WINDOWS_CLI__:'true'}
}

/** 在 folder 构建应用，省略 profile 时由安装件绑定。verify 固定原中转验收，offline 只供 Mac 临时体验库。 */
export async function application(folder,profile,workbench,verify=false,offline=false) {
  const packaged=profile===undefined
  if(offline&&(packaged||verify||!workbench||process.platform!=='darwin'))throw Error('PROFILE')
  if(packaged&&(!workbench||process.platform!=='darwin'))throw Error('PROFILE')
  mkdirSync(folder)
  // Mac 包使用 OnCue 的标识。Windows 的用户区仍由原应用名决定，不迁移或覆盖历史。
  const name=process.platform==='darwin'?(workbench?'OnCue':'oncue-codex'):'bandi-codex'
  writeFileSync(join(folder,'package.json'),JSON.stringify({name,main:'main.cjs'}))
  if(packaged) {
    // 发布包只带页面入口与清单实际引用的资源，避免误带构建目录里的其他文件。
    const {pageAssets}=await import('./win-portable.mjs')
    mkdirSync(join(folder,'ui/assets'),{recursive:true})
    for(const file of ['ui/index.html',...pageAssets(resolve('dist/ui'))])
      copyFileSync(join('dist',file),join(folder,file))
  } else cpSync('dist/ui',join(folder,'ui'),{recursive:true})
  // 只有主进程和本地服务可接触专用目录。预加载脚本仅按编译期开关开放工作台桥接。
  const define=workbench?{__QUEUE_TRIAL__:'true',__WORKBENCH__:'"questions"'}:{__LIVE_PROFILE__:JSON.stringify(profile)}
  if(workbench&&!packaged)define.__ORG_PROFILE__=JSON.stringify(profile)
  // 两端手动工作台共用本机协议。只有独立构建同时设置 Windows 标识才开放本机桥，旧验收参数无权激活。
  const tools=workbench&&!verify&&['darwin','win32'].includes(process.platform)
  if(tools&&process.platform==='win32')Object.assign(define,windowsWorkbench())
  if(tools&&process.platform==='darwin'&&!packaged)execFileSync('/usr/bin/sips',['-s','format','png','-z','512','512','src/logo.svg','--out',join(folder,'oncue.png')])
  if(tools)define.__CLI_SETTINGS__='true'
  if(tools&&process.platform==='darwin')define.__MAC_OFFLINE__=String(offline)
  const inject=packaged?['scripts/mac-entry.mjs']:[]
  const options={bundle:true,platform:'node',target:'node24',outdir:folder,outExtension:{'.js':'.cjs'},
    define,external:['electron','node-pty'],logLevel:'silent'}
  await build({...options,entryPoints:['desktop/preload.ts'],define:packaged?{...define,__ORG_PROFILE__:'"active"'}:define})
  await build({...options,entryPoints:['desktop/main.ts'],inject})
  // 服务以外的构建不导入驱动和进程启动逻辑，One 的许可随服务打包保留。
  // 不把中转驱动带进本机工作台，客户端缺失时也不再向旧控制器请求凭据。
  const service=[...inject,tools?'desktop/providers/macCli.ts':'scripts/workbench-setup.ts']
  await build({...options,entryPoints:['desktop/service.ts'],inject:service})
  // Electron 从临时程序目录解析原生依赖。仅给 Windows 工作台配原有手动终端，缺件时不借用其他程序的库。
  if(tools&&process.platform==='win32') {
    const {copyTerminalRuntime}=await import('./terminal-runtime.mjs')
    copyTerminalRuntime(folder)
  }
}
