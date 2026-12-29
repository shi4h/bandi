import {randomUUID} from 'node:crypto'
import type {ipcMain,BrowserWindow,IpcMainInvokeEvent} from 'electron'
import {ManualTerminals} from './manualTerminal'
import type {CheckoutResponse,GrantRequest} from './checkoutService'
import {checkoutCommand,type CheckoutCommand,type CheckoutOrigin} from '../shared/checkout'
import {terminalCommand,type TerminalAnswer,type TerminalEvent} from '../shared/manualTerminal'
import type {OrgAction,OrgAnswer} from '../shared/org'

export type CheckoutWire={requestId:string}&(
  {op:'checkout',checkout:CheckoutCommand}|{op:'checkout.grant',grant:GrantRequest}
)
type Host={
  ipc:Pick<typeof ipcMain,'handle'>,
  profile:string,window:BrowserWindow,check:(event:IpcMainInvokeEvent)=>void,
  ask:(command:CheckoutWire)=>Promise<Partial<CheckoutResponse>&{requestId:string,error?:string}>
}

/** 主窗独占的文件与终端入口。业务服务提供当前项目绑定，只由宿主持有实际输入、原生进程和手动输出。 */
export class CheckoutHost {
  private active?:CheckoutOrigin
  private pending?:CheckoutOrigin
  private terminals:ManualTerminals
  private closing=false
  private closeEpoch=0
  private readonly removing=new Set<string>()

  /** 在独立演练主窗安装宿主提供的固定通道。重载时撤下查看资格，保持终端进程可由原项目再次明确展开。 */
  constructor(private host:Host) {
    this.terminals=new ManualTerminals({profile:host.profile,emit:event=>this.publish(event)})
    host.ipc.handle('checkout',(event,command)=>this.checkout(event,command))
    host.ipc.handle('manual-terminal',(event,command)=>this.terminal(event,command))
    host.window.webContents.on('did-start-loading',()=>this.reset())
  }

  /** 失联或切换后清空查看，返回原范围供主窗刷新。仅一个项目的解绑回执未知时不打断无关项目。 */
  reset(scopeId?:string){
    const prior=(this.active??this.pending)?.scopeId
    if (scopeId&&scopeId!==prior) return
    this.pending=undefined
    this.active=undefined
    return prior
  }

  /** 确认移除后暂停 projectId 的查看和输入，返回收尾函数。重复申请不启动第二次解除，确定拒绝才允许恢复原终端。 */
  removingLocal(projectId:string) {
    if(this.removing.has(projectId))return
    this.removing.add(projectId)
    this.reset(projectId)
    // 原来只等服务发解绑通知。提交后立即断线会丢通知，重加时旧终端仍可见。失联时必须按已撤销处理。
    return (rejected:boolean)=>{
      if(!rejected)this.revokeLocal(projectId)
      this.removing.delete(projectId)
    }
  }

  /** 本机项目解绑时按原 projectId 撤销查看及手动终端，即使已切到其他项目也不得恢复旧进程。 */
  revokeLocal(projectId:string) {
    this.reset(projectId)
    this.terminals.revoke(projectId,projectId)
  }

  /** 只在主窗口仍查看原项目时发送该项目的事件。其他项目仍可运行，回到原处再用会话快照补齐。 */
  private publish(event:TerminalEvent) {
    const owner=this.host.window
    if (!owner.isDestroyed()&&this.active?.scopeId===event.session.scopeId)
      owner.webContents.send('manual-output',event)
  }

  /** 按成功回执撤销原修订并返回失效的查看范围。副窗保存草稿也会推进修订，不能只按常见变更名通知主窗。 */
  changed(action:OrgAction,result:OrgAnswer) {
    if (result.error||!result.view) return
    const scope=result.view.scope
    const page=this.active??this.pending
    // 先断开旧订阅再释放解绑进程。其他目录只收起，用户核对新修订后仍可展开。
    const expired=page?.scopeId===scope.id&&page.revision!==scope.revision
    if (expired) this.reset()
    if (action.op==='remove'&&'resourceId' in action.target) this.terminals.revoke(action.scopeId,action.target.resourceId)
    return expired?scope.id:undefined
  }

  /** 浏览请求严格限制结构，开始与离开各自核对本次查看号。服务只向主进程返回的绑定永不透传给页面。 */
  private async checkout(event:IpcMainInvokeEvent,raw:unknown) {
    this.host.check(event)
    const parsed=checkoutCommand.safeParse(raw)
    if (!parsed.success) return {viewId:'',error:'INVALID_REQUEST'}
    const cmd=parsed.data,{viewId,scopeId,revision}=cmd
    // 原先先登记 active，服务拒绝前的一小段时间内可能向错误项目推送已有输出。待验证页既不能接收事件，也不能输入。
    if (cmd.kind==='begin') {
      if(this.removing.has(scopeId))return {viewId,error:'SCOPE_DENIED'}
      this.reset()
      this.pending={viewId,scopeId,revision}
    }
    const page=this.active??this.pending
    // 进入新页时上一个列表可能仍在读取文件，页面编号和本次对象都必须吻合才能交付。
    if (!page||page.viewId!==viewId||page.scopeId!==scopeId||page.revision!==revision)
      return {viewId,error:'SCOPE_DENIED'}
    if (cmd.kind==='leave') this.reset()
    else if (cmd.kind!=='begin'&&!this.active) return {viewId,error:'SCOPE_DENIED'}
    const requestId=randomUUID()
    const reply=await this.host.ask({op:'checkout',requestId,checkout:cmd})
    this.host.check(event)
    if (cmd.kind!=='leave'&&page!==(this.active??this.pending)) return {viewId,error:'SCOPE_DENIED'}
    if (reply.requestId!==requestId||reply.checkout?.viewId!==viewId) {
      if (page===this.pending) this.reset()
      return {viewId,error:'OFFLINE'}
    }
    if (cmd.kind==='begin') {
      this.pending=undefined
      if (!reply.checkout.error) {
        // 若上次解绑已提交却丢了应答，恢复输出前必须按服务本轮有效资源核销孤立进程。
        if (!reply.resources) return {viewId,error:'OFFLINE'}
        const allowed=new Set(reply.resources)
        const previous=this.terminals.handle({kind:'list',scopeId}).sessions??[]
        for (const row of previous) if (!allowed.has(row.resourceId)) this.terminals.revoke(scopeId,row.resourceId)
        this.active=page
      }
    }
    // 已核实初始目录被替换时立即撤掉原进程的输入和回放，普通文件变更不影响手动会话。
    if ('resourceId' in cmd&&reply.checkout.invalidRoot) this.terminals.revoke(scopeId,cmd.resourceId)
    return reply.checkout
  }

  /** 确认来自主窗后单独请求绑定。请求中只有范围版本和资源号，按键及控制序列不会送进工作服务。 */
  private async terminal(event:IpcMainInvokeEvent,raw:unknown):Promise<TerminalAnswer> {
    this.host.check(event)
    const parsed=terminalCommand.safeParse(raw)
    if (!parsed.success) return {error:'INVALID_REQUEST'}
    const cmd=parsed.data,page=this.active,epoch=this.closeEpoch
    // 原先把关窗冻结也报成撤权，取消后会误清空正常会话。先核对项目，再单独拦截冻结期间的新操作。
    if (!page||page.scopeId!==cmd.scopeId) return {error:'SCOPE_DENIED'}
    if (this.closing) return {error:'CLOSE_INTERRUPTED'}
    const resourceId=cmd.kind==='list'?undefined:cmd.resourceId
    const requestId=randomUUID()
    const reply=await this.host.ask({op:'checkout.grant',requestId,grant:{...page,resourceId}})
    this.host.check(event)
    // 页面失效和真实拒绝优先于关窗中断。否则关窗期间核实根目录已替换，也会遗漏原会话的撤销。
    if (page!==this.active) return {error:'SCOPE_DENIED'}
    if (reply.requestId!==requestId||reply.checkout?.viewId!==page.viewId) return {error:'OFFLINE'}
    const {error}=reply.checkout
    if (error) {
      if (resourceId&&error==='SOURCE_CHANGED') this.terminals.revoke(cmd.scopeId,resourceId)
      return {error}
    }
    // 仅核权成功仍不能放行旧操作。即使用户已取消关闭，也要丢弃此前等待中的按键、缩放和开关进程请求。
    if (this.closing||epoch!==this.closeEpoch) return {error:'CLOSE_INTERRUPTED'}
    try {return this.terminals.handle(cmd,reply.binding)}
    catch (cause) {
      const code=cause instanceof Error?cause.message:''
      return {error:['SCOPE_DENIED','SOURCE_CHANGED','INVALID_REQUEST','REVISION_CONFLICT'].includes(code)?code:'TERMINAL_UNAVAILABLE'}
    }
  }

  /** 退出检查开始时冻结新输入并返回活动数。原来先终止终端再问其他事项，导致下一次取消无法保留进程。 */
  beginClose() {
    // 用户刚点击打开就关窗时活动数仍可能为零。旧核权回执即使在取消后抵达也不能补发之前的按键。
    this.closeEpoch++
    this.closing=true
    return this.terminals.count()
  }

  /** 取消或停止未核实时只恢复新输入的核权入口，不重启、不重发原会话。 */
  cancelClose() {this.closing=false}

  /** 仅在用户确认过本轮影响后停止主窗口所持的会话。缺退出回执时必须继续保留窗口。 */
  async stopOnClose() {
    if(!this.closing)return false
    return this.terminals.shutdown()
  }
}
