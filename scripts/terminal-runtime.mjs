import {constants,copyFileSync,lstatSync,mkdirSync,realpathSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join,relative,sep} from 'node:path'

/** 返回指定架构的最小运行清单。由 W14 目录包和 W19 安装核验共用，防止两处手抄清单漏掉依赖。 */
export function terminalFiles(arch){
  if(!['x64','arm64'].includes(arch))throw Error('没有已核实的终端架构')
  const native='prebuilds/win32-'+arch+'/'
  // 工人脚本、原生扩展、ConPTY 与 OpenConsole 必须成套。拒绝附带旧 WinPTY、测试源码和调试符号。
  return ['package.json','LICENSE','lib/index.js','lib/utils.js','lib/terminal.js','lib/eventEmitter2.js',
    'lib/windowsPtyAgent.js','lib/windowsTerminal.js','lib/windowsConoutConnection.js',
    'lib/shared/conout.js','lib/worker/conoutSocketWorker.js',
    native+'conpty.node',native+'conpty/conpty.dll',native+'conpty/OpenConsole.exe']
}

/** 仅在本次新建临时包中布置已安装的 Windows ConPTY 运行文件。不解析外部地址，不安装或改写任何已有依赖。 */
export function copyTerminalRuntime(folder){
  if(process.platform!=='win32'||!['x64','arm64'].includes(process.arch))throw Error('当前平台没有适用的终端演练包')
  const root=realpathSync.native(folder),local=relative(realpathSync.native(tmpdir()),root)
  if(!local||isAbsolute(local)||local.split(sep)[0]==='..'||relative(root,folder)!==''||!lstatSync(folder).isDirectory())
    throw Error('需要本次新建的本地临时应用目录')
  // 专用演练包不覆盖任何已安装模块。运行库从本项目声明的 node-pty 取得，不能由项目目录或窗口传入。
  const source=dirname(createRequire(import.meta.url).resolve('node-pty/package.json'))
  const target=join(root,'node_modules','node-pty')
  mkdirSync(dirname(target))
  mkdirSync(target)
  // 仅在当前平台的最小清单内逐件复制。非本机架构必须在生成清单前拦截。
  for(const file of terminalFiles(process.arch)){
    const path=join(source,file),to=join(target,file)
    if(!lstatSync(path).isFile())throw Error('本地终端运行文件不可用')
    mkdirSync(dirname(to),{recursive:true})
    copyFileSync(path,to,constants.COPYFILE_EXCL)
  }
}
