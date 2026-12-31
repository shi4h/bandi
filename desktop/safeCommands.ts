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

/** 只有完整、固定的只读查询可申请复用。测试、构建、Git 差异和状态都可能加载项目脚本或配置。 */
export function isSafeLocalTestCommand(command:string,cwd:string,execCwd=cwd):boolean {
  return command==='git branch --show-current'&&!!commandDirectory(cwd,execCwd)
}

/** 单次审批也复验能定位的脚本。只读清单及直接入口，不推断动态依赖，不因此授予复用权。 */
export function commandVersion(command:string,cwd:string,execCwd:string) {
  const dir=commandDirectory(cwd,execCwd)
  if(!dir)return
  const versions=[dir.identity,command]
  const body=/^(?:\/bin\/)?(?:z?sh|bash) -[a-z]*c (['"])([^'"\n]+)\1$/.exec(command)?.[2]??command
  const script=/^(?:npm|pnpm|yarn|bun) (?:run )?([\w:-]+)(?: |$)/.exec(body)?.[1]
  const capture=(line:string)=>{
    const path=/^node (?:--test )?(?:\.\/)?([\w./-]+\.[mc]?[jt]s)(?:\s|$)/.exec(line)?.[1]
    if(path)versions.push(readCheckoutTextSync(dir.path,path).version)
  }
  try {
    if(script&&lstatSync(join(dir.path,'package.json'),{throwIfNoEntry:false})) {
      const manifest=readCheckoutTextSync(dir.path,'package.json')
      versions.push(manifest.version)
      const scripts=JSON.parse(manifest.text)?.scripts
      for(const key of ['pre'+script,script,'post'+script]) {
        if(typeof scripts?.[key]==='string')capture(scripts[key])
      }
    } else capture(body)
    return JSON.stringify(versions)
  } catch {return}
}
