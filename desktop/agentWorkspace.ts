import {clip,redactGit} from './redaction'
import {execFile,execFileSync} from 'node:child_process'
import {promisify} from 'node:util'
import {lstatSync} from 'node:fs'
import {dirname,join,win32} from 'node:path'
import {permittedPath,resolveCheckoutItem} from './checkoutFiles'
import {directory,entries,manifests} from './projectIndex'
import {queryOptions,workbenchGit} from './workbenchGit'
import {windowsWorkbench} from './workbenchPlatform'
import type {Candidate} from '../shared/projectIndex'

const execute=promisify(execFile)
/** 验证 root（项目身份），返回实际目录。替换或移动后要求用户重新关联。 */
export function checkedRoot(root:Candidate) {
  try {if(directory(root.path).identity===root.identity)return root.path}catch { /* 不回显系统路径。 */ }
  throw Error('项目目录已移动或被替换，请重新添加项目。')
}

/** Windows 拖放和截图共用当前检出。先按原段比对目录，再用已核实根逐层检查，绝对地址不进入草稿。 */
export function projectReference(root:Candidate,path:string,extension?:string) {
  const base=checkedRoot(root)
  const prefix=base.replaceAll('/','\\')+'\\'
  const value=path.replaceAll('/','\\')
  const denied='请选择当前项目或工作树内的普通文件或目录，截图请另存为新图片。'
  if(value.slice(0,prefix.length).toLowerCase()!==prefix.toLowerCase())throw Error(denied)
  const name=value.slice(prefix.length).replaceAll('\\','/')
  if(!permittedPath(base,name))throw Error(denied)
  if(extension) {
    if(win32.extname(name).toLowerCase()!==extension||lstatSync(join(base,name),{throwIfNoEntry:false}))throw Error(denied)
  } else resolveCheckoutItem(base,name)
  checkedRoot(root)
  return name
}

/** 从 root（已授权项目）首层清单推断技术栈，返回标签列表，不执行项目脚本。 */
export function projectStack(root:Candidate):string[] {
  const names=new Set(entries(root,{entries:4096,folders:1}).filter(entry=>entry.isFile()).map(entry=>entry.name))
  const labels=new Map(manifests).set('Package.swift','Swift').set('AGENTS.md','AGENTS.md')
  return [...new Set([...labels].filter(([name])=>names.has(name)).map(([,label])=>label))]
}

function gitCommand(root:Candidate&{main?:Candidate},args:string[]) {
  const cwd=checkedRoot(root)
  if(!lstatSync(join(cwd,'.git'),{throwIfNoEntry:false}))throw Error('需要选择 Git 仓库根目录。')
  const tool=workbenchGit()
  const options=windowsWorkbench?queryOptions(cwd,args,root.main&&checkedRoot(root.main)):args
  const flags=['--no-optional-locks','-c','core.hooksPath='+tool.empty,'-c','core.fsmonitor=false','-c','color.ui=false',...options]
  const env={...tool.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:tool.empty,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',GIT_NO_REPLACE_OBJECTS:'1',LC_ALL:'C'}
  return {tool,flags,options:{cwd,windowsHide:true,timeout:15000,maxBuffer:1024*1024,env}}
}

/** 在 root（项目）调用受限参数 args（由宿主构造的 string[]）。返回 Git 标准输出，exact（boolean）为真时保留补丁尾部空白。 */
export async function git(root:Candidate&{main?:Candidate},args:string[],exact=false) {
  const {tool,flags,options}=gitCommand(root,args)
  const {stdout}=await execute(tool.file,flags,options)
  tool.verify()
  checkedRoot(root)
  return exact?stdout:stdout.trimEnd()
}

/** 返回 root（项目）当前分支、HEAD、跟踪状态和变更统计。只读本地远端跟踪引用。 */
export async function gitSummary(root:Candidate) {
  try {
    const status=await git(root,['-c','core.quotePath=false','status','-sb','--untracked-files=normal'])
    const head=await git(root,['rev-parse','--verify','HEAD']).catch(()=>'')
    const changes=head?await git(root,['diff','--no-ext-diff','--no-textconv','--stat','HEAD','--']).catch(()=>''):''
    return clip(redactGit([status,head&&'HEAD '+head,changes].filter(Boolean).join('\n')),10000)
  } catch {return ''}
}

const statusArgs=['status','--porcelain=v1','-z','--no-renames','-uall']
function changedFiles(status:string) {
  if(!status)return []
  if(!status.endsWith('\0')||status.includes('\uFFFD'))return
  const rows=status.slice(0,-1).split('\0')
  if(rows.some(row=>row.length<4||row[2]!==' '))return
  return rows.map(row=>row.slice(3))
}

/** 握手后紧邻写管道的同步复核。只查询上游实际清单，超时或不完整时拒绝投递。 */
export function sameChangedFiles(root:Candidate&{main?:Candidate},files:string[]) {
  // 登记的受控工作树沿用 treeProduct 的范围，出现忽略文件也会使本次核对失效。
  const {tool,flags,options}=gitCommand(root,root.main?[...statusArgs,'--ignored']:statusArgs)
  const status=execFileSync(tool.file,flags,{...options,timeout:1000,encoding:'utf8',stdio:['ignore','pipe','pipe']})
  tool.verify()
  checkedRoot(root)
  return JSON.stringify(changedFiles(status))===JSON.stringify(files)
}

/** 为 root（已授权的 Git 根目录 Candidate）读取暂存、工作区和未跟踪路径。
 * 返回 Promise<string[] | undefined>，读取失败或路径不完整时禁止据此跳过验证。 */
export async function gitChangedFiles(root:Candidate):Promise<string[]|undefined> {
  try {
    // 与 workspace.status 一致，保留含空格的路径，重命名拆成删除和新增。
    return changedFiles(await git(root,statusArgs))
  } catch {return undefined}
}

/** 判断 root（Candidate，用户授权目录）是否有 Git 元数据，返回 boolean。 */
export function gitProject(root:Candidate) {
  return !!lstatSync(join(checkedRoot(root),'.git'),{throwIfNoEntry:false})
}

/** 由仓库与宿主步骤编号推导唯一的审批、创建和复验目标。 */
export function worktreeTarget(root:Candidate,id:string) {
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))throw Error('工作树编号无效。')
  const suffix=id.slice(0,12)
  return {path:join(dirname(root.path),root.name+'-oncue-'+suffix),branch:'oncue/'+suffix}
}

/** 从 root（仓库）的 base（已确认提交，默认 HEAD）建立 id（任务 UUID）对应分支，返回新目录身份。
 * 目录保留供查看和后续开发，不移动原项目的未提交内容。 */
export async function createWorktree(root:Candidate,id:string,base='HEAD') {
  const {path,branch}=worktreeTarget(root,id)
  if(lstatSync(path,{throwIfNoEntry:false}))throw Error('独立工作目录已存在。')
  try {
    await git(root,['worktree','add','-b',branch,'--',path,base])
    const tree=directory(path)
    return windowsWorkbench?{...tree,main:root}:tree
  } catch {throw Error('工作树创建未核实，请检查 Git 仓库、HEAD 和相邻目录。')}
}
