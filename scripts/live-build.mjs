import {copyFileSync,cpSync,mkdirSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'
import {build} from 'esbuild'
import {execFileSync} from 'node:child_process'

/** 在 folder（string）构建应用，返回 Promise<void>。workbench（boolean）启用组织，profile（string）省略时由应用绑定。verify（boolean）固定原中转验收入口。 */
export async function application(folder,profile,workbench,verify=false,relayAvailable=true) {
  const packaged=profile===undefined
  if(packaged&&(!workbench||process.platform!=='darwin'))throw Error('PROFILE')
  mkdirSync(folder)
  const name=workbench?'OnCue':'oncue-codex'
  writeFileSync(join(folder,'package.json'),JSON.stringify({name,main:'main.cjs'}))
  if(packaged) {
    // 发布包只带页面入口与清单实际引用的资源，避免误带构建目录里的其他文件。
    const {pageAssets}=await import('./win-portable.mjs')
    mkdirSync(join(folder,'ui/assets'),{recursive:true})
    for(const file of ['ui/index.html',...pageAssets(resolve('dist/ui'))])
      copyFileSync(join('dist',file),join(folder,file))
  } else cpSync('dist/ui',join(folder,'ui'),{recursive:true})
  if(workbench&&!verify&&process.platform==='win32')return windowsWorkbenchBundle(folder,profile)
  await desktop(folder,profile,workbench,verify,relayAvailable,false)
}

/** 编译 Windows 开发入口，供正式启动器及离线核对使用。实际启动前由 live-codex 核实平台与安装件。 */
export function windowsWorkbenchBundle(folder,profile) {
  if(!profile)throw Error('PROFILE')
  return desktop(folder,profile,true,false,false,true)
}

async function desktop(folder,profile,workbench,verify,relayAvailable,windows) {
  const packaged=profile===undefined
  // 只有主进程和本地服务可接触专用目录。预加载脚本仅按编译期开关开放工作台桥接。
  const define=workbench?{__QUEUE_TRIAL__:'true',__WORKBENCH__:'"questions"'}:{__LIVE_PROFILE__:JSON.stringify(profile)}
  if(workbench&&!packaged)define.__ORG_PROFILE__=JSON.stringify(profile)
  const tools=windows||workbench&&!verify&&process.platform==='darwin'
  if(tools&&!windows&&!packaged)execFileSync('/usr/bin/sips',['-s','format','png','-z','512','512','src/logo.svg','--out',join(folder,'oncue.png')])
  if(tools)define.__CLI_SETTINGS__='true'
  const inject=packaged?['scripts/mac-entry.mjs']:[]
  const options={bundle:true,platform:'node',target:'node24',outdir:folder,outExtension:{'.js':'.cjs'},
    define,external:['electron','node-pty'],logLevel:'silent'}
  await build({...options,entryPoints:['desktop/preload.ts'],define:packaged?{...define,__ORG_PROFILE__:'"active"'}:define})
  await build({...options,entryPoints:['desktop/main.ts'],inject})
  // 服务以外的构建不导入驱动和进程启动逻辑，One 的许可随服务打包保留。
  const service=[...inject]
  if(!windows)service.push('scripts/workbench-setup.ts')
  const plugins=[]
  if(tools) {
    define.__RELAY_AVAILABLE__=String(relayAvailable)
    define.__WINDOWS_WORKBENCH__=String(windows)
    service.push('desktop/providers/macCli.ts')
    // 内嵌的 CommonJS 工厂虽按需执行，服务启动仍会读取整段源码。固定到随包副本，避免从项目解析依赖。
    copyFileSync(createRequire(import.meta.url).resolve('typescript'),join(folder,'typescript.cjs'))
    plugins.push({name:'local-typescript',setup(builder) {
      builder.onResolve({filter:/^typescript$/},()=>({path:'./typescript.cjs',external:true}))
    }})
  }
  await build({...options,entryPoints:['desktop/service.ts'],inject:service,plugins})
}
