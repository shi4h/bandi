import {app,dialog,shell,BrowserWindow,ipcMain,utilityProcess,type IpcMainInvokeEvent} from 'electron'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {actions,type Action} from '../shared/local'
import {trusted,type HostAnswer} from './channel'

const entry=join(__dirname,'ui','index.html')
let win:BrowserWindow
let worker:Electron.UtilityProcess|undefined
let next=0, exiting=false
const replies=new Map<number,(value:HostAnswer)=>void>()

/** 核对发件窗口、主框架和打包入口；失效框架不能重新获得权限。 */
function check(event:IpcMainInvokeEvent) {
  if (win.isDestroyed() || !trusted(win.webContents,event,event.sender.mainFrame,pathToFileURL(entry).href))
    throw Error('未授权的窗口')
}

/** 通信序号只关联本次应答，超时后丢弃迟到回包，业务请求标识保持独立。 */
function ask(cmd:{op:string;requestId?:string;paths?:string[]}) {
  const seq=++next
  return new Promise<HostAnswer>(resolve=>{
    const fail=()=>{replies.delete(seq);resolve({requestId:cmd.requestId??'',error:'OFFLINE'})}
    if (!worker) return fail()
    // 服务退出和超时走同一清理路径，不重送业务操作。
    const timer=setTimeout(fail,8000)
    replies.set(seq,value=>{clearTimeout(timer);replies.delete(seq);value?resolve(value):fail()})
    try {worker.postMessage({seq,cmd})} catch {clearTimeout(timer);fail()}
  })
}

/** 只在首次打开或明确重连时建立本地服务，独立于页面刷新与切换。 */
function startService() {
  if (worker || exiting) return
  worker=utilityProcess.fork(join(__dirname,'service.cjs'),[app.getPath('userData')],{serviceName:'班底本地服务'})
  worker.on('message',msg=>replies.get(msg.seq)?.(msg.value))
  worker.on('exit',()=>{
    worker=undefined
    // 释放等待请求，保留窗口原有内容，让用户选择是否重连。
    for (const complete of replies.values()) complete({requestId:'',error:'OFFLINE'})
    if (!win.isDestroyed()&&!exiting) win.webContents.send('offline')
  })
}

// 同一窗口一次只弹一个保存面板，避免迟到的选择替换用户正在确认的目标。
let choosingExport=false

/** 仅在服务认可当前版本已验收后选择一个 Markdown 文件。选择不等于写入，回到原主框架还须独立确认。 */
async function chooseExport(event:IpcMainInvokeEvent,action:Extract<Action,{op:'task.exportPrepare'}>) {
  if (choosingExport) return {requestId:action.requestId,error:'REVISION_CONFLICT'}
  choosingExport=true
  try {
    const checked=await ask(action)
    if (checked.error || !checked.status?.work?.review?.accepted) return checked
    // 文件名只由固定文案及版号构成，不将模型输出、任务目标或历史目录作为默认路径。
    check(event)
    const picked=await dialog.showSaveDialog(win,{title:'选择 Markdown 导出位置，稍后核对再写入',
      defaultPath:'文档-v'+action.version+'.md',properties:['dontAddToRecent'],
      filters:[{name:'Markdown',extensions:['md']}]})
    // 关闭选择器不会授予任何写入权。用户切换视图或任职时，独立服务还会重新校验。
    check(event)
    if (picked.canceled || !picked.filePath) return checked
    return await ask({...action,paths:[picked.filePath]})
  } catch {
    return {requestId:action.requestId,error:'EXPORT_FAILED'}
  } finally {choosingExport=false}
}

/** 定位成功文件只调用系统的选中入口。窗口既不能传任意路径，也不会在成功回执中取得宿主路径。 */
async function revealExport(event:IpcMainInvokeEvent,action:Extract<Action,{op:'task.exportReveal'}>) {
  const {requestId,viewId}=action
  const result=await ask(action)
  if (result.error || !result.location || result.requestId!==requestId || result.viewId!==viewId)
    return {requestId,error:result.error??'SOURCE_CHANGED'}
  // 不打开文件本身，不调用命令行。系统定位失败也不能被解释成导出失败。
  try {
    check(event)
    shell.showItemInFolder(result.location)
    return {requestId,viewId}
  } catch {return {requestId,error:'SOURCE_CHANGED'}}
}

type PickSource=Extract<Action,{op:'chat.source'|'task.source'|'task.review'|'task.redo'|'source.pick'}>

/** 原件路径只由系统选择器提供。历史回查一次限一份，重选任务或聊天资料可多选，每次返回先复核原框架。 */
async function chooseSources(event:IpcMainInvokeEvent,action:PickSource) {
  const single=action.op==='chat.source'||action.op==='task.source'
  const title=single?'选择当时引用的原件，仅核对该版本和位置':
    action.op==='source.pick'?'选择本地资料（最多 8 份）':'重选本次任务引用的全部原件'
  const picked=await dialog.showOpenDialog(win,{title,filters:[{name:'文本和表格',extensions:['md','txt','xlsx']}],
    properties:single?['openFile','dontAddToRecent']:['openFile','multiSelections','dontAddToRecent']})
  // 取消明确传空列表，不能携带先前的选区、旧授权或失效框架的路径。
  check(event)
  return ask({...action,paths:picked.canceled?[]:picked.filePaths})
}

/** 仅可信主窗口可提交通过严格校验的本地操作，失联后不自动执行旧请求。 */
async function intent(event:IpcMainInvokeEvent,raw:unknown) {
  check(event)
  const parsed=actions.safeParse(raw)
  if (!parsed.success) return {requestId:'',error:'INVALID_REQUEST'}
  if (parsed.data.op==='workspace.open') startService()
  if (parsed.data.op==='task.exportPrepare') return chooseExport(event,parsed.data)
  if (parsed.data.op==='task.exportReveal') return revealExport(event,parsed.data)
  switch (parsed.data.op) {
    case 'chat.source':case 'task.source':case 'task.review':case 'task.redo':case 'source.pick':
      return chooseSources(event,parsed.data)
  }
  return ask(parsed.data)
}

/** 退出前关闭独立连接。解绑或页面重载不会触发此处理。 */
async function shutdown() {
  if (exiting) return
  exiting=true
  if (worker) await ask({op:'shutdown'})
  worker?.kill()
  app.quit()
}

if (!app.requestSingleInstanceLock()) app.quit()
else app.whenReady().then(()=>{
  win=new BrowserWindow({width:1440,height:930,minWidth:900,minHeight:640,frame:false,show:false,
    webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
  // 禁止任意导航、新窗口与运行时权限请求。
  win.webContents.on('will-navigate',event=>event.preventDefault())
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.session.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false))
  ipcMain.handle('intent',intent)
  // 明确限制窗体动作，不能借此调用系统选择器或执行服务指令。
  ipcMain.handle('control',(event,value)=>{
    check(event)
    if (value==='min') win.minimize()
    else if (value==='max') win.isMaximized()?win.unmaximize():win.maximize()
    else if (value==='quit') win.close()
  })
  // 单实例复用主窗口，退出前禁止重复关闭服务。
  app.on('second-instance',()=>{win.restore();win.focus()})
  // 若点击关闭就终止服务，最后一笔草稿可能丢失。先由页面确认未保存或待核实内容。
  win.webContents.on('will-prevent-unload',event=>{
    const choice=dialog.showMessageBoxSync(win,{type:'warning',buttons:['取消','仍然离开'],
      defaultId:0,cancelId:0,message:'有未保存的草稿或待核实的尝试，离开可能丢失未保存的文字。'})
    if (choice===1) event.preventDefault()
  })
  win.once('closed',()=>void shutdown())
  win.once('ready-to-show',()=>win.show())
  void win.loadFile(entry)
})
