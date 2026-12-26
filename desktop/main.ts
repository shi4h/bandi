import {app,BrowserWindow,dialog,ipcMain,utilityProcess,type IpcMainInvokeEvent} from 'electron'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {commands,type Control} from '../shared/api'

const entry=join(__dirname,'ui','index.html')
let win:BrowserWindow
let worker:Electron.UtilityProcess
let next=0, exiting=false,dead=false
const replies=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void}>()

/** 验证主框架来源，其他网页和子框架均不能管理本地文件或进程。 */
function check(event:IpcMainInvokeEvent){
  const frame=event.senderFrame
  if(event.sender!==win.webContents||frame!==event.sender.mainFrame||frame.url!==pathToFileURL(entry).href)
    throw Error('未授权的窗口')
}

/** 用单调序号关联并行请求，避免终端输出和会话响应互相覆盖。 */
function ask(cmd:unknown){
  if(dead) return Promise.reject(Error('后台服务已退出，请重新启动 Craft'))
  const seq=++next
  return new Promise<any>((resolve,reject)=>{
    replies.set(seq,{resolve,reject})
    worker.postMessage({seq,cmd})
  })
}

/** 仅原生目录选择器返回的绝对路径可以切换工作区，取消时保持原状态。 */
async function control(event:IpcMainInvokeEvent,action:Control){
  check(event)
  switch(action){
    case 'min':win.minimize();break
    case 'max':win.isMaximized()?win.unmaximize():win.maximize();break
    case 'quit':win.close();break
    case 'folder':{
      const pick=await dialog.showOpenDialog(win,{properties:['openDirectory'],title:'打开可信的工作区'})
      if(pick.canceled)return false
      await ask({op:'workspace',root:pick.filePaths[0]})
      return true
    }
  }
  return false
}

/** 后台服务与窗口分离，页面重载时不打断进行中的任务。 */
function startService(){
  worker=utilityProcess.fork(join(__dirname,'service.cjs'),[app.getPath('userData'),app.isPackaged?'':app.getAppPath()],{serviceName:'Craft 本地服务'})
  worker.on('message',msg=>{
    if(msg.notice){
      if(!win.isDestroyed())win.webContents.send('notice',msg.notice)
      return
    }
    // 每条应答只能消费一次，过期消息不再交给界面。
    const reply=replies.get(msg.seq)
    replies.delete(msg.seq)
    if(msg.error)reply?.reject(Error(msg.error))
    else reply?.resolve(msg.value)
  })
  worker.on('exit',()=>{
    dead=true
    const error='后台服务已退出，请重新启动 Craft'
    for(const reply of replies.values())reply.reject(Error(error))
    replies.clear()
    if(!win.isDestroyed()&&!exiting)win.webContents.send('notice',{type:'fatal',error})
  })
}

/** 退出前让服务回收终端和子进程，超时后结束服务，避免窗口无限等待。 */
async function shutdown(){
  if(exiting)return
  exiting=true
  await Promise.race([ask({op:'shutdown'}).catch(()=>{}),new Promise(r=>setTimeout(r,3000))])
  if(!dead)worker.kill()
  app.quit()
}

// 单实例避免两个服务同时写入同一份会话状态。测试使用独立数据目录。
if(!app.requestSingleInstanceLock())app.quit()
else app.whenReady().then(()=>{
  win=new BrowserWindow({width:1440,height:930,minWidth:900,minHeight:640,frame:false,
    backgroundColor:'#121218',show:false,autoHideMenuBar:true,
    webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
  // 页面只显示随包交付的资源，禁用会离开本地页面的跳转。
  win.webContents.on('will-navigate',event=>event.preventDefault())
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  app.on('second-instance',()=>{win.restore();win.focus()})
  startService()
  ipcMain.handle('command',(event,value)=>{check(event);return ask(commands.parse(value))})
  ipcMain.handle('control',control)
  // 在窗口真正关闭之前完成资源回收，避免注销后仍有运行中的智能体。
  win.on('close',event=>{if(!exiting){event.preventDefault();void shutdown()}})
  win.once('ready-to-show',()=>win.show())
  void win.loadFile(entry)
})
