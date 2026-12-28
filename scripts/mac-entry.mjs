import {existsSync} from 'node:fs'
import {macBins} from '../desktop/tools.ts'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'
import {runtime,userProfile} from './live-runtime.mjs'

/** 在 Finder 的精简环境中定位 npm 客户端和 Python，返回宿主位置 JSON 字符串。缺少依赖时保留本地工作台。 */
function finderRuntime() {
  const home=homedir(),bins=macBins(home)
  const node=bins.find(bin=>existsSync(join(bin,'node'))&&existsSync(join(bin,'codex')))
  if(!node)return ''
  const env={HOME:home,PATH:[node,...bins].join(':'),PYTHONNOUSERSITE:'1'}
  return runtime(__dirname,env,node)
}

// 主进程和服务分别核实同一个物理目录。页面和外部启动参数不能指定工作台库或替换问答宿主。
export const __ORG_PROFILE__=userProfile(true)
if(process.type==='browser') {
  const {app}=require('electron')
  app.setPath('userData',__ORG_PROFILE__)
  app.setPath('sessionData',__ORG_PROFILE__)
  delete process.env.BANDI_CODEX_MEASURE
  process.env.TEMP=process.env.TMP=tmpdir()
  process.env.BANDI_CODEX_RUNTIME=finderRuntime()
}
