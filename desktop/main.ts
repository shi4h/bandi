import {app,dialog,shell,BrowserWindow,ipcMain,utilityProcess,Notification,Menu,type IpcMainInvokeEvent} from 'electron'
import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {PersonalDesk} from './personalDesk'
import {redactSecrets} from './redaction'
import {deskActions} from '../shared/personalDesk'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import type {AgentCommand} from '../shared/agent'
import {pathToFileURL} from 'node:url'
import {actions,codeExtensions,toolOperation,type ToolOperation,type ToolSettings,type Action,type CodexStatus,type ProjectStatus} from '../shared/local'
import {agentNotice,shouldNotify,type AgentNotice} from './notice'
import {trusted,type HostAnswer} from './channel'
import {orgActions,type OrgAction,type OrgAnswer} from '../shared/org'
import {CheckoutHost,type CheckoutWire} from './checkoutHost'
import type {CheckoutResponse} from './checkoutService'
import {authCommand,type AuthCommand,type AuthAnswer} from '../shared/auth'
import {reviewCommand,type ReviewCommand,type ReviewAnswer} from '../shared/review'
import {ExitWindow} from './exitWindow'
import type {ExitImpact} from './exitImpact'

// 只在隔离实窗的独立构建中注入新建目录。普通应用和页面参数均不能启用试验。
declare const __ORG_PROFILE__:string
declare const __FILE_ROOT__:string
declare const __AUTH_TRIAL__:boolean
declare const __DELIVERY_TRIAL__:boolean
declare const __PROJECT_DELIVERY__:boolean
const trial=typeof __ORG_PROFILE__==='string'
const approval=trial&&typeof __AUTH_TRIAL__==='boolean'&&__AUTH_TRIAL__
const delivery=approval&&typeof __DELIVERY_TRIAL__==='boolean'&&__DELIVERY_TRIAL__
if (trial && app.getPath('userData')!==__ORG_PROFILE__) throw Error('测试目录不匹配')
// 运行位置只随内部服务启动，创建渲染进程前移出环境。普通构建不识别问答启动参数。
declare const __LIVE_PROFILE__:string
const live=typeof __LIVE_PROFILE__==='string'
if (live&&(trial||app.getPath('userData')!==__LIVE_PROFILE__)) throw Error('问答目录不匹配')
// 同窗能力由编译期固定。Mac 组织库仅接入个人问答，双仓包另有项目执行通道。
declare const __WORKBENCH__:boolean|'questions'
declare const __CLI_SETTINGS__:boolean
const workbench=typeof __WORKBENCH__!=='undefined'&&__WORKBENCH__
const projectWorkbench=workbench===true
if(workbench==='questions'&&(!trial||approval||live))throw Error('问答工作台目录不符')
if(projectWorkbench&&(!delivery||live))throw Error('同窗能力不完整')
const runtime=live||workbench?process.env.BANDI_CODEX_RUNTIME:undefined
if (live||workbench) delete process.env.BANDI_CODEX_RUNTIME
// 服务重连只读队列状态。随机握手不应留在渲染进程、终端或用户启动的测试命令环境中。
const projectEnv=projectWorkbench?{BANDI_PROJECT_CHANNEL:process.env.BANDI_PROJECT_CHANNEL,
  BANDI_WORKBENCH_GIT:process.env.BANDI_WORKBENCH_GIT}:undefined
if(workbench){
  delete process.env.BANDI_PROJECT_CHANNEL
  delete process.env.BANDI_WORKBENCH_GIT
}

const entry=join(__dirname,'ui','index.html')
let win:BrowserWindow
let notificationFailed=false
let pendingNotices=0
const lastNotice=new Map<string,AgentNotice&{at:number}>()
let worker:Electron.UtilityProcess|undefined
let files:CheckoutHost|undefined
let next=0, exiting=false
type Reply=HostAnswer&Partial<CheckoutResponse>&{organization?:OrgAnswer,action?:AuthAnswer,delivery?:ReviewAnswer,impact?:ExitImpact,codex?:CodexStatus,projectRun?:ProjectStatus,tools?:ToolSettings}
const replies=new Map<number,(value:Reply)=>void>()

/** 核对发件窗口、主框架和打包入口；失效框架不能重新获得权限。 */
function check(event:IpcMainInvokeEvent) {
  if (win.isDestroyed() || !trusted(win.webContents,event,event.sender.mainFrame,pathToFileURL(entry).href))
    throw Error('未授权的窗口')
}

/** 通信序号只关联本次应答。文件核权专用消息不含键盘输入，超时后不重发任何操作。 */
function ask(cmd:CheckoutWire|{op:string;requestId?:string;paths?:string[];organization?:unknown;command?:AuthCommand|ReviewCommand|AgentCommand;choice?:ToolOperation}) {
  const seq=++next
  return new Promise<Reply>(resolve=>{
    const fail=()=>{replies.delete(seq);resolve({requestId:cmd.requestId??'',error:'OFFLINE'})}
    if (!worker) return fail()
    // 真实复核还需启动独立客户端，原八秒常在收件后过早显示离线。仅新双仓交接按一次完整期限等待。
    const acquiring=delivery&&typeof __PROJECT_DELIVERY__==='boolean'&&__PROJECT_DELIVERY__&&
      cmd.op==='delivery'&&'command' in cmd&&cmd.command&&'op' in cmd.command&&cmd.command.op==='handoff'
    // 等待上限不代表允许重发。服务关闭或迟到仍撤销原应答，其余本地操作沿用短时限。
    const routing=cmd.op==='agent'&&'command' in cmd&&cmd.command&&'infer' in cmd.command&&cmd.command.infer
    const gitPush=cmd.op==='agent'&&'command' in cmd&&cmd.command&&'kind' in cmd.command&&
      (cmd.command.kind==='gitCommit'||cmd.command.kind==='gitPush')
    const gitScan=cmd.op==='agent'&&'command' in cmd&&cmd.command&&'kind' in cmd.command&&cmd.command.kind==='gitInspect'
    // 归属判断串行执行，窗口等待时间还需覆盖前一轮排队及本轮最多 45 秒的判断；本地 Git 提交推送需覆盖网络同步时间。
    const timer=setTimeout(fail,acquiring?110_000:routing?120_000:gitPush?210_000:gitScan?20_000:8000)
    replies.set(seq,value=>{clearTimeout(timer);replies.delete(seq);value?resolve(value):fail()})
    try {worker.postMessage({seq,cmd})} catch {clearTimeout(timer);fail()}
  })
}

/** 只在首次打开或明确重连时建立本地服务，独立于页面刷新与切换。 */
function startService() {
  if (worker || exiting) return
  // 重连只恢复本机执行位置，失去原观察和管道后必须重新作出验证决定。
  const env=runtime?{...process.env,...projectEnv,BANDI_CODEX_RUNTIME:runtime}:process.env
  worker=utilityProcess.fork(join(__dirname,'service.cjs'),[app.getPath('userData')],{serviceName:process.platform==='darwin'?'OnCue 本地服务':'班底本地服务',env})
  worker.on('message',msg=>{
    // 通知只含阶段，避免锁屏泄露任务正文。点击后回到工作台查看实际结果。
    if(process.platform==='darwin'&&msg.agentEvent!==undefined) {
      const event=msg.agentEvent
      const next=agentNotice.safeParse(typeof event==='string'?{phase:event}:event).data
      if(!next)return
      if(!exiting&&!win.isDestroyed()&&!win.isFocused()) {
        const now=Date.now(),key=(next.job??'')+':'+next.phase
        if(!shouldNotify(lastNotice.get(key),next,now,next.job?60_000:30_000))return
        for(const [id,value] of lastNotice)if(now-value.at>=60_000)lastNotice.delete(id)
        lastNotice.set(key,{...next,at:now})
        // 开发版 Electron 可能没有系统通知权限。Dock 计数仅统计离开窗口期间的进展，返回后清零。
        app.dock?.setBadge(String(++pendingNotices))
        if(!Notification.isSupported()){notificationFailed=true;return}
        const notice=new Notification({title:'OnCue · '+next.phase,body:'打开任务中心查看进度和结果。'})
        notice.on('click',focusWorkspace)
        notice.once('failed',()=>{notificationFailed=true})
        notice.once('show',()=>{notificationFailed=false})
        try {notice.show()}catch {notificationFailed=true}
      }
      return
    }
    if(msg.agentChanged===true) {
      if(!win.isDestroyed())win.webContents.send('agent-change')
      return
    }
    if (approval&&typeof msg.actionChanged==='string') {
      // 工作台只收范围和重读提示，执行回执仍须从原项目核权读取。
      if (!win.isDestroyed()) {
        win.webContents.send('action-change',msg.actionChanged)
        win.webContents.send('queue-change')
        win.webContents.send('inbox-change')
      }
      return
    }
    replies.get(msg.seq)?.(msg.value)
  })
  worker.on('exit',()=>{
    worker=undefined
    // 组织服务失联后不能再确认绑定，暂停主窗文件查看和手动输入，重连不会自动发送积压按键。
    files?.reset()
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

/** 由 event（IpcMainInvokeEvent）所属窗口按 action（PickSource）选择原件，返回服务预览 Promise<Reply>。路径仅来自系统选框。 */
async function chooseSources(event:IpcMainInvokeEvent,action:PickSource) {
  const macTools=typeof __CLI_SETTINGS__==='boolean'&&__CLI_SETTINGS__
  if(action.op==='source.pick'&&action.project) {
    if(!macTools)throw Error('INVALID_REQUEST')
    const picked=await dialog.showOpenDialog(win,{title:'选择项目目录，仅预览根目录说明和项目清单',
      properties:['openDirectory','dontAddToRecent']})
    check(event)
    return ask({...action,paths:picked.canceled?[]:picked.filePaths})
  }
  const single=action.op==='chat.source'||action.op==='task.source'
  const title=single?'选择当时引用的原件，仅核对该版本和位置':
    action.op==='source.pick'?'选择本地资料（最多 8 份）':'重选本次任务引用的全部原件'
  const extensions=['md','txt','xlsx']
  if(macTools)extensions.push(...codeExtensions)
  const picked=await dialog.showOpenDialog(win,{title,filters:[{name:macTools?'文本、代码和表格':'文本和表格',extensions}],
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
  if (parsed.data.op==='workspace.open') {
    // 重连清空服务端查看时，同步关闭本地输出订阅，避免旧终端仍向重新加载的页面发送数据。
    files?.reset()
    startService()
  }
  if (parsed.data.op==='task.exportPrepare') return chooseExport(event,parsed.data)
  if (parsed.data.op==='task.exportReveal') return revealExport(event,parsed.data)
  if(parsed.data.op==='project.add'||parsed.data.op==='project.remove') {
    const action=parsed.data
    if(typeof __CLI_SETTINGS__!=='boolean'||!__CLI_SETTINGS__)return {requestId:action.requestId,error:'INVALID_REQUEST'}
    if(action.op==='project.add') {
      const picked=await dialog.showOpenDialog(win,{title:'添加本地项目',buttonLabel:'添加项目',
        message:'项目智能体在此目录工作，可按所选权限读取文件、执行命令并向模型提供上下文。',properties:['openDirectory','dontAddToRecent']})
      check(event)
      if(picked.canceled)return {requestId:action.requestId,viewId:action.viewId}
      return ask({...action,paths:picked.filePaths})
    }
    // 移除只撤销本地目录关联。项目行已经显示名称和路径，页面仅向服务传递编号。
    const choice=await dialog.showMessageBox(win,{message:'从 OnCue 移除此项目？',
      detail:'定时检查会关闭。磁盘文件、聊天记录和草稿会保留。重新添加同一文件夹即可恢复会话。',
      buttons:['取消','移除项目'],cancelId:0,defaultId:0})
    check(event)
    if(choice.response!==1)return {requestId:action.requestId,viewId:action.viewId}
  }
  switch (parsed.data.op) {
    case 'chat.source':case 'task.source':case 'task.review':case 'task.redo':case 'source.pick':
      return chooseSources(event,parsed.data)
  }
  if(parsed.data.op==='agent') {
    if(typeof __CLI_SETTINGS__!=='boolean'||!__CLI_SETTINGS__)return {requestId:parsed.data.requestId,error:'INVALID_REQUEST'}
    if(process.platform==='win32'&&parsed.data.command.kind==='attachImage') {
      const {requestId,viewId,command}=parsed.data
      if(!command.project)return {requestId,viewId,agent:{error:'请先选择截图所属项目。'}}
      const ext=command.mime==='image/jpeg'?'jpg':command.mime.slice(6)
      const picked=await dialog.showSaveDialog(win,{title:'在当前项目或工作树中保存新截图',
        defaultPath:'paste-'+randomUUID().slice(0,12)+'.'+ext,filters:[{name:'截图',extensions:[ext]}],properties:['dontAddToRecent']})
      check(event)
      if(picked.canceled||!picked.filePath)return {requestId,viewId,agent:{error:'已取消保存截图。'}}
      return ask({...parsed.data,paths:[picked.filePath]})
    }
    const reply=await ask(parsed.data)
    if(reply.agent?.view)reply.agent.view.notificationFailed=notificationFailed
    // 仅由主进程执行外部打开，绝对路径在回传渲染进程前必须移除。
    if(parsed.data.command.kind==='reveal'&&reply.agent) {
      const location=reply.agent.location
      delete reply.agent.location
      if(location&&reply.agent.accepted) {
        try {
          check(event)
          if(parsed.data.command.app==='finder') {
            if(parsed.data.command.path)shell.showItemInFolder(location)
            else await shell.openPath(location)
          } else if(process.platform==='darwin') {
            const editor=['Cursor','Visual Studio Code'].find(name=>existsSync(`/Applications/${name}.app`))
            if(editor)execFile('open',['-a',editor,location],()=>void 0)
            else await shell.openPath(location)
          } else throw Error('EDITOR_UNAVAILABLE')
        } catch {return {requestId:parsed.data.requestId,agent:{error:'外部打开失败，请检查系统应用设置。'}}}
      }
    }
    return reply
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
  if (['plan','queue','leadChange','remove','appoint','configure','refresh','withdraw','project','team','bind','deadline'].includes(op))
    win.webContents.send('inbox-change')
}

/** 组织入口只接收结构化意图。父目录由可信选择框传给服务，切换范围前停止文件输出，取消不能复用旧授权。 */
async function organization(event:IpcMainInvokeEvent,raw:unknown) {
  check(event)
  const parsed=orgActions.safeParse(raw)
  if (!parsed.success) return {requestId:'',error:'INVALID_REQUEST'}
  const {requestId,op}=parsed.data
  if (['open','visit','select'].includes(op)) files?.reset()
  if (op==='open'||op==='visit') startService()
  let paths:string[]=[]
  if (op==='pick') {
    const result=await dialog.showOpenDialog(win,{title:'选择虚构项目父目录',properties:['openDirectory','dontAddToRecent']})
    // 选择期间页面可能已经重载，重新验证窗口后才允许枚举首层候选。
    check(event)
    if (!result.canceled) paths=result.filePaths
  }
  const reply=await ask({op:'organization',organization:parsed.data,requestId,paths})
  const result=reply.organization
  // 解绑结果未明时先停止文件转发，确认后的状态由同一工作台的回执和总览重读同步。
  if (result) {
    files?.changed(parsed.data,result)
    refreshInbox(parsed.data,result)
    // 单窗演练的后台模拟回执不会经过队列面板。仅模拟回执触发任务卡重读，避免列表查询循环刷新。
    if (!win.isDestroyed()&&result.queue&&parsed.data.op==='queue'&&parsed.data.command.kind==='sample')
      win.webContents.send('queue-change')
  } else if (op==='remove') files?.reset(parsed.data.scopeId)
  return reply.organization??{requestId,error:reply.error??'OFFLINE'}
}

/** 窗口只能提交受限意图，来源由主进程判断。失联、错号与重载后均不把答复交给下一页，更不能重发。 */
async function actionApproval(event:IpcMainInvokeEvent,raw:unknown):Promise<AuthAnswer> {
  check(event)
  const parsed=authCommand.safeParse(raw)
  if (!approval||!parsed.success) return {requestId:'',error:'INVALID_REQUEST'}
  const {requestId}=parsed.data
  const reply=await ask({op:'action',requestId,command:parsed.data})
  check(event)
  if (reply.requestId!==requestId||reply.action?.requestId!==requestId) return {requestId,error:'OFFLINE'}
  return reply.action
}

/** 复核与审批使用各自的严格意图。只有实际打开的原窗口能收到本任务的证据，失联不自动重发决定。 */
async function reviewDelivery(event:IpcMainInvokeEvent,raw:unknown):Promise<ReviewAnswer> {
  check(event)
  const parsed=reviewCommand.safeParse(raw)
  if (!delivery||!parsed.success) return {requestId:'',error:'INVALID_REQUEST'}
  const {requestId}=parsed.data
  // 复核可能等待两仓读取。等待期间页面重载或原框架被替换时，不能把旧答复交给新页面。
  const reply=await ask({op:'delivery',requestId,command:parsed.data})
  check(event)
  if (reply.requestId!==requestId||reply.delivery?.requestId!==requestId) return {requestId,error:'OFFLINE'}
  return reply.delivery
}

/** 关闭工作台时读取当前服务的清单。旧的审批通知不包含个人文档和其他队列，不可据其推断没有工作。 */
async function exitWork() {
  const requestId=randomUUID()
  const reply=await ask({op:'exit.impact',requestId})
  // 未完成的选择或请求可能尚未出现在服务记录中。未收到完整回执时只提示未知，不为关闭重连服务。
  const impact=reply.requestId===requestId&&!reply.error?reply.impact:undefined
  return {impact,unsettled:choosingExport||replies.size>0}
}
const closing=new ExitWindow({primary:()=>win,terminals:()=>files,read:exitWork,dialog})

/** 退出前关闭独立连接。解绑或页面重载不会触发此处理。 */
async function shutdown() {
  if (exiting) return
  exiting=true
  if (worker) await ask({op:'shutdown'})
  worker?.kill()
  app.quit()
}

/** 仅向当前复核演练服务撤销原生窗口的交付身份。原页面失效后，迟到的 Git 回执也不能再更新成果。 */
function bindDeliveryOwner(owner:BrowserWindow) {
  // 原先只在页面组件卸载时通知服务。直接关窗或刷新会跳过清理，主进程拒收应答也已晚于数据库提交。
  const revoke=()=>{void ask({op:'delivery.detach'})}
  owner.webContents.on('did-start-navigation',details=>{
    // 仅原主框架即将替换文档时失效，同页定位或子框架加载不能打断当前决定。
    if (details.isMainFrame&&!details.isSameDocument) revoke()
  })
  // 关闭可能被本人取消，故只在实际关闭或页面进程已退出时撤销，不撤回已提交的用户决定。
  owner.webContents.on('render-process-gone',revoke)
  owner.once('closed',revoke)
}

/** 创建并返回单个工作台（BrowserWindow），绑定导航、权限及退出核对。Mac 原生窗口按钮与其他入口共用关闭流程。 */
function workspaceWindow() {
  const owner=new BrowserWindow({width:1440,height:930,minWidth:900,minHeight:640,show:false,
    ...(process.platform==='darwin'?{titleBarStyle:'hidden',trafficLightPosition:{x:13,y:11}}:{frame:false}),
    webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
  if (delivery) bindDeliveryOwner(owner)
  owner.on('focus',()=>{
    if(pendingNotices){pendingNotices=0;app.dock?.setBadge('')}
  })
  // 禁止任意导航、新窗口与运行时权限请求。
  owner.webContents.on('will-navigate',event=>event.preventDefault())
  owner.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  owner.webContents.session.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false))
  // 统一在终端停止前调查当前窗与共享服务。旧的分散提示可能在用户取消前就终止进程。
  closing.bind(owner)
  owner.once('ready-to-show',()=>owner.show())
  return owner
}

/** 唤回唯一工作台。最小化或隐藏后点击 Dock 与再次启动共用此入口，关窗清理期间不重建窗口。 */
function focusWorkspace() {
  if (exiting||win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

if (!app.requestSingleInstanceLock()) app.quit()
else app.whenReady().then(()=>{
  if(typeof __CLI_SETTINGS__==='boolean'&&__CLI_SETTINGS__&&!app.isPackaged)app.dock?.setIcon(join(__dirname,'oncue.png'))
  win=workspaceWindow()
  if(process.platform==='darwin') {
    const enabled=typeof __CLI_SETTINGS__==='boolean'&&__CLI_SETTINGS__
    const send=(command:'new-task'|'command-palette')=>{
      if(!exiting&&!win.isDestroyed())win.webContents.send('menu-command',command)
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      {label:'OnCue',role:'appMenu'},
      {label:'文件',submenu:[{label:'新建任务',enabled,accelerator:'Cmd+N',click:()=>send('new-task')},{role:'close'}]},
      {role:'editMenu'},
      {label:'视图',submenu:[{label:'命令面板',enabled,accelerator:'Cmd+K',click:()=>send('command-palette')},
        {type:'separator'},{role:'resetZoom'},{role:'zoomIn'},{role:'zoomOut'},{role:'togglefullscreen'}]},
      {role:'windowMenu'}
    ]))
  }
  ipcMain.handle('intent',intent)
  if(typeof __CLI_SETTINGS__==='boolean'&&__CLI_SETTINGS__){
    // 个人文件仅通过系统选框取得。目录、清单以及删除确认均在可信主窗核对，不交给项目执行器。
    const desk=new PersonalDesk({
      pick:async action=>{
        const choice=await dialog.showOpenDialog(win,{title:deskActions[action]+' · 选择要处理的文件夹',
          properties:['openDirectory','dontAddToRecent'],buttonLabel:'预览清单'})
        if(!choice.canceled)return choice.filePaths[0]
      },
      confirm:async(folder,names)=>{
        const decision=await dialog.showMessageBox(win,{type:'warning',buttons:['取消','移入回收站'],cancelId:0,defaultId:0,
          message:`将以下 ${names.length} 个文件移入回收站？`,detail:redactSecrets(folder)+'\n'+names.join('\n')})
        return decision.response===1
      },
      trash:path=>shell.trashItem(path),reveal:path=>shell.showItemInFolder(path)
    })
    ipcMain.handle('personal-desk',(event,command)=>{check(event);return desk.handle(command)})
  }
  // 同窗项目只接受固定意图，题号、投递次数和进度都由宿主持有。
  if(projectWorkbench)ipcMain.handle('project-run',async(event,op)=>{
    check(event)
    if(!['status','begin','stop'].includes(op))throw Error('INVALID_REQUEST')
    const reply=await ask({op:'project.'+op,requestId:randomUUID()})
    return reply.projectRun??{state:'unavailable',bytes:0}
  })
  // 只允许工作台的可信主窗选择固定客户端，命令、目录和参数均由服务确定。
  if(typeof __CLI_SETTINGS__==='boolean'&&__CLI_SETTINGS__)ipcMain.handle('cli-settings',async(event,op)=>{
    check(event)
    const parsed=toolOperation.safeParse(op)
    if(!parsed.success)throw Error('INVALID_REQUEST')
    const result=await ask({op:'tools',requestId:randomUUID(),choice:parsed.data})
    if(!result.tools)throw Error('OFFLINE')
    return result.tools
  })
  // 状态查询不触发验证或恢复失联服务。普通预览和原项目演练没有这个入口。
  if (live||workbench) ipcMain.handle('codex-check',async(event,op)=>{
    check(event)
    if (op!=='verify'&&op!=='status') return {state:'blocked'}
    const result=await ask({op:'codex.'+op,requestId:randomUUID()})
    return result.codex??{state:'blocked'}
  })
  // 请求号由宿主创建。只接受当前真实框架的本次计数，页面既不能主动请求退出清单或决定是否关闭。
  ipcMain.handle('exit-drafts',(event,id,counts)=>{
    check(event)
    closing.receive(win,id,counts)
  })
  if (trial) {
    ipcMain.handle('organization',organization)
    if (approval) ipcMain.handle('action-approval',actionApproval)
    if (delivery) ipcMain.handle('review-delivery',reviewDelivery)
    // 旧演练包和普通应用都不能启用真实手动终端。终端与主窗同寿命。
    if (typeof __FILE_ROOT__==='string') files=new CheckoutHost({profile:__ORG_PROFILE__,window:win,check,ask,ipc:ipcMain})
  }
  // 系统退出、标题栏和侧栏都必须先核对编辑、在途工作和终端，取消不丢失当前内容。
  app.on('before-quit',event=>{
    if (exiting||win.isDestroyed()) return
    event.preventDefault()
    void closing.request(win)
  })
  // 只允许可信工作台控制自身，页面不能指定目标窗口。
  ipcMain.handle('control',(event,value)=>{
    check(event)
    if (value==='min') win.minimize()
    else if (value==='max') win.isMaximized()?win.unmaximize():win.maximize()
    else if (value==='quit') return closing.request(win)
  })
  app.on('second-instance',focusWorkspace)
  if (process.platform==='darwin') app.on('activate',focusWorkspace)
  win.once('closed',()=>void shutdown())
  void win.loadFile(entry)
})
