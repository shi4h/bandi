import {contextBridge,ipcRenderer} from 'electron'
import type {LocalBridge} from '../shared/local'

// 只提供固定业务请求、失联反馈和窗体按钮，页面不接触 IPC 事件或进程。
const bridge:LocalBridge={
  request:intent=>ipcRenderer.invoke('intent',intent),
  control:action=>ipcRenderer.invoke('control',action),
  /** 按本次订阅返回解绑函数，避免组件重载后重复提示。 */
  listen(listener) {
    const relay=()=>listener({type:'offline'})
    ipcRenderer.on('offline',relay)
    return ()=>{ipcRenderer.off('offline',relay)}
  }
}
contextBridge.exposeInMainWorld('bandi',bridge)

// 普通构建没有组织试验通道，页面无法指定测试目录或伪造原生选择结果。
declare const __ORG_PROFILE__:string
declare const __QUEUE_TRIAL__:boolean
if (typeof __ORG_PROFILE__==='string') {
  // 只有隔离队列包显示模拟端。服务端另按编译时能力校验，页面参数无权开放。
  if (typeof __QUEUE_TRIAL__==='boolean'&&__QUEUE_TRIAL__) {
    contextBridge.exposeInMainWorld('queueTrial',true)
    // 只投递“需重查”信号。实际待办内容由主窗口重新请求，副窗不接收跨范围摘要。
    if (!process.argv.includes('--bandi-organization')) contextBridge.exposeInMainWorld('onInboxChange',(listener:()=>void)=>{
      const receive=()=>listener()
      ipcRenderer.on('inbox-change',receive)
      return ()=>{ipcRenderer.off('inbox-change',receive)}
    })
    // 不传跨项目内容。队列进度与任职失效各自通知，避免打断另一窗口的编辑。
    contextBridge.exposeInMainWorld('onQueueChange',(listener:()=>void)=>{
      const receive=()=>listener()
      ipcRenderer.on('queue-change',receive)
      return ()=>{ipcRenderer.off('queue-change',receive)}
    })
  }
  contextBridge.exposeInMainWorld('organization',(action:unknown)=>ipcRenderer.invoke('organization',action))
  const secondary=process.argv.includes('--bandi-organization')
  contextBridge.exposeInMainWorld('orgSecondary',secondary)
  if (!secondary) contextBridge.exposeInMainWorld('openOrgWindow',()=>ipcRenderer.invoke('org-window'))
  // 只交付失效范围编号。窗口必须重新向服务核对接收方，不能从事件获得聊天或权限。
  contextBridge.exposeInMainWorld('onOrgChange',(listener:(id:string)=>void)=>{
    const receive=(_:unknown,id:string)=>listener(id)
    ipcRenderer.on('org-change',receive)
    return ()=>{ipcRenderer.off('org-change',receive)}
  })
}
