import {once} from 'node:events'
import {spawn} from 'node:child_process'
import electron from 'electron'

// Windows 的普通开发启动与安装件使用相同的客户端和工作台开关。其他系统仍按既有入口运行。
if(process.platform==='win32'){
  // 历史实测开关带有独立发送流程，不能由普通启动参数意外选中。留档脚本仍从自己的原入口核对。
  const args=process.argv.slice(2)
  if(args.length>1||args.length&&args[0]!=='--workbench')throw Error('班底普通启动只接受本机工作台。')
  await import('./live-codex.mjs')
}
else{
  const child=spawn(electron,['.',...process.argv.slice(2)],{stdio:'inherit'})
  const [code]=await once(child,'exit')
  process.exitCode=code??1
}
