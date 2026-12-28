import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {isAbsolute,relative,sep} from 'node:path'
import {checkoutCommand,type CheckoutAnswer,type CheckoutCommand,type CheckoutOrigin} from '../shared/checkout'
import type {TerminalBinding} from './manualTerminal'
import {checkoutEntries,permittedPath,readCheckoutText} from './checkoutFiles'
import {checkoutDiff,checkoutStatus} from './checkoutGit'
import {bindings} from './orgFolders'
import {directory} from './projectIndex'
import type {Candidate} from '../shared/projectIndex'
import {fingerprint} from './queueRecords'

type Options={db:DatabaseSync,home:string,git?:string,current:(scopeId:string,revision:number)=>void}
type Action=Extract<CheckoutCommand,{resourceId:string}>
type Proof={token:string,version:string}
type View=CheckoutOrigin&{files:Map<string,Proof>,git:Map<string,Proof&{paths:Set<string>}>,refresh:Map<string,symbol>,nonce:string}
export type GrantRequest=CheckoutOrigin&{resourceId?:string}
export type CheckoutResponse={checkout:CheckoutAnswer,binding?:TerminalBinding,resources?:string[]}

/** 仅接受本次新建的演练根以内的实际子目录。目录从组织原记录取得，不从页面路径或显示别名还原。 */
function within(home:string,path:string) {
  const part=relative(home,path)
  return !!part&&!isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep)
}

/** 把服务内部错误缩减成窗口能处理的状态，不带出 Git 诊断、临时位置、文件正文或未选项目。 */
function failure(cause:unknown) {
  const code=cause instanceof Error?cause.message:''
  if (['SOURCE_CHANGED','SOURCE_UNSUPPORTED','SCOPE_DENIED','SOURCE_LIMIT','REVISION_CONFLICT','INVALID_REQUEST'].includes(code)) return code
  return 'SOURCE_CHANGED'
}

/** 版本须属于本次查看、当前资源及原路径。同一目录被两个项目分别绑定时，原项目的印记不能跨项目使用。 */
function issue(view:View,resourceId:string,path:string,version:string) {
  const token=fingerprint([view.nonce,view.scopeId,view.revision,resourceId,path,version])
  return {token,version}
}

/** 查看凭据仅保存在当前主窗服务内，关闭或重载丢弃它们。文件正文、差异、终端输入均不写入组织记录。 */
export class CheckoutService {
  private page?:View

  /** 仅由隔离服务注入数据库、允许的演练位置及主窗当前项目核对函数，缺失 Git 时文件预览仍可用。 */
  constructor(private options:Options) {}

  /** 关闭只清理本次签发的查看印记。手动终端由主进程独立管理，切换面板不应结束进程。 */
  reset() {this.page=undefined}

  /** 文件演练的原生父目录只能是这批虚构样本或其真实子目录。收到误选的其他目录时连候选都不展开。 */
  canPick(path:string) {
    return path===this.options.home||within(this.options.home,path)
  }

  /** 每次请求与异步返回都重查原主窗项目、范围修订及页面编号，阻断切换项目后的迟到结果。 */
  private check(key:CheckoutOrigin) {
    const page=this.page
    if (!page||key.scopeId!==page.scopeId||key.viewId!==page.viewId||key.revision!==page.revision) throw Error('SCOPE_DENIED')
    this.options.current(key.scopeId,key.revision)
    return page
  }

  /** 校验旧档案指向的实际对象。移动后又在原位置建立同名目录也必须重新选择，不能复用旧目录身份。 */
  private intact(candidate:Candidate) {
    if (!within(this.options.home,candidate.path)) return false
    try {return directory(candidate.path).identity===candidate.identity}
    catch {return false}
  }

  /** 验证一个明确资源，其他项目即使同名或共享路径也不可代替。返回宿主专用的根身份，绝不传给窗口。 */
  private resolve(key:GrantRequest):TerminalBinding {
    this.check(key)
    // 手动输入会逐次核权，只读取该项目该资源的目录身份。不能每按一次键就反序列化全部仓库的模块档案。
    const row=this.options.db.prepare("SELECT json_extract(catalog,'$.candidate') AS candidate FROM org_resources WHERE scope=? AND id=? AND active=1")
      .get(key.scopeId,key.resourceId??'')
    if (!row) throw Error('SCOPE_DENIED')
    const candidate=JSON.parse(String(row.candidate)) as Candidate
    if (!this.intact(candidate)) throw Error('SOURCE_CHANGED')
    return {scopeId:key.scopeId,resourceId:key.resourceId!,path:candidate.path,identity:candidate.identity}
  }

  /** 只有主进程的专用通道能调用。未指定资源时仅许可列当前项目终端，键盘和程序参数不属于服务请求。 */
  grant(key:GrantRequest):CheckoutResponse {
    const checkout:CheckoutAnswer={viewId:key.viewId,resourceId:key.resourceId}
    try {
      if (key.resourceId) return {checkout,binding:this.resolve(key)}
      this.check(key)
      return {checkout}
    } catch (error) {return {checkout:{...checkout,error:failure(error)}}}
  }

  /** 入口与主框架各核一次结构。浏览器不能借此取得终端绑定，上传根路径、绝对程序或额外命令也会失败。 */
  async handle(raw:unknown):Promise<CheckoutResponse> {
    const parsed=checkoutCommand.safeParse(raw)
    if (!parsed.success) return {checkout:{viewId:'',error:'INVALID_REQUEST'}}
    const command=parsed.data
    const checkout:CheckoutAnswer={viewId:command.viewId}
    try {
      if (command.kind==='begin') {
        this.options.current(command.scopeId,command.revision)
        const rows=bindings(this.options.db,command.scopeId)
        const resources=rows.filter(row=>this.intact(row.index.candidate)).map(row=>row.id)
        // 解绑回执可能随服务中断而丢失。重开时由主进程按已核实的绑定对账，旧终端不能仅凭项目号恢复输出。
        this.options.current(command.scopeId,command.revision)
        this.page={...command,files:new Map(),git:new Map(),refresh:new Map(),nonce:randomUUID()}
        return {checkout,resources}
      } else if (command.kind==='leave') {
        // 旧页面的关闭可能晚于新项目进入，不得销毁另一份有效查看。
        if (this.page?.viewId===command.viewId&&this.page.scopeId===command.scopeId) this.reset()
      } else {
        checkout.resourceId=command.resourceId
        const page=this.check(command),binding=this.resolve(command)
        await this.read({command,answer:checkout,page,binding})
        // 同步列目录也会在 await 时让出执行权。若副窗此时解绑，不能把已算出的旧层或旧正文发回主窗。
        if (page!==this.check(command)||this.resolve(command).identity!==binding.identity) throw Error('SOURCE_CHANGED')
      }
    } catch (cause) {
      const {viewId,resourceId}=checkout,error=failure(cause)
      // 同一错误可能源于单文件改动或整个根被替换。只有后者使原终端和所有文件失去目录资格。
      if (error==='SOURCE_CHANGED'&&resourceId&&this.grant({...command,resourceId}).checkout.error==='SOURCE_CHANGED')
        return {checkout:{viewId,resourceId,error,invalidRoot:true}}
      return {checkout:{viewId,resourceId,error}}
    }
    return {checkout}
  }

  /** 用本轮已核准的页面和绑定生成候选结果。打开时交回原印记，真正交付前由入口再验权限。 */
  private async read({command,answer,page,binding}:{command:Action,answer:CheckoutAnswer,page:View,binding:TerminalBinding}) {
    const {path:root,resourceId}=binding
    if (command.kind==='list') {
      const layer=checkoutEntries(root,command.path)
      for (const entry of layer.entries) {
        if (entry.kind!=='file') continue
        const proof=issue(page,resourceId,entry.path,entry.stamp)
        page.files.set(resourceId+'/'+entry.path,proof)
        entry.stamp=proof.token
      }
      answer.layer=layer
    } else if (command.kind==='preview') {
      const proof=page.files.get(resourceId+'/'+command.path)
      if (!proof||command.stamp!==proof.token) throw Error('SOURCE_CHANGED')
      answer.preview=await readCheckoutText(root,command.path,proof.version)
    } else await this.git(command,binding,page,answer)
  }

  /** 只准用当前项目已确认的根校验工作树的双向关联，不跟随外部仓库指针。未授权的独立仓库保留文件功能。 */
  private async git(command:Extract<Action,{kind:'status'|'diff'}>,binding:TerminalBinding,page:View,answer:CheckoutAnswer) {
    const {scopeId,resourceId,path:root}=binding
    const peers=bindings(this.options.db,scopeId).filter(row=>row.id!==resourceId&&this.intact(row.index.candidate))
    /** 在外部只读操作前后确认根与关联根均未替换。移动的工作树不能沿用之前的分支、索引和差异。 */
    const verify=()=>{
      if (page!==this.check(command)||this.resolve(command).identity!==binding.identity||peers.some(row=>!this.intact(row.index.candidate)))
        throw Error('SOURCE_CHANGED')
    }
    const input={root,verify,allow:(path:string)=>permittedPath(root,path),git:this.options.git,
      allowedRoots:peers.map(row=>row.index.candidate.path)}
    if (command.kind==='status') {
      // 连续刷新时旧请求可能后返回。先注销旧印记，仅最新一轮能签发供当前目录使用的新清单。
      const attempt=Symbol()
      page.refresh.set(resourceId,attempt)
      page.git.delete(resourceId)
      const git=await checkoutStatus(input)
      if (page.refresh.get(resourceId)!==attempt) throw Error('SOURCE_CHANGED')
      const proof=issue(page,resourceId,'',git.stamp)
      page.git.set(resourceId,{...proof,paths:new Set(git.changes.map(row=>row.path))})
      answer.git={...git,stamp:proof.token}
    } else {
      // 原路径必须仍在原 Git 清单内。没有可靠的任务基线时绝不标为本次工作产出。
      const proof=page.git.get(resourceId)
      if (!proof||command.stamp!==proof.token) throw Error('SOURCE_CHANGED')
      if (!proof.paths.has(command.path)) throw Error('SCOPE_DENIED')
      const patch=await checkoutDiff(input,command.path,proof.version)
      if (page.git.get(resourceId)!==proof) throw Error('SOURCE_CHANGED')
      answer.patch={...patch,stamp:proof.token}
    }
    verify()
  }
}
