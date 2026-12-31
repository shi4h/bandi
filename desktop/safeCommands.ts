import {lstatSync} from 'node:fs'
import {isBuiltin} from 'node:module'
import {isAbsolute,join,posix,relative,resolve,sep,win32} from 'node:path'
import type {Node} from 'typescript'
import {permittedWorkspaceEdit,readCheckoutTextSync} from './checkoutFiles'
import {directory} from './projectIndex'
import {windowsWorkbench} from './workbenchPlatform'

/** 只在已绑定工作区内核实实际执行目录。先拒绝点段，避免在检查链接前折叠路径。 */
function commandDirectory(cwd:string,execCwd:string) {
  if(!execCwd||execCwd.split(/[/\\]/).includes('..'))return
  if(windowsWorkbench) {
    // 拒绝按当前盘解释的路径、共享盘和设备地址，再按本机分隔符定位真实目录。
    const root=win32.parse(execCwd).root
    if(root&&win32.normalize(root).toLowerCase()!==win32.normalize(win32.parse(cwd).root).toLowerCase())return
    execCwd=execCwd.replaceAll('\\',sep)
  }
  const path=resolve(cwd,execCwd),name=relative(cwd,path).split(sep).join('/')
  if(name&&(isAbsolute(name)||!permittedWorkspaceEdit(cwd,name)))return
  try {return directory(path)}catch {return}
}

// npm 要求显式分隔脚本参数，pnpm 可直接透传。只识别不改变加载路径的字面开关。
function packageScript(line:string) {
  const [manager,...args]=line.split(/[ \t]+/)
  if(!['npm','pnpm','yarn','bun'].includes(manager))return
  const explicit=args[0]==='run'
  if(explicit)args.shift()
  const name=args.shift()
  if(!name||!/^\w[\w:-]*$/.test(name))return
  // 简写只接受已知的脚本入口，避免同名 scripts.install 等遮盖实际的包管理器操作。
  if(!explicit) {
    if(manager==='npm'&&!['test','start','stop'].includes(name))return
    if(manager==='bun'&&name==='test')return
    if(!/^(?:dev|start|stop|test|check|typecheck|lint|build|preview)(?::[\w:-]+)?$/.test(name))return
  }
  if(!args.length)return {name,args}
  if(args[0]==='--')args.shift()
  else if(manager!=='pnpm')return
  if(args.length&&args.every(arg=>/^--(?:watch|coverage|verbose|silent|runInBand)(?:=(?:true|false))?$/.test(arg)))return {name,args}
}

const nodeEntry=/^node[ \t]+(?:--test[ \t]+)?(?:\.\/)?([\w./-]+\.[mc]?[jt]s)$/
// 这些字面查询同样逐次询问。未知程序、动态展开和复合 shell 语法不能仅凭目录版本通过复验。
const gitQuery=/^git (?:branch(?: --show-current)?|status(?: -sb| --short)?|diff(?: --stat| --name-only)?|log(?: --oneline)?|show|rev-parse HEAD|ls-files)$/
const localQuery=/^(?:pwd|ls|cat|head|tail|wc|rg|grep)(?:[ \t]+(?:-[a-zA-Z0-9]+|--files|[\w./][\w./@-]*))*$/

/** 审批卡明确区分已复验的项目文件与包管理器、运行时实际加载的内容。 */
export function commandScopeNote(command:string) {
  const body=unwrap(command)
  if(gitQuery.test(body)||localQuery.test(body))return ''
  return '将复验入口和本地静态依赖。包版本只核对现有清单与锁文件，已安装的包内容、构建产物和运行时加载范围未核实。'
}

/** 只接受有界的顺序执行串。每一段都必须能单独识别，任何缺口使整次申请失效。 */
function captureSteps(root:string,line:string,versions:string[],nested?:(name:string)=>void) {
  const steps=line.split('&&')
  if(steps.length>12||/[\r\n]/.test(line))throw Error('SCOPE_DENIED')
  for(const step of steps) {
    const part=step.trim()
    const path=nodeEntry.exec(part)?.[1]
    const script=nested&&packageScript(part)
    if(script)nested(script.name)
    else if(path)captureScript(root,path,versions)
    else if(part==='tsc --noEmit')captureConfig(root,'tsconfig.json',versions)
    else if(part==='vite build'||nested&&part==='vite') {
      for(const extension of ['js','mjs','ts','cjs','mts','cts'])captureConfig(root,'vite.config.'+extension,versions)
    } else if(!/^echo [\w .-]+$/.test(part))throw Error('SCOPE_DENIED')
  }
}

/** 仅在同一清单内展开脚本及其钩子。限制总次数，环和过大的调用树都不能通过。 */
function capturePackage(root:string,manifest:string,name:string,args:string[],versions:string[]) {
  const {scripts,main}=JSON.parse(manifest)
  let remaining=24
  function capture(key:string,afterBuild=false) {
    if(--remaining<0||!Object.hasOwn(scripts,key))throw Error('SCOPE_DENIED')
    for(const step of ['pre'+key,key,'post'+key]) {
      if(!Object.hasOwn(scripts,step))continue
      const line=scripts[step]
      if(typeof line!=='string')throw Error('SCOPE_DENIED')
      // 钩子可在另一组参数下再次调用同一入口，只有独立的测试脚本才按本次参数核对分支。
      const entry=step==='test'&&name==='test'&&!Object.hasOwn(scripts,'pretest')&&
        !Object.hasOwn(scripts,'posttest')&&nodeEntry.exec(line)?.[1]
      if(entry) {
        captureScript(root,entry,versions,args)
        continue
      }
      // 只识别同仓先构建再启动的开发链。单独启动已有产物不能靠清单确认。
      if(afterBuild&&step==='start'&&line==='electron .'&&main==='dist/main.cjs')continue
      const devBuild=step==='dev'&&line==='pnpm build && pnpm start'&&
        scripts.build==='tsc --noEmit && vite build && node scripts/build.mjs'
      captureSteps(root,line,versions,child=>capture(child,devBuild&&child==='start'))
    }
  }
  capture(name)
}

/** 只在内存解析源码。内建模块由运行时提供，包只绑定清单与锁文件，不解析安装目录。 */
function captureScript(root:string,path:string,versions:string[],args?:string[]) {
  // 只在核验脚本时加载宿主构建已打包的解析器。每个相对路径只收一次，先登记再递归以处理环。
  if(versions.includes(path))return
  if(versions.length>=128)throw Error('SOURCE_LIMIT')
  const entry=readCheckoutTextSync(root,path)
  versions.push(path,entry.version)
  const ts:typeof import('typescript')=require('typescript')
  const source=ts.createSourceFile(path,entry.text,ts.ScriptTarget.Latest,!!args)
  // 直接入口的顶层 const 仅识别 argv 字面开关及其析取。未选分支仍收录所有本地字面依赖。
  const absent=new Set<string>()
  let knownArgs=!!args
  function unselected(node:Node):boolean {
    if(ts.isIdentifier(node))return absent.has(node.text)
    if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.BarBarToken)
      return unselected(node.left)&&unselected(node.right)
    if(!args||!ts.isCallExpression(node)||node.expression.getText(source)!=='process.argv.includes')return false
    const [flag]=node.arguments
    return node.arguments.length===1&&ts.isStringLiteral(flag)&&flag.text.startsWith('--')&&!args.includes(flag.text)
  }
  function visit(node:Node,inactive=false) {
    if(knownArgs&&ts.isIdentifier(node)&&node.text==='process') {
      const access=node.parent
      if(!ts.isPropertyAccessExpression(access)||access.expression!==node)knownArgs=false
      else if(access.name.text==='argv') {
        const read=access.parent
        knownArgs=ts.isPropertyAccessExpression(read)&&(read.name.text==='length'||
          read.name.text==='includes'&&ts.isCallExpression(read.parent)&&read.parent.expression===read)
      }
    }
    const dynamic=ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword
    if(dynamic||ts.isImportDeclaration(node)||ts.isExportDeclaration(node)) {
      if(dynamic&&(!inactive||node.arguments.length!==1))throw Error('SCOPE_DENIED')
      const spec=ts.isCallExpression(node)?node.arguments[0]:node.moduleSpecifier
      if(!spec)return
      if(!ts.isStringLiteral(spec))throw Error('SCOPE_DENIED')
      const name=spec.text
      if(/^\.\.?\//.test(name)) {
        if(/[\\%?#]/.test(name)||!/\.[mc]?[jt]s$/.test(name))throw Error('SCOPE_DENIED')
        captureScript(root,posix.join(posix.dirname(path),name),versions)
      } else if(dynamic||!isBuiltin(name)&&!/^(@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w.-]+)*$/.test(name))throw Error('SCOPE_DENIED')
    }
    if(ts.isImportEqualsDeclaration(node)||
      ts.isIdentifier(node)&&['require','eval','Function','getBuiltinModule','createRequire'].includes(node.text))throw Error('SCOPE_DENIED')
    ts.forEachChild(node,child=>visit(child,inactive))
  }
  for(const node of source.statements) {
    if(knownArgs&&ts.isVariableStatement(node)&&node.declarationList.flags&ts.NodeFlags.Const) {
      for(const decl of node.declarationList.declarations) {
        if(ts.isIdentifier(decl.name)&&decl.initializer&&unselected(decl.initializer))absent.add(decl.name.text)
      }
    }
    if(knownArgs&&ts.isIfStatement(node)&&unselected(node.expression)) {
      visit(node.expression)
      visit(node.thenStatement,true)
      if(node.elseStatement)visit(node.elseStatement)
    } else visit(node)
  }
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
  const script=packageScript(body)
  try {
    if(gitQuery.test(body)||localQuery.test(body))return JSON.stringify(versions)
    for(const file of ['pnpm-lock.yaml','package-lock.json','npm-shrinkwrap.json','yarn.lock','bun.lock']) {
      if(lstatSync(join(dir.path,file),{throwIfNoEntry:false}))versions.push(file,readCheckoutTextSync(dir.path,file).version)
    }
    const manifest=script||lstatSync(join(dir.path,'package.json'),{throwIfNoEntry:false})
      ?readCheckoutTextSync(dir.path,'package.json'):undefined
    if(manifest)versions.push(manifest.version)
    if(script) {
      if(!manifest)return
      capturePackage(dir.path,manifest.text,script.name,script.args,versions)
    } else captureSteps(dir.path,body,versions)
    return JSON.stringify(versions)
  } catch {return}
}
