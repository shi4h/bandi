import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {lstatSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {permittedPath} from './checkoutFiles'
import {checkoutStatus} from './checkoutGit'
import {localGit} from './nativeCheckout'
import type {CheckoutGit} from '../shared/checkoutGit'
import {directory,entries,manifests} from './projectIndex'
import type {Candidate} from '../shared/projectIndex'

const execute=promisify(execFile)
/** 验证 root（项目身份），返回实际目录。替换或移动后要求用户重新关联。 */
export function checkedRoot(root:Candidate) {
  try {if(directory(root.path).identity===root.identity)return root.path}catch { /* 不回显系统路径。 */ }
  throw Error('项目目录已移动或被替换，请重新添加项目。')
}

/** 从 root（已授权项目）首层清单推断技术栈，返回标签列表，不执行项目脚本。 */
export function projectStack(root:Candidate):string[] {
  const names=new Set(entries(root,{entries:4096,folders:1}).filter(entry=>entry.isFile()).map(entry=>entry.name))
  const labels=new Map(manifests).set('Package.swift','Swift').set('AGENTS.md','AGENTS.md')
  return [...new Set([...labels].filter(([name])=>names.has(name)).map(([,label])=>label))]
}

/** 在 root（项目）调用受限参数 args（由宿主构造的 string[]）。返回 Git 标准输出，限定时长、输出及本地钩子。 */
async function git(root:Candidate,args:string[]) {
  const cwd=checkedRoot(root)
  if(!lstatSync(join(cwd,'.git'),{throwIfNoEntry:false}))throw Error('需要选择 Git 仓库根目录。')
  const {stdout}=await execute('/usr/bin/git',['--no-optional-locks','-c','core.hooksPath=/dev/null',
    '-c','core.fsmonitor=false','-c','color.ui=false',...args],{cwd,timeout:15000,maxBuffer:1024*1024,
    env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C'}})
  checkedRoot(root)
  return stdout.trimEnd()
}

/** 只将已验证的 checkout 相对文件名和两列状态投影到任务记录。变更并非本轮专属，不能将排除项或截断列表宣称为全仓结论。 */
function statusText(checkout:CheckoutGit) {
  const {branch,head,changes}=checkout
  const lines=['## '+branch,head?'HEAD '+head:'尚无提交',
    '已授权普通文件变更 '+changes.length+' 项，未绑定任务基线。左列为暂存，右列为工作区，?? 表示未跟踪。']
  let size=lines.join('\n').length
  for(const {path,staged,unstaged} of changes) {
    // 暂存删除与同名未跟踪可同时出现，只有纯未跟踪才补齐 Git 的双问号。
    const row=(staged||(unstaged==='?'?'?':' '))+(unstaged||' ')+' '+path
    size+=1+row.length
    if(size>9950){lines.push('其余变更未展开。');break}
    lines.push(row)
  }
  return lines.join('\n')
}

/** 在 Windows 仅为 root 当前已选的独立检出生成只读摘要。无仓时跳过工具检测，无法核对时只返回固定原因。 */
async function windowsSummary(root:Candidate) {
  const path=checkedRoot(root)
  if(!lstatSync(join(path,'.git'),{throwIfNoEntry:false}))return ''
  // 原先固定 /usr/bin/git 在 Windows 总是静默失败。复用打包工具的本机绝对路径筛选，不经 shell 或项目脚本。
  const {git,verifyGit}=localGit()
  if(!git)return '未找到可用的本机 Git，无法核对变更。'
  // 项目任务只持有这一个根。拒绝向上发现仓库或沿工作树指针扩权，隔离索引和配置的逻辑与原文件预览一致。
  const result=await checkoutStatus({root:path,git,allowedRoots:[],allow:item=>permittedPath(path,item),verify:()=>{
    checkedRoot(root)
    verifyGit()
  }})
  if(result.state!=='ready')return '未能核实当前检出与变更，请在原项目中检查。'
  return statusText(result)
}

/** 返回 root 的任务结束快照。Windows 仅查用户选择的目录及已允许文件，Mac 保留原分支、跟踪状态和差异统计。 */
export async function gitSummary(root:Candidate) {
  if(process.platform==='win32') {
    // 换根、越界或超限不能继续拼接原摘要，也不能令已结束的任务一直占用目录。
    try {return await windowsSummary(root)}
    catch {return '项目或 Git 状态未能核实，无法展示变更。'}
  }
  try {
    const status=await git(root,['-c','core.quotePath=false','status','-sb','--untracked-files=normal'])
    const head=await git(root,['rev-parse','--verify','HEAD']).catch(()=>'')
    const changes=head?await git(root,['diff','--no-ext-diff','--no-textconv','--stat','HEAD','--']).catch(()=>''):''
    return [status,head&&'HEAD '+head,changes].filter(Boolean).join('\n').slice(0,10000)
  } catch {return ''}
}

/** 仅在用户选择独立工作树时，从 root（仓库）当前提交建立 id（任务 UUID）对应分支，返回新目录身份。
 * 目录保留供查看和后续开发，不移动原项目的未提交内容。Windows 的只读摘要不授权创建相邻目录。 */
export async function createWorktree(root:Candidate,id:string) {
  if(process.platform==='win32')throw Error('当前工作台不支持创建独立工作树。')
  const suffix=id.slice(0,12)
  const path=join(dirname(root.path),root.name+'-oncue-'+suffix)
  if(lstatSync(path,{throwIfNoEntry:false}))throw Error('独立工作目录已存在。')
  try {
    await git(root,['worktree','add','-b','oncue/'+suffix,'--',path,'HEAD'])
    return directory(path)
  } catch {throw Error('工作树创建未核实，请检查 Git 仓库、HEAD 和相邻目录。')}
}
