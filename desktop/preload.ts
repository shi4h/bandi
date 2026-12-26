import { contextBridge, ipcRenderer } from 'electron'
import type {Bridge,Notice} from '../shared/api'

// 不把 Electron 事件本身交给网页，卸载组件时也能准确取消对应订阅。
const bridge:Bridge={
  call:cmd=>ipcRenderer.invoke('command',cmd),
  control:action=>ipcRenderer.invoke('control',action),
  listen(cb){
    const relay=(_:unknown,event:Notice)=>cb(event)
    ipcRenderer.on('notice',relay)
    return ()=>ipcRenderer.off('notice',relay)
  }
}
contextBridge.exposeInMainWorld('craft',bridge)
