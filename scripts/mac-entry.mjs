import {tmpdir} from 'node:os'
import {userProfile} from './live-runtime.mjs'

// 主进程和服务分别核实同一个物理目录。页面和外部启动参数不能指定工作台库或替换问答宿主。
export const __ORG_PROFILE__=userProfile(true)
if(process.type==='browser') {
  const {app}=require('electron')
  app.setPath('userData',__ORG_PROFILE__)
  app.setPath('sessionData',__ORG_PROFILE__)
  delete process.env.BANDI_CODEX_MEASURE
  process.env.TEMP=process.env.TMP=tmpdir()
  // Finder 曾在打开工作台时探测旧中转，即使已经选择本机工具也会读取额外配置。启动时只使用本机客户端检测。
  delete process.env.BANDI_CODEX_RUNTIME
}
