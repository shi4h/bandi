import {app,dialog,shell,BrowserWindow,ipcMain,utilityProcess,type IpcMainInvokeEvent} from 'electron'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {actions,type Action} from '../shared/local'
import {trusted,type HostAnswer} from './channel'
import {orgActions,type OrgAction,type OrgAnswer} from '../shared/org'

// 只在隔离实窗的独立构建中注入新建目录。普通应用和页面参数均不能启用试验。
declare const __ORG_PROFILE__:string
const trial=typeof __ORG_PROFILE__==='string'
if (trial && app.getPath('userData')!==__ORG_PROFILE__) throw Error('测试目录不匹配')

const entry=join(__dirname,'ui','index.html')
let win:BrowserWindow
let secondary:BrowserWindow|undefined
let worker:Electron.UtilityProcess|undefined
let next=0, exiting=false
type Reply=HostAnswer&{organization?:OrgAnswer}
const replies=new Map<number,(value:Reply)=>void>()

/** 核对发件窗口、主框架和打包入口；失效框架不能重新获得权限。 */
function check(event:IpcMainInvokeEvent,owner=win) {
  if (owner.isDestroyed() || !trusted(owner.webContents,event,event.sender.mainFrame,pathToFileURL(entry).href))
    throw Error('未授权的窗口')
}

/** 仅组织和窗体操作允许副窗。来源由主进程识别，不能靠页面传入标识冒用主窗口。 */
function senderWindow(event:IpcMainInvokeEvent) {
  const owner=secondary?.webContents===event.sender?secondary:win
  check(event,owner)
  return owner
}

/** 通信序号只关联本次应答，超时后丢弃迟到回包，业务请求标识保持独立。 */
function ask(cmd:{op:string;requestId?:string;paths?:string[];organization?:unknown;secondary?:boolean}) {
  const seq=++next
  return new Promise<Reply>(resolve=>{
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
    for (const owner of [win,secondary]) {
      if (owner&&!owner.isDestroyed()&&!exiting) owner.webContents.send('offline')
    }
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

/** 只给主窗口无正文的重读信号。拆单、保存草案等不会改变项目任职，也可能增减待办。 */
function refreshInbox(action:OrgAction,result:OrgAnswer) {
  if (result.error||win.isDestroyed()) return
  const {op}=action
  // 纯读取不触发刷新，防止总览和工作卡相互拉取。提交结果仍以服务重新核对为准。
  if (op==='plan'&&!['batch','edit'].includes(action.command.kind)) return
  if (op==='queue'&&action.command.kind==='list') return
  if (['plan','queue','leadChange','remove','appoint','configure','refresh','withdraw','project','team','bind'].includes(op))
    win.webContents.send('inbox-change')
}

/** 组织入口只接收结构化意图。父目录由可信选择框单独传给服务，取消不能复用旧授权。 */
async function organization(event:IpcMainInvokeEvent,raw:unknown) {
  const owner=senderWindow(event)
  const parsed=orgActions.safeParse(raw)
  if (!parsed.success) return {requestId:'',error:'INVALID_REQUEST'}
  const {requestId,op}=parsed.data
  if (op==='open'||op==='visit') startService()
  let paths:string[]=[]
  if (op==='pick') {
    const result=await dialog.showOpenDialog(owner,{title:'选择虚构项目父目录',properties:['openDirectory','dontAddToRecent']})
    // 选择期间页面可能已经重载，重新验证窗口后才允许枚举首层候选。
    check(event,owner)
    if (!result.canceled) paths=result.filePaths
  }
  const reply=await ask({op:'organization',secondary:owner!==win,organization:parsed.data,requestId,paths})
  // 变更仅通知对窗重新核对相应范围，草稿、候选和任务卡正文始终由原窗口重新申请。
  const other=owner===win?secondary:win
  const result=reply.organization
  if (result) refreshInbox(parsed.data,result)
  // 草案和任务内容仍留在原作用域。另一窗口只收到需要重核的范围，不接收补充原文。
  if (result?.plan?.changed&&other&&!other.isDestroyed())
    other.webContents.send('org-change',result.plan.changed)
  // 队列曾误触任职变更提示，导致副窗旧预览关闭。只提示进度变化，由原窗口按当前范围重查。
  if (result?.queue&&parsed.data.op==='queue'&&parsed.data.command.kind!=='list'&&other&&!other.isDestroyed())
    other.webContents.send('queue-change')
  if (result?.view&&!result.error&&other&&!other.isDestroyed()&&
    ['leadChange','remove','appoint','configure','withdraw','project'].includes(op))
    other.webContents.send('org-change',result.view.scope.id)
  return reply.organization??{requestId,error:reply.error??'OFFLINE'}
}

/** 退出前关闭独立连接。解绑或页面重载不会触发此处理。 */
async function shutdown() {
  if (exiting) return
  exiting=true
  if (worker) await ask({op:'shutdown'})
  worker?.kill()
  app.quit()
}

/** 共用受限入口和退出保护。副窗只呈现组织，不会订阅或替换主窗的个人聊天。 */
function workspaceWindow(companion:boolean) {
  const owner=new BrowserWindow({width:1440,height:930,minWidth:900,minHeight:640,frame:false,show:false,
    webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,
      additionalArguments:companion?['--bandi-organization']:[]}})
  // 禁止任意导航、新窗口与运行时权限请求。
  owner.webContents.on('will-navigate',event=>event.preventDefault())
  owner.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  owner.webContents.session.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false))
  // 每个窗口分别决定本地未保存编辑的去留，取消关闭不能使另一个窗口退出。
  owner.webContents.on('will-prevent-unload',event=>{
    const choice=dialog.showMessageBoxSync(owner,{type:'warning',buttons:['取消','仍然离开'],
      defaultId:0,cancelId:0,message:'有未保存的草稿或待核实的尝试，离开可能丢失未保存的文字。'})
    if (choice===1) event.preventDefault()
  })
  owner.once('ready-to-show',()=>owner.show())
  return owner
}

/** 只允许主窗新开一个本机组织副窗。关闭副窗不重置主窗选择或服务状态。 */
function openCompanion(event:IpcMainInvokeEvent) {
  check(event)
  if (secondary) {secondary.restore();secondary.focus();return}
  secondary=workspaceWindow(true)
  secondary.once('closed',()=>{
    secondary=undefined
    if (win.isDestroyed()) void shutdown()
  })
  void secondary.loadFile(entry)
}

if (!app.requestSingleInstanceLock()) app.quit()
else app.whenReady().then(()=>{
  win=workspaceWindow(false)
  ipcMain.handle('intent',intent)
  if (trial) {
    ipcMain.handle('organization',organization)
    ipcMain.handle('org-window',openCompanion)
  }
  // 明确限制窗体动作，不能借此调用系统选择器或执行服务指令。
  ipcMain.handle('control',(event,value)=>{
    const owner=senderWindow(event)
    if (value==='min') owner.minimize()
    else if (value==='max') owner.isMaximized()?owner.unmaximize():owner.maximize()
    else if (value==='quit') owner.close()
  })
  // 单实例复用主窗口，退出前禁止重复关闭服务。
  app.on('second-instance',()=>{
    const current=win.isDestroyed()?secondary:win
    current?.restore()
    current?.focus()
  })
  win.once('closed',()=>{if (!secondary) void shutdown()})
  void win.loadFile(entry)
})
