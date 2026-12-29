import {contextBridge,ipcRenderer} from 'electron'
import type {LocalBridge} from '../shared/local'
import {nativeTools,nativeWindows} from './nativeMode'

let listening=false
// 只提供固定业务请求、失联反馈和窗体按钮，页面不接触 IPC 事件或进程。
const bridge:LocalBridge={
  nativeWindowControls:process.platform==='darwin',
  /** 每页只登记一次未保存计数器。退出由宿主发起，窗口无法指定请求号、直接确认关闭。 */
  inspectDrafts(read) {
    if(listening||typeof read!=='function')return
    listening=true
    ipcRenderer.on('inspect-drafts',(_,id:string)=>{
      // 计数失效时让宿主提示无法核实。禁止把读取失败当成没有未保存内容。
      try{void ipcRenderer.invoke('exit-drafts',id,read()).catch(()=>{})}
      catch{ /* 文档被替换时由主进程按未核实处理。 */ }
    })
  },
  request:intent=>ipcRenderer.invoke('intent',intent),
  control:action=>ipcRenderer.invoke('control',action),
  /** 按本次订阅返回解绑函数，避免组件重载后重复提示。 */
  listen(listener) {
    const relay=()=>listener({type:'offline'})
    ipcRenderer.on('offline',relay)
    return ()=>{ipcRenderer.off('offline',relay)}
  }
}
// 仅显式编译的个人问答窗口可以请求一批验证。核对和确认仍走原有受理通道。
declare const __LIVE_PROFILE__:string
declare const __WORKBENCH__:boolean|'questions'
// 原生工作台只暴露本机设置。旧验收验证与本次客户端选择互斥，不能由页面切回中转。
if(nativeTools)bridge.tools=op=>ipcRenderer.invoke('cli-settings',op)
// 普通窗口只传本次任务和决定。实际命令、差异和复核材料必须由服务按原号提取。
if(nativeWindows){
  bridge.nativeRun=command=>ipcRenderer.invoke('native-run',command)
  bridge.nativeDelivery=command=>ipcRenderer.invoke('native-delivery',command)
}
const workbench=typeof __WORKBENCH__!=='undefined'&&__WORKBENCH__
if (!nativeTools&&(typeof __LIVE_PROFILE__==='string'||workbench)) bridge.codex=op=>ipcRenderer.invoke('codex-check',op)
if(workbench===true)bridge.projectRun=op=>ipcRenderer.invoke('project-run',op)
// 任职问答的投递凭据只在服务端有效，旧入口无权请求核验或读取任职答复。
declare const __W20_CANDIDATE__:boolean
if(nativeWindows||workbench&&typeof __W20_CANDIDATE__==='boolean'&&__W20_CANDIDATE__)
  bridge.organizationQuestion=query=>ipcRenderer.invoke('organization-question',query)
// 只开放宿主状态与主动验证。生成和重做仍经原来带修订、核对票和原生选择器的卡片决定。
if(workbench&&typeof __W20_CANDIDATE__==='boolean'&&__W20_CANDIDATE__)
  bridge.documentCheck=op=>ipcRenderer.invoke('document-check',op)
contextBridge.exposeInMainWorld('bandi',bridge)

// 普通构建没有组织试验通道，页面无法指定测试目录或伪造原生选择结果。
declare const __ORG_PROFILE__:string
declare const __QUEUE_TRIAL__:boolean
declare const __FILE_ROOT__:string
declare const __AUTH_TRIAL__:boolean
declare const __DELIVERY_TRIAL__:boolean
declare const __RECOVERY_TRIAL__:boolean
if (typeof __ORG_PROFILE__==='string') {
  // 位置只记录本产品编号。重启后由服务核实任职和当前版本，旧许可与投递意图不随位置恢复。
  if (nativeWindows||typeof __RECOVERY_TRIAL__==='boolean'&&__RECOVERY_TRIAL__) contextBridge.exposeInMainWorld('recoveryTrial',true)
  // 只有隔离队列包显示模拟端。服务端另按编译时能力校验，页面参数无权开放。
  if (typeof __QUEUE_TRIAL__==='boolean'&&__QUEUE_TRIAL__) {
    contextBridge.exposeInMainWorld('queueTrial',true)
    if (typeof __AUTH_TRIAL__==='boolean'&&__AUTH_TRIAL__) {
      // 不暴露底层执行器、回执写入或宿主程序。工作台在原项目重新读取变更后的申请。
      contextBridge.exposeInMainWorld('actionApproval',(command:unknown)=>ipcRenderer.invoke('action-approval',command))
      // 旧的单仓审批包没有复核库或独立角色。编译期单独启用，不能由页面选项或环境变量扩权。
      if (typeof __DELIVERY_TRIAL__==='boolean'&&__DELIVERY_TRIAL__)
        contextBridge.exposeInMainWorld('reviewDelivery',(command:unknown)=>ipcRenderer.invoke('review-delivery',command))
      contextBridge.exposeInMainWorld('onActionChange',(listener:(scopeId:string)=>void)=>{
        const receive=(_:unknown,scopeId:string)=>listener(scopeId)
        ipcRenderer.on('action-change',receive)
        return ()=>{ipcRenderer.off('action-change',receive)}
      })
    }
    // 只投递“需重查”信号。实际待办内容由主窗口重新请求。
    contextBridge.exposeInMainWorld('onInboxChange',(listener:()=>void)=>{
      const receive=()=>listener()
      ipcRenderer.on('inbox-change',receive)
      return ()=>{ipcRenderer.off('inbox-change',receive)}
    })
    // 不传跨项目内容。队列进度与任职失效各自通知，避免打断当前编辑。
    contextBridge.exposeInMainWorld('onQueueChange',(listener:()=>void)=>{
      const receive=()=>listener()
      ipcRenderer.on('queue-change',receive)
      return ()=>{ipcRenderer.off('queue-change',receive)}
    })
  }
  contextBridge.exposeInMainWorld('organization',(action:unknown)=>ipcRenderer.invoke('organization',action))
  // 本机工作台复用组织项目的目录授权。旧演练根只能在原构建内使用。
  if (typeof __FILE_ROOT__==='string'||nativeWindows) {
    if(!nativeWindows)contextBridge.exposeInMainWorld('fileTrial',true)
    // 手动终端与所有任务服务分离，不暴露任意频道、进程、程序路径或启动参数。
    contextBridge.exposeInMainWorld('checkout',(command:unknown)=>ipcRenderer.invoke('checkout',command))
    contextBridge.exposeInMainWorld('manualTerminal',(command:unknown)=>ipcRenderer.invoke('manual-terminal',command))
    contextBridge.exposeInMainWorld('onManualTerminal',(listener:(event:unknown)=>void)=>{
      const receive=(_:unknown,event:unknown)=>listener(event)
      ipcRenderer.on('manual-output',receive)
      return ()=>{ipcRenderer.off('manual-output',receive)}
    })
  }
  // 只交付范围、修订与能否保留分工供比较。无修订时按需重核，事件本身不赋予读取或决定权。
  contextBridge.exposeInMainWorld('onOrgChange',(listener:(id:string,keepPlan?:boolean,revision?:number)=>void)=>{
    const receive=(_:unknown,id:string,keepPlan?:boolean,revision?:number)=>listener(id,keepPlan===true,revision)
    ipcRenderer.on('org-change',receive)
    return ()=>{ipcRenderer.off('org-change',receive)}
  })
}
