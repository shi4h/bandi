import {randomUUID} from 'node:crypto'
import type {BrowserWindow,MessageBoxSyncOptions,dialog} from 'electron'
import {exitDrafts,type ExitDrafts} from '../shared/exit'
import type {CheckoutHost} from './checkoutHost'
import type {ExitImpact} from './exitImpact'
import {exitPrompt} from './exitPrompt'

type Report={impact?:ExitImpact,unsettled:boolean}
type Host={
  primary:()=>BrowserWindow,
  terminals:()=>Pick<CheckoutHost,'beginClose'|'cancelClose'|'stopOnClose'>|undefined,
  read:()=>Promise<Report>,dialog:Pick<typeof dialog,'showMessageBoxSync'>
}
type Pending={id:string,finish:(value?:ExitDrafts)=>void}

/** 应用退出和原生关闭共用同一份核对。页面只提供计数，确认权始终由主进程持有。 */
export class ExitWindow {
  private pending?:Pending
  private approved=false
  private revision=0
  private checking=false

  /** 工作台和终端由主进程绑定，调查时再读取，以便覆盖页面刷新和服务重连。 */
  constructor(private host:Host){}

  /** 只接受已核对主框架交回的本次分类计数。错窗、重复、超时或替换页面不能改变另一份清单。 */
  receive(owner:BrowserWindow,id:unknown,raw:unknown){
    if(owner!==this.host.primary())return
    const pending=this.pending
    if(!pending||pending.id!==id)return
    const result=exitDrafts.safeParse(raw)
    pending.finish(result.success?result.data:undefined)
  }

  /** 关闭时直接问原页面的编辑器，超时表示未知。不能为退出读取编辑原文或重连已断开的服务。 */
  private inspect(owner:BrowserWindow):Promise<ExitDrafts|undefined>{
    const id=randomUUID()
    return new Promise(resolve=>{
      const timer=setTimeout(()=>finish(),2500)
      const finish=(edits?:ExitDrafts)=>{
        // 超时、换页、正常答复可能相继到达。先核对编号再释放，不能删除下一轮正在等的清单。
        if(this.pending?.id!==id)return
        clearTimeout(timer)
        this.pending=undefined
        resolve(edits)
      }
      // 脚本尚未装载、渲染器已退出时也要提示编辑状态无法核实，不用空数组替代。
      this.pending={id,finish}
      try {owner.webContents.send('inspect-drafts',id)}
      catch {finish()}
    })
  }

  /** 单纯重载仍保留原生离开保护。已经完成本轮合并确认时不再弹第二个决定，以免终端已停后才收到取消。 */
  bind(owner:BrowserWindow){
    owner.on('close',event=>{
      if(this.approved||event.defaultPrevented)return
      event.preventDefault()
      void this.request(owner)
    })
    // 刷新可能发生在编辑器已报数、服务仍在读库的间隔。换页使整份决定失效，不能让新页面沿用原确认。
    owner.webContents.on('did-start-navigation',details=>{
      if(details.isMainFrame&&!details.isSameDocument)this.replaced(owner)
    })
    owner.webContents.on('render-process-gone',()=>this.replaced(owner))
    owner.once('closed',()=>this.pending?.finish())
    // 只有同一份已确认的退出决定可跳过卸载保护，刷新本身没有全局退出权。
    owner.webContents.on('will-prevent-unload',event=>{
      if(this.approved)return event.preventDefault()
      if(this.checking)return
      // 仍然离开只放行当次导航，下次关闭窗口必须重新询问。
      const choice=this.host.dialog.showMessageBoxSync(owner,{type:'warning',buttons:['取消','仍然离开'],
        defaultId:0,cancelId:0,message:'有未保存的草稿或待核实的尝试，离开可能丢失未保存的文字。'})
      if(choice===1)event.preventDefault()
    })
  }

  /** 换页或渲染器退出时作废该页报数。主窗已批准却仍被新页接管时，只恢复后续输入，绝不复活已结束进程。 */
  private replaced(owner:BrowserWindow){
    this.revision++
    this.pending?.finish()
    if(!this.approved||owner.isDestroyed())return
    this.approved=false
    this.host.terminals()?.cancelClose()
    owner.setEnabled(true)
  }

  /** 调查时用户不能再改编辑器。弹框期间把父窗输入交还系统模态框管理，避免已禁用的父窗阻塞取消操作。 */
  private decide(owner:BrowserWindow,prompt:MessageBoxSyncOptions){
    owner.setEnabled(true)
    try{return this.host.dialog.showMessageBoxSync(owner,prompt)===1}
    finally{if(!owner.isDestroyed())owner.setEnabled(false)}
  }

  /** 每次关闭都核对主页面和全部工作。只有本轮确认有效时才可结束手动终端并关闭工作台。 */
  async request(owner:BrowserWindow){
    if(this.checking||this.approved||owner!==this.host.primary()||owner.isDestroyed())return
    const revision=this.revision,files=this.host.terminals()
    // 页面在异步调查期间被替换时，旧编辑计数和原确认都不能应用到新页面。
    const valid=()=>!owner.isDestroyed()&&this.revision===revision
    this.checking=true
    try{
      // 先暂停终端输入，避免调查结束和用户确认之间新增未核实工作。
      const terminals=files?.beginClose()??0
      owner.setEnabled(false)
      const [edits,work]=await Promise.all([this.inspect(owner),this.host.read()])
      // 只显示本次清单。无法取得调查期间已销毁的窗口或发生异常，均不得绕过确认结束终端。
      if(!valid())return
      const prompt=exitPrompt({...work,edits,terminals})
      if(prompt&&!this.decide(owner,prompt))return
      // 系统对话框与停止等待期间同样可能换页。旧确认不能终止新页面的输入或跳过它的未保存保护。
      if(!valid())return
      if(terminals&&!await files?.stopOnClose()){
        if(valid())this.decide(owner,{type:'warning',message:'尚未核实终端退出，请稍后再试。'})
        return
      }
      // 仅当前决定对应的窗口可跳过卸载提示。保持实际 close 事件，保留原有服务解绑与退出回调。
      if(!valid())return
      this.approved=true
      owner.close()
    } catch{
      // 原生关闭若抛错，必须收回本轮批准，否则下一次关闭会跳过草稿核对，页面也无法恢复输入。
      this.approved=false
      if(!owner.isDestroyed())this.decide(owner,{type:'warning',message:'未能完成退出核对，请保留当前窗口并重试。'})
    } finally{
      // 用户取消时不销毁页面、不撤销查看，也不自动补送终端按键。已批准离开的窗口不再接收输入。
      if(!this.approved)files?.cancelClose()
      if(!owner.isDestroyed()&&!this.approved)owner.setEnabled(true)
      this.checking=false
    }
  }
}
