import {lstatSync} from 'node:fs'
import {isBuiltin} from 'node:module'
import {isAbsolute,join,posix,relative,resolve} from 'node:path'
import type {Node} from 'typescript'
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

/** 审批卡明确区分已复验的项目文件与包管理器、运行时实际加载的内容。 */
export function commandScopeNote(command:string) {
  const body=unwrap(command)
  if(gitQuery.test(body)||localQuery.test(body))return ''
  return '将复验入口和本地静态依赖。包版本只核对现有清单与锁文件，已安装的包内容和运行时加载范围未核实。'
}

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

/** 只在内存解析源码。内建模块由运行时提供，包只绑定清单与锁文件，不解析安装目录。 */
function captureScript(root:string,path:string,versions:string[]) {
  // 只在核验脚本时加载宿主构建已打包的解析器。每个相对路径只收一次，先登记再递归以处理环。
  if(versions.includes(path))return
  if(versions.length>=128)throw Error('SOURCE_LIMIT')
  const entry=readCheckoutTextSync(root,path)
  versions.push(path,entry.version)
  const ts:typeof import('typescript')=require('typescript')
  const source=ts.createSourceFile(path,entry.text,ts.ScriptTarget.Latest)
  function visit(node:Node) {
    if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node)) {
      const spec=node.moduleSpecifier
      if(!spec)return
      if(!ts.isStringLiteral(spec))throw Error('SCOPE_DENIED')
      const name=spec.text
      if(/^\.\.?\//.test(name)) {
        if(/[\\%?#]/.test(name)||!/\.[mc]?[jt]s$/.test(name))throw Error('SCOPE_DENIED')
        captureScript(root,posix.join(posix.dirname(path),name),versions)
      } else if(!isBuiltin(name)&&!/^(@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w.-]+)*$/.test(name))throw Error('SCOPE_DENIED')
    }
    if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword||ts.isImportEqualsDeclaration(node)||
      ts.isIdentifier(node)&&['require','eval','Function','getBuiltinModule','createRequire'].includes(node.text))throw Error('SCOPE_DENIED')
    ts.forEachChild(node,visit)
  }
  visit(source)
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

function unwrap(command:string) {
  return (/^(?:\/bin\/)?(?:z?sh|bash) -[a-z]*c (['"])([^'"\n]+)\1$/.exec(command)?.[2]??command).trim()
}

/** 每次审批重新读取清单、前后置脚本及各段入口，按执行顺序绑定版本。 */
export function commandVersion(command:string,cwd:string,execCwd:string) {
  const dir=commandDirectory(cwd,execCwd)
  if(!dir)return
  const versions=[dir.identity,command]
  const body=unwrap(command)
  const script=packageRun.exec(body)?.[1]
  try {
    if(gitQuery.test(body)||localQuery.test(body))return JSON.stringify(versions)
    for(const file of ['pnpm-lock.yaml','package-lock.json','npm-shrinkwrap.json','yarn.lock','bun.lock']) {
      if(lstatSync(join(dir.path,file),{throwIfNoEntry:false}))versions.push(file,readCheckoutTextSync(dir.path,file).version)
    }
    const manifest=script||lstatSync(join(dir.path,'package.json'),{throwIfNoEntry:false})
      ?readCheckoutTextSync(dir.path,'package.json'):undefined
    if(manifest)versions.push(manifest.version)
    if(script) {
      const scripts=manifest&&JSON.parse(manifest.text)?.scripts
      if(!scripts||!Object.hasOwn(scripts,script))return
      for(const key of ['pre'+script,script,'post'+script]) {
        if(!Object.hasOwn(scripts,key))continue
        if(typeof scripts[key]!=='string')return
        captureSteps(dir.path,scripts[key],versions)
      }
    } else captureSteps(dir.path,body,versions)
    return JSON.stringify(versions)
  } catch {return}
}
