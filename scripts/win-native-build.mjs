import {build} from 'esbuild'
import {basename} from 'node:path'
import {build as buildPage} from 'vite'
import {windowsWorkbench} from './live-build.mjs'

/** 从当前工作树的同一组输入构建四个程序入口和页面，返回内存文件表。没有试题、代理密钥及演练准入模块。 */
export async function nativeSources() {
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('仅支持 Windows x64')
  const define=windowsWorkbench()
  const options={platform:'node',target:'node24',bundle:true,write:false,logLevel:'silent',external:['electron','node-pty'],
    outdir:'dist',outExtension:{'.js':'.cjs'},define}
  // 目录在主程序与服务内独立核实。预载只认识是否为工作台，无权定位、创建或更换用户区。
  const inject=['scripts/win-native-profile.mjs']
  const main=await build({...options,entryPoints:['desktop/main.ts'],inject})
  const service=await build({...options,entryPoints:['desktop/service.ts'],inject:[...inject,'desktop/providers/macCli.ts']})
  // 避免组织问答、早期只读队列重新带入中转进程。业务代码与预置身份无关，禁止载入旧运行时或四题计量。
  if(service.outputFiles.some(file=>/BANDI_CODEX_RUNTIME|BANDI_CODEX_MEASURE|codex_selected|CDX-local-projection-http-01/.test(file.text)))
    throw Error('本机工作台不得包含历史中转运行时')
  const preload=await build({...options,entryPoints:['desktop/preload.ts'],define:{...define,__ORG_PROFILE__:'"active"'}})
  const entry=await build({...options,entryPoints:{entry:'scripts/win-native-entry.mjs'},format:'esm',outExtension:{'.js':'.mjs'}})
  // 不复用可能被并行会话重建的 dist，缺件、同名件与清单以外的文件交给组包端与此处共同拒绝。
  const files=new Map()
  for(const batch of [main,service,preload,entry])for(const file of batch.outputFiles) {
    const name=basename(file.path)
    if(files.has(name)||!file.contents.length)throw Error('工作台构建件异常')
    files.set(name,file.contents)
  }
  if(files.size!==4||['main.cjs','service.cjs','preload.cjs','entry.mjs'].some(name=>!files.has(name)))
    throw Error('工作台入口不完整')
  // 页面与开发入口共用 Vite 配置、组件和主题，静态资源引用闭包继续由 win-portable 核实。
  const {output}=await buildPage({build:{write:false},logLevel:'silent'})
  for(const part of output){
    const name='ui/'+part.fileName,bytes=Buffer.from(part.type==='chunk'?part.code:part.source)
    if(files.has(name)||!bytes.length)throw Error('工作台页面文件异常')
    files.set(name,bytes)
  }
  return files
}
