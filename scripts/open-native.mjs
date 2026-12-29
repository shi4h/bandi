import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {inspectNativeWorkbench} from './win-accept-state.mjs'
import {nativeEnvironment} from './live-runtime.mjs'

/** 用固定安装登记、清单和逐件摘要选择本机版。args 仅准许无参数或只读核查，绝不代开旧试用、历史候选或更换工作区。 */
async function open(args) {
  if(args.length&&(args.length!==1||args[0]!=='--check'))throw Error()
  const {root,executablePath,installed}=inspectNativeWorkbench()
  if(args[0]==='--check'){
    console.log('本机工作台已核实，共',installed.文件数,'件。')
    return
  }
  // 已安装程序自行核验新专用库。本入口不读库、不传入凭据或脚本，退出启动器后仍保持正常单窗。
  const child=spawn(executablePath,[],{cwd:root,env:nativeEnvironment(tmpdir()),detached:true,stdio:'ignore',windowsHide:false})
  await once(child,'spawn')
  child.unref()
}

try {await open(process.argv.slice(2))}
catch {
  console.error('未能核实或启动 Bandi Native Workbench。请检查本机安装与对应原包，已保留所有工作区。')
  process.exitCode=1
}
