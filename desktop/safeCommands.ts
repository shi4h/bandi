import {lstatSync} from 'node:fs'
import {isAbsolute,join,relative,resolve} from 'node:path'
import {permittedWorkspaceEdit,readCheckoutTextSync} from './checkoutFiles'
import {directory} from './projectIndex'

/** 只在已绑定工作区内核实实际执行目录。先拒绝点段，避免在检查链接前折叠路径。 */
function commandDirectory(cwd:string,execCwd:string) {
  if(!execCwd||execCwd.split(/[/\\]/).includes('..'))return
  const path=resolve(cwd,execCwd),name=relative(cwd,path)
  if(name&&(isAbsolute(name)||!permittedWorkspaceEdit(cwd,name)))return
  try {return directory(path)}catch {return}
}

// 仅识别完整的字面入口。不能将包管理器参数、环境替换或嵌套调度按普通脚本名处理。
const packageRun=/^(?:npm|pnpm|yarn|bun)[ \t]+(?:run[ \t]+)?(\w[\w:-]*)$/
const nodeEntry=/^node[ \t]+(?:--test[ \t]+)?(?:\.\/)?([\w./-]+\.[mc]?[jt]s)$/
// 这些字面查询同样逐次询问。未知程序、动态展开和复合 shell 语法不能仅凭目录版本通过复验。
const gitQuery=/^git (?:branch(?: --show-current)?|status(?: -sb| --short)?|diff(?: --stat| --name-only)?|log(?: --oneline)?|show|rev-parse HEAD|ls-files)$/
const localQuery=/^(?:pwd|ls|cat|head|tail|wc|rg|grep)(?:[ \t]+(?:-[a-zA-Z0-9]+|--files|[\w./][\w./@-]*))*$/

/** 只接受有界的顺序执行串。每一段都必须能单独识别，任何缺口使整次申请失效。 */
function captureSteps(root:string,line:string,versions:string[]) {
  const steps=line.split('&&')
  if(steps.length>12||/[\r\n]/.test(line))throw Error('SCOPE_DENIED')
  for(const step of steps) {
    const part=step.trim()
    const path=nodeEntry.exec(part)?.[1]
    if(path)captureScript(root,path,versions)
    else if(part==='tsc --noEmit')captureConfig(root,'tsconfig.json',versions)
    else if(part==='vite build') {
      for(const extension of ['js','mjs','ts','cjs','mts','cts'])captureConfig(root,'vite.config.'+extension,versions)
    } else if(!/^echo [\w .-]+$/.test(part))throw Error('SCOPE_DENIED')
  }
}

/** 不执行入口或猜测 JS 依赖。只接受可逐行确认没有后续加载的注释、空行和字面输出。 */
function captureScript(root:string,path:string,versions:string[]) {
  const entry=readCheckoutTextSync(root,path)
  for(const line of entry.text.split(/[\r\n\u2028\u2029]/)) {
    const statement=line.trim()
    if(!statement||statement.startsWith('//'))continue
    if(!/^console\.log\((?:'[^'\\]*'|"[^"\\]*"|\d+)\);?$/.test(statement))throw Error('SCOPE_DENIED')
  }
  versions.push(path,entry.version)
}

/** 现有配置发生变化或审批期间新增配置，均要求重新申请。 */
function captureConfig(root:string,path:string,versions:string[]) {
  if(!lstatSync(join(root,path),{throwIfNoEntry:false}))return
  if(path==='tsconfig.json') {
    const config=readCheckoutTextSync(root,path)
    const options=JSON.parse(config.text)
    if(options.extends||options.references||options.compilerOptions?.plugins)throw Error('SCOPE_DENIED')
    versions.push(path,config.version)
  } else captureScript(root,path,versions)
}

/** 每次审批重新读取清单、前后置脚本及各段入口，按执行顺序绑定版本。 */
export function commandVersion(command:string,cwd:string,execCwd:string) {
  const dir=commandDirectory(cwd,execCwd)
  if(!dir)return
  const versions=[dir.identity,command]
  const body=(/^(?:\/bin\/)?(?:z?sh|bash) -[a-z]*c (['"])([^'"\n]+)\1$/.exec(command)?.[2]??command).trim()
  const script=packageRun.exec(body)?.[1]
  try {
    if(script) {
      const manifest=readCheckoutTextSync(dir.path,'package.json')
      const scripts=JSON.parse(manifest.text)?.scripts
      if(!scripts||!Object.hasOwn(scripts,script))return
      versions.push(manifest.version)
      for(const key of ['pre'+script,script,'post'+script]) {
        if(!Object.hasOwn(scripts,key))continue
        if(typeof scripts[key]!=='string')return
        captureSteps(dir.path,scripts[key],versions)
      }
    } else if(!gitQuery.test(body)&&!localQuery.test(body))captureSteps(dir.path,body,versions)
    return JSON.stringify(versions)
  } catch {return}
}
