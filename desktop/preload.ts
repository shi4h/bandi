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
