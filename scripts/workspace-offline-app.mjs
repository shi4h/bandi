import {build} from 'esbuild'
import {copyFileSync,constants} from 'node:fs'
import {resolve,join} from 'node:path'
import {workspaceWindow} from './workspace-window.mjs'
import {windowsWorkbench} from './live-build.mjs'

// 只在独立开发夹具替换服务的版本发现模块，继续走同一原生子进程协议。断绝真实客户端发现和网络请求。
export async function offlineWorkbench({failSecondReview=false}={}){
  const w=await workspaceWindow()
  // 独立样本副本只供离线协议端识别第二版首个失败。Windows 客户端仅允许一个脚本前缀，不能添加控制参数。
  const file=JSON.stringify(process.execPath),original=resolve('scripts/workspace-offline-client.cjs')
  const sample=join(w.root,'workspace-offline-client.cjs')
  if(failSecondReview)copyFileSync(original,sample,constants.COPYFILE_EXCL)
  const prefix=JSON.stringify([failSecondReview?sample:original])
  const profile=join(w.root,'profile')
  const plugin={name:'offline',setup(ctx){
    ctx.onLoad({filter:/[\\/]windowsClients.ts$/},()=>({contents:
      'export function discoverWindowsClients(){return new Map(["Codex","Antigravity"].map(engine=>[engine,{engine,file:'+file+',prefix:'+prefix+',version:"1.0.0",env:{SystemRoot:process.env.SystemRoot},current:()=>true}]))}'+
      'export const discoverWindowsClientsAsync=async()=>discoverWindowsClients();',loader:'ts'}))
  }}
  await build({bundle:true,platform:'node',target:'node24',outfile:join(w.root,'app','service.cjs'),entryPoints:['desktop/service.ts'],
    define:{__ORG_PROFILE__:JSON.stringify(profile),...windowsWorkbench()},external:['electron','node-pty'],inject:['desktop/providers/macCli.ts'],plugins:[plugin]})
  w.report.方式='临时开发构建，模拟本机管道，非真实引擎'
  return w
}
