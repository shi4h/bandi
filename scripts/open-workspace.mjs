import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {tmpdir} from 'node:os'
import {inspectWorkspace} from './win-accept-state.mjs'
import {nativeEnvironment} from './live-runtime.mjs'

/** 只从新版当前用户登记和逐件核对过的安装树打开工作台。旧版必须由原 W20 入口手动选择。 */
async function open(args){
  if(args.length&&(args.length!==1||args[0]!=='--check'))throw Error('ARGS')
  const {root,executablePath,installed}=inspectWorkspace()
  if(args[0]==='--check'){
    console.log('已核实班底工作台',installed.版本,'共',installed.文件数,'件。')
    return
  }
  // 当前用户程序自己锁定用户区和单实例。启动器不带入任何历史路径、账号覆盖或模型配置。
  const child=spawn(executablePath,[],{cwd:root,env:nativeEnvironment(tmpdir()),detached:true,stdio:'ignore',windowsHide:false})
  await once(child,'spawn')
  child.unref()
}

try{await open(process.argv.slice(2))}
catch{
  console.error('无法核实班底工作台 0.2.1。请核对本机登记和原包目录，旧程序与数据保持不变。')
  process.exitCode=1
}
