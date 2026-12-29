import {lstatSync,realpathSync} from 'node:fs'
import {relative} from 'node:path'
import {CheckoutService} from './checkoutService'
import {directory,resolveLocal} from './projectIndex'
import type {Records} from './records'
import type {OrganizationService} from './organization'

/** 只核对已授权的 path 及其目录链，返回和登记 identity 一致的物理对象。父级重定向时不探测其下的文件。 */
export function checkedProject(path:string,identity:string) {
  if(resolveLocal(path)!==path)throw Error('SOURCE_CHANGED')
  // 同名目录重建后不能把旧选框的授权或终端输入转给另一个磁盘对象。
  const candidate=directory(path)
  if(candidate.identity!==identity)throw Error('SOURCE_CHANGED')
  return candidate
}

/** 按服务持有的 records 核实当前任职、最近已订阅聊天和项目关联。仅取该 chatId 的授权，修订按正整数协议加一。 */
function current(records:Records,chatId:string,revision:number) {
  if(process.platform!=='win32'||!records.projects)throw Error('SCOPE_DENIED')
  const {scopeId,botId,permission}=records.identity()
  // 不能按聊天标题、项目目录名称或列表顺序认领授权。只查当前归属，不为每次按键读取其他会话及草稿。
  const row=records.db.prepare(`SELECT f.path,f.identity,c.revision FROM last_view v
    JOIN chats c ON c.scope=v.scope AND c.id=v.chat
    JOIN local_projects.folders f ON f.scope=c.scope AND f.chat=c.id
    WHERE v.scope=? AND v.chat=? AND c.bot=? AND f.path IS NOT NULL`).get(scopeId,chatId,botId)
  if(!row||typeof row.path!=='string'||typeof row.identity!=='string')throw Error('SCOPE_DENIED')
  // 解绑再添加相同目录可以沿用原聊天，先核对修订再访问该根，不能凭相同物理身份恢复旧页。
  if(typeof row.revision!=='number'||row.revision+1!==revision)throw Error('REVISION_CONFLICT')
  return {scopeId,botId,permission,candidate:checkedProject(row.path,row.identity)}
}

/** 对宿主定位的 git.exe 取得文件身份。工具被换、链接或删除后拒绝原请求，不从项目或调用方指定的位置补找。 */
function gitIdentity(path:string) {
  const info=lstatSync(path,{bigint:true})
  if(!info.isFile()||!info.ino||!info.size||relative(path,realpathSync.native(path)))throw Error('SOURCE_CHANGED')
  return [info.dev,info.ino,info.size,info.ctimeNs,info.mtimeNs].join('/')
}

/** 为服务或一次复核固定本机 Git 身份。缺失时保留文件入口，查仓前后必须调用返回的 verifyGit 重验同一工具。 */
export function localGit() {
  try {
    const {localGitTool}:{localGitTool:()=>string}=require('../scripts/file-tools.mjs')
    const git=localGitTool()
    if(git) {
      const original=gitIdentity(git)
      return {git,verifyGit:()=>{
        if(gitIdentity(git)!==original)throw Error('SOURCE_CHANGED')
      }}
    }
  } catch { /* 不把安装位置或系统错误交给窗口。没有核实的程序不得参与 Git 查询。 */ }
  return {git:undefined,verifyGit:()=>{}}
}

/** 仅由 Windows 服务绑定。新版组织从当前项目取精确资源，旧个人入口只验证聊天，两种授权不能互借。 */
export function nativeCheckout(records:Records,organization?:OrganizationService):CheckoutService {
  if(process.platform!=='win32')throw Error('SCOPE_DENIED')
  if(organization)return new CheckoutService({
    db:records.db,...localGit(),current:(id,revision)=>organization.verifyCheckout(id,revision),
    // 一项目录被替换不能让整个项目失效。交由查看服务逐项收回旧凭据并单独结束该目录的终端。
    intact:({path,identity})=>{
      try {checkedProject(path,identity);return true}
      catch {return false}
    }
  })
  return new CheckoutService({project:(chatId,revision)=>current(records,chatId,revision),...localGit()})
}
