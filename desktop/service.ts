import {projectSelection} from '../shared/local'
import {ProviderInstances} from './providers/registry'
import type {LiveCodex} from './providers/liveCodex'
import type {MacCli} from './providers/macCli'
import {nativeTools,nativeWindows} from './nativeMode'
import {nativeCheckout} from './nativeCheckout'
import {initializeNativeQueue,enableNativeQueue} from './nativeQueue'
import {initializeNativeRuns} from './nativeRunLog'
import {initializeNativeHistory} from './history'
import {NativeRuns} from './nativeRuns'
import {initializeNativeDelivery} from './nativeDeliveryRecords'
import {NativeDelivery} from './nativeDelivery'
import {nativeDeliveryCommand} from '../shared/nativeDelivery'
import {initializeOrganizationQuestions} from './organizationQuestionStore'
import {enableNativePersonalSelection} from './memoryInput'
import {NativeDocument} from './providers/documentChannel'
import {ProjectTracking} from './providers/projectTracking'
import {questionProvider} from './providers/questions'
import {Channel} from './channel'
import {Records} from './records'
import {initializeOrg} from './orgRecords'
import {OrganizationService} from './organization'
import {enableLoginForm} from './loginForm'
import {enableQueueReading} from './queueReading'
import {OrganizationQuestion} from './organizationQuestion'
import {recoverQueue} from './queueSchedule'
import {isolateProject} from './queueState'
import {InboxService} from './inboxService'
import {CheckoutService} from './checkoutService'
import {AuthService} from './authService'
import {initializeAuth,recoverAuth} from './authRecords'
import {initializeReview} from './reviewRecords'
import {ReviewService} from './reviewService'
import {DeskTracking} from './reviewDesk'
import {atomic} from './queueRecords'
import {exitImpact} from './exitImpact'
import type {TaskHarness} from './taskDesk'
import type {AuthTarget} from '../shared/auth'
import type {ReviewAnswer,ReviewCommand} from '../shared/review'

// 试验目录在独立打包时固定，不接受环境变量、页面或已有用户目录指定的库。
declare const __QUESTION_PROFILE__:string
declare const __QUESTION_SETUP__:(instances:ProviderInstances,scopeId:string)=>TaskHarness|undefined
declare const __ORG_PROFILE__:string
declare const __QUEUE_TRIAL__:boolean
declare const __FILE_ROOT__:string
declare const __FILE_GIT__:string
declare const __AUTH_TRIAL__:boolean
declare const __DELIVERY_TRIAL__:boolean
declare const __AUTH_SEED__:(db:Records['db'],home:string)=>AuthTarget
declare const __PROJECT_TRIAL__:boolean
type NativeHandoff=(command:ReviewCommand)=>Promise<ReviewAnswer>
declare const __PROJECT_SEED__:(session:{
  tracking?:ProjectTracking
  db:Records['db'],home:string,auth:AuthService,providers:ProviderInstances,
  delivery?:{git:string,owner:(scope:string)=>string,reviews:ReviewService}
})=>NativeHandoff
const trial=typeof __ORG_PROFILE__==='string'
if (trial && process.argv[2]!==__ORG_PROFILE__) throw Error('测试目录不匹配')
// 问答专用包与项目演练包互斥。编译时指定本次临时目录，运行时不查找或装载第三方脚本。
const personal=typeof __QUESTION_PROFILE__==='string'
if (personal&&(trial||process.argv[2]!==__QUESTION_PROFILE__)) throw Error('问答试验目录不匹配')
// 真实个人问答与合成演练、项目控制器互斥，不能借另一构建的数据或环境开通。
declare const __LIVE_PROFILE__:string
declare const __LIVE_SETUP__:typeof LiveCodex
declare const __LOCAL_CLI__:typeof MacCli
const live=typeof __LIVE_PROFILE__==='string'
// 同版验收的历史档位只能在宿主核实本轮隔离库后建立。页面不能传入档位、管道或外部资格。
declare const __W20_CANDIDATE__:boolean
declare const __W20_PAIR__:typeof __PROJECT_SEED__
declare const __WIN_ROLE__:string
const w20=typeof __W20_CANDIDATE__==='boolean'&&__W20_CANDIDATE__&&typeof __WIN_ROLE__==='string'?__WIN_ROLE__:''
declare const __W20_SETUP__:(session:{records:Records,providers:ProviderInstances,created:boolean})=>
  {codex?:LiveCodex,document?:import('./providers/liveDocument').LiveDocument,harness?:TaskHarness,accepted?:()=>void}
declare const __WORKBENCH__:boolean|'questions'
const workbench=typeof __WORKBENCH__!=='undefined'&&__WORKBENCH__
if (live&&(trial||personal||process.argv[2]!==__LIVE_PROFILE__)) throw Error('问答目录不匹配')

// 独立服务只接收父进程传入的数据目录，不读取其他客户端的历史。
/** 只把可解释的数据库版本冲突传给窗口，不暴露路径或误触发无限重连。 */
function start() {
  try {
    const approval=trial&&typeof __AUTH_TRIAL__==='boolean'&&__AUTH_TRIAL__&&typeof __FILE_ROOT__==='string'
    // 登录补充沿用原 W17-L 审批库，绝不能把它当双仓复核库重开或登记开发交付资格。
    const login=w20==='login'
    // 缺少 Git 不应挡住个人工作区。两种本人用途共用同一套原库与只读核权，交付资格另按本次管道检查。
    const desk=w20==='desk'||w20==='desktext'
    const delivery=approval&&!login&&typeof __DELIVERY_TRIAL__==='boolean'&&__DELIVERY_TRIAL__&&typeof __FILE_GIT__==='string'
    let created=false
    // 只有本次全新专用库完成建表才播种。文件存在但缺少样本也不能在重开时补发许可。
    const records=new Records(process.argv[2],nativeWindows?{nativeWork:true,chatIsolation:true,initialize(db,scope){
      // 新工作区在一笔事务内装配所有业务表。历史应用、演练授权和用户原件不进入新版库。
      initializeOrg(db,scope)
      initializeOrganizationQuestions(db)
      initializeNativeQueue(db)
      initializeNativeDelivery(db)
      initializeNativeRuns(db)
      initializeNativeHistory(db)
      created=true
    }}:approval?{approval:true,delivery:delivery||undefined,
      // 仅普通工作区的新库支持本人新建强隔离要求。专用夹具、原平台与历史库不推测权限。
      chatIsolation:desk?true:undefined,initialize(db,scope) {
      // 复核试验独立建库。不能读入旧审批申请并假定另一任职也取得了服务端检出权限。
      if (delivery) initializeReview(db,scope)
      else initializeAuth(db,scope)
      created=true
    }}:trial?{initialize:initializeOrg}:undefined)
    // 工作台只有一份组织会话，切换范围时由服务重验目录候选和换任核对号。
    const queue=trial&&typeof __QUEUE_TRIAL__==='boolean'&&__QUEUE_TRIAL__
    // 连接在首次播种前及服务重开时都关闭模拟提交，避免重连丢掉原生凭据后可从队列手工补出回执。
    const project=approval&&queue&&typeof __PROJECT_TRIAL__==='boolean'&&__PROJECT_TRIAL__
    // 组织工作台只给个人会话注册 Codex，不能由模拟队列取得项目审批或双仓执行资格。
    if(workbench==='questions'&&(!queue||approval||personal||live))throw Error('问答工作台能力不符')
    if(workbench===true&&(!project||(!delivery&&!login)||live||personal))throw Error('同窗能力不完整')
    // 模拟队列只在独立、无真实端口的新库复跑。其余角色保持原本的原生凭据约束。
    const queueSample=w20==='qsim'
    // 只有这次新建的登录审批库能绑定写后表头。其他队列、历史库和个人工作区不注册此内存演练。
    if(login&&created)enableLoginForm(records.db)
    if (project&&!queueSample) isolateProject(records.db,delivery?'delivery':'proposal')
    // 只有本次新建的隔离队列服务负责失联核对，普通应用与其他预览均不读取队列执行记录。
    if (approval&&!created) atomic(records.db,()=>recoverAuth(records.db))
    if (queue) recoverQueue(records.db)
    // 只读总览与队列共用既有本机事实。普通应用都没有跨范围汇总服务。
    const inbox=queue?new InboxService(records):undefined
    const organization=trial?new OrganizationService(records.db,false,queue,inbox):undefined
    // 目录来自当前已核验的项目绑定。个人对话、旧演练根与任意页面路径均不能作为检出凭据。
    const checkout=nativeWindows?nativeCheckout(records,organization):organization&&typeof __FILE_ROOT__==='string'?new CheckoutService({
      db:records.db,home:__FILE_ROOT__,git:typeof __FILE_GIT__==='string'?__FILE_GIT__:undefined,
      current:(id,revision)=>organization.verifyCheckout(id,revision)
    }):undefined
    // 操作核对只绑定当前工作台选中的项目。消息仅传范围和未完数量，正文须回原步骤查证。
    const auth=approval&&organization&&queue?new AuthService({
      db:records.db,home:__FILE_ROOT__,desk:w20==='desk'&&created,
      owner:(scope,_secondary,leave)=>organization.actionOwner(scope,leave),
      // 退出时独立查本次服务状态。普通变更仅通知原范围失效，避免反复统计全库。
      notify:scope=>process.parentPort.postMessage({actionChanged:scope})
    }):undefined
    // 沿用项目绑定和无正文通知。复核服务不取得原始聊天通道，也不能向本机工具申请新的操作。
    const reviews=delivery&&auth&&organization?new ReviewService({db:records.db,home:__FILE_ROOT__,git:__FILE_GIT__,
      owner:scope=>organization.actionOwner(scope),notify:scope=>auth.changed(scope)}):undefined
    // 只给全新项目包的独立通道提供主窗身份。重开不恢复发送资格，也不能沿用模拟审批造样。
    // 普通进程没有实测授权，注册表保持空。只有独立编译的宿主可以在本服务内登记受控实例。
    const providers=new ProviderInstances()
    // 重开时只恢复原队列，不重新分配提议通道或给旧任务补发权限。
    // 工作区首启也必须等启动器明确握手。重开仅保留原决定和受限历史，不创建第二个提议通道。
    // 无 Git 的个人用途不创建跟踪对象。既不能走普通双仓，也不能回退到专用试验中的自动提议。
    const canTrack=workbench===true&&created&&!login&&w20!=='desktext'
    const tracking=canTrack?(w20==='desk'?new DeskTracking():new ProjectTracking()):undefined
    let handoff:NativeHandoff|undefined
    if (auth&&created) {
      // 并发时只允许专用新库的一对受控独立提议。角色校验不通过时由原受理端拒绝。
      const seed=w20==='qpair'&&typeof __W20_PAIR__==='function'?__W20_PAIR__:
        typeof __PROJECT_SEED__==='function'?__PROJECT_SEED__:undefined
      if(project&&!seed)throw Error('CAPABILITY_UNVERIFIED')
      if (project) handoff=seed!({db:records.db,home:__FILE_ROOT__,auth,providers,tracking,
        delivery:reviews&&organization?{git:__FILE_GIT__,owner:id=>organization.actionOwner(id),reviews}:undefined})
      else auth.seed(__AUTH_SEED__(records.db,__FILE_ROOT__))
    } else auth?.changed('')
    // 仅宿主可登记该范围的问答实例。选中它不授予任务执行器或任何项目端口。
    const candidate=workbench&&typeof __W20_SETUP__==='function'?__W20_SETUP__({records,providers,created}):undefined
    const harness=personal?__QUESTION_SETUP__(providers,records.identity().scopeId):candidate?.harness
    // 一个范围只能注册一次问答端口，W20 的出站观测也走原核权与传输。
    // 原生构建不创建旧中转实例。注入缺失时中止本次初始化，不把用户问题改送其他目标。
    if(nativeTools&&typeof __LOCAL_CLI__!=='function')throw Error('CLIENT')
    const tools=nativeTools?new __LOCAL_CLI__(records,providers,process.argv[2]):undefined
    // 本机个人问答只接受本人选中的一条有效记忆。不能从旧工作台、组织问答或项目任务取得通用开关。
    if(nativeWindows&&tools&&organization){
      enableNativePersonalSelection(records)
      organization.bindNativeTools(()=>tools.settings('list'))
    }
    const codex=nativeTools?undefined:candidate?candidate.codex:live||workbench?new __LIVE_SETUP__(records,providers):undefined
    // 本机文档使用独立目标和领取票。旧版四证、模拟器和普通问答本身均不能直接签发文档动作。
    const nativeDocument=nativeWindows&&tools?new NativeDocument(records,providers):undefined
    const tasks=nativeDocument?{document:nativeDocument,quick:nativeDocument.quick}:harness
    const channel=new Channel(records,questionProvider(providers,records),tasks,candidate?.accepted)
    // 个人问答资格不能用于项目。只读步骤独立签发、只用本任职的已确认文字，重开不续发。
    const reading=queue&&auth&&(desk||w20==='qread')
      ?enableQueueReading({db:records.db,created,notify:scope=>auth.changed(scope)}):undefined
    // 重开只回查原任期已受理的结果，旧库不补表、旧资格不复用。首次外发始终要本人再核对。
    const organizationQuestion=organization&&workbench&&(nativeWindows||desk||w20==='org')
      ?new OrganizationQuestion(organization,records,created&&!nativeWindows,undefined,tools):undefined
    // 队列仍是唯一的领取与恢复入口，真实端只处理已经核对的尝试。通知仅包含变更范围，回报原文须按原号核权。
    const notify=(scope:string)=>{
      // 总管等待名额时只接收资源变更信号，不读取项目原文。唤醒后另在短事务内核实是否能领取。
      records.agents?.wakeChat()
      process.parentPort.postMessage({actionChanged:scope})
    }
    const nativeDelivery=nativeWindows&&tools&&organization?new NativeDelivery(records.db,notify):undefined
    const runs=tools&&nativeDelivery?new NativeRuns(records.db,{tools,delivery:nativeDelivery,notify}):undefined
    const nativeQueue=runs?enableNativeQueue(records.db,{notify,bind:item=>runs.bind(item),
      preview:item=>runs.preview(item),run:ctx=>runs.run(ctx)}):undefined
    if(nativeWindows&&!nativeQueue)throw Error('CAPABILITY_UNVERIFIED')
    if(nativeQueue)records.agents?.bindQueue(()=>{
      // 问答释放名额后只驱动已由本人授权的项，不能恢复撤销、过期或尚未确认的申请。
      nativeQueue.capacityChanged()
      process.parentPort.postMessage({actionChanged:''})
    })
    if(runs)tools?.watchWorkspace(()=>runs.busy||!!organizationQuestion?.busy)
    return {records,providers,channel,organization,organizationQuestion,checkout,auth,reviews,handoff,codex,tracking,reading,
      tools,runs,nativeQueue,nativeDelivery,document:candidate?.document}
  } catch (error) {
    if (error instanceof Error && error.message==='DATABASE_CONFLICT') return
    throw error
  }
}
const service=start()
process.parentPort.on('message',async({data:{seq,cmd}})=>{
  // 页面不能指定尝试，停止只作用于当前专用构建中唯一在途提议。
  // 消息形状与服务能力分别核实。未握手、失联和重开的工作区不能只凭一份合法选择请求绑定双仓。
  const selection=w20==='bench'||w20==='desk'&&service?.tracking instanceof DeskTracking
  const choice=cmd.op==='project.select'&&selection?projectSelection.safeParse(cmd.selection):undefined
  if(workbench===true&&(cmd.op==='project.select'||['project.begin','project.stop','project.status'].includes(cmd.op))){
    const action=cmd.op==='project.select'?(choice?.success?choice.data:undefined):cmd.op.slice(8)
    const projectRun=action&&service?.tracking?service.tracking.handle(action):{state:'unavailable',bytes:0}
    process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,projectRun}})
    return
  }
  if(cmd.op==='organization.question'){
    const organizationQuestion=service?.organizationQuestion?.handle(cmd.query)??{state:'unavailable'}
    process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,organizationQuestion}})
    return
  }
  if(cmd.op==='nativeRun'&&service?.runs){
    const nativeRun=service.runs.handle(cmd.command)
    process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,nativeRun}})
    return
  }
  if(cmd.op==='nativeDelivery'&&service?.nativeDelivery&&service.organization){
    const {requestId}=cmd
    try {
      const command=nativeDeliveryCommand.parse(cmd.command)
      const owner=service.organization.nativeOwner(command.scopeId)
      // 撤销要重新核对写入程序所在代次。普通查看、验收仍可在原件和权限有效时离线完成。
      const client=command.op==='prepareUndo'||command.op==='undo'?service.tools?.workspace('Codex'):undefined
      if((command.op==='prepareUndo'||command.op==='undo')&&!client)throw Error('CLIENT')
      const current=()=>service.organization?.nativeOwner(command.scopeId)===owner&&(!client||client.current())
      const nativeDelivery=await service.nativeDelivery.handle(command,current)
      if(!current())throw Error('SCOPE_DENIED')
      if(command.op!=='read')service.nativeQueue?.check()
      process.parentPort.postMessage({seq,value:{requestId,nativeDelivery}})
    }catch(error){
      const issue=error instanceof Error&&error.message==='CLIENT'?'请重新检测本机 Codex，再核对撤销。':'请在原项目中重新核对本版任务和交付权限。'
      process.parentPort.postMessage({seq,value:{requestId,nativeDelivery:{requestId,error:issue}}})
    }
    return
  }
  // 文档与聊天的核验相互独立，未配置的窗口不能靠请求某个动作激活宿主。
  if(cmd.op==='document.status'||cmd.op==='document.verify'){
    // 受限会话虽没有可转为文档的回答，独立预检仍曾接受窗口请求。绑定与问答同一条对话限制，
    // 在调用任何文档宿主前拒绝，既不泄露邻近会话的状态，也不启动可能计费的验证。
    const codex=service?.document&&!service.channel.canVerifyPersonal('document')?{state:'blocked'}:
      service?.document?.status(cmd.op==='document.verify')
    process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,codex}})
    return
  }
  if(cmd.op==='tools') {
    try {
      // Windows 版本检查只等待本条设置请求，其他项目与草稿消息继续办理。因占用而被拒绝的变更不能撤销现有许可。
      const tools=await service?.tools?.windowSettings(cmd.choice)
      if(cmd.choice!=='list'&&tools&&!tools.busy){
        service?.nativeDelivery?.clear()
        service?.nativeQueue?.check()
      }
      process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,tools}})
    } catch {process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,error:'OFFLINE'}})}
    return
  }
  // 指定宿主只接收主进程的动作枚举。长耗时验证留在后台，状态回查绝不外发。
  if (service?.codex&&(cmd.op==='codex.status'||cmd.op==='codex.verify')) {
    // 验证本身需要外发四题。有系统隔离要求的对话在任何付费动作之前停下，状态查询也不能显示邻近聊天的资格。
    const action=cmd.op==='codex.verify'?'verify':'status'
    const codex=!service.channel.canVerifyPersonal(action)?{state:'blocked'}:service.codex.status(action==='verify')
    process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,codex}})
    return
  }
  // 只有主进程能发起退出核对。使用当前服务的连接只读汇总，查询失败与清单为空不能混为一谈。
  if (cmd.op==='exit.impact') {
    const {requestId}=cmd
    try {
      const impact=service&&exitImpact(service.records)
      if(impact){
        impact.running+=service?.records.agents?.running??0
        impact.approvals+=service?.runs?.approvals??0
      }
      process.parentPort.postMessage({seq,value:{requestId,impact}})
    } catch {process.parentPort.postMessage({seq,value:{requestId,error:'OUTCOME_UNKNOWN'}})}
    return
  }
  // 关闭请求由主进程产生，窗口解绑不走这里。
  if (cmd.op==='shutdown') {
    // 先使在途回调失效，迟到结果不得写进已关闭或下一次启动的连接。
    service?.organizationQuestion?.close()
    service?.document?.close()
    service?.reading?.close()
    service?.reviews?.close()
    service?.auth?.close()
    service?.channel.close()
    // 个人问答与原生队列分别停止，各自按真实终态结算。先收回待决操作，再关数据库。
    // 异步检测也拥有本轮独立的版本进程。先按原句柄限时回收，避免关窗后留进程或重新注册已退出的实例。
    await Promise.all([service?.nativeQueue?.close(),service?.records.agents?.close(),service?.tools?.closeDetection()])
    service?.runs?.close()
    service?.providers.close()
    service?.records.db.close()
    process.parentPort.postMessage({seq})
    return
  }
  // 关窗时可能还有未完成的取证。只接受主进程按原窗口签发的撤销消息，不读取新项目或重发任何操作。
  if (cmd.op==='delivery.detach'&&service?.reviews) {
    service.organization?.detachReview()
    process.parentPort.postMessage({seq,value:{}})
    return
  }
  // 主进程单独附带原生选择结果，业务命令仍须严格校验。
  const {paths,...intent}=cmd
  // 主窗重载时组件清理未必执行。重新打开工作空间必须先撤销上一页的按次查看，不继承旧按钮。
  if (intent.op==='workspace.open') {
    service?.organizationQuestion?.detach()
    service?.nativeQueue?.detach()
    service?.runs?.detach()
    service?.nativeDelivery?.clear()
    service?.organization?.resetBrief()
    // 重载后不续用前一页面的在途核验。已发步骤仍由本次独立接收方结算。
    service?.reading?.detach()
    service?.checkout?.reset()
  }
  // 文件请求与终端核权分开。仅核权回执能向主进程返回路径身份，服务从不接收或生成终端输入。
  if ((intent.op==='checkout'||intent.op==='checkout.grant')&&service?.checkout) {
    const result=intent.op==='checkout'?await service.checkout.handle(intent.checkout):service.checkout.grant(intent.grant)
    process.parentPort.postMessage({seq,value:{requestId:intent.requestId,...result}})
    return
  }
  // 宿主识别窗口，服务只接收严格的申请意图。没有项目、审批或测试环境时不回退到其他执行端。
  if (intent.op==='action'&&service?.auth) {
    const reply=service.auth.handle(intent.command)
    // 双仓首启有独立的管道等待时限。先按原步骤完整核权和执行，再附只读说明，绝不让页面传入时限或改变决定。
    const action=service.tracking instanceof DeskTracking?service.tracking.explainDeadline(reply):reply
    process.parentPort.postMessage({seq,value:{requestId:intent.requestId,action}})
    return
  }
  // 专用主窗只允许由原任务发起一次二版交接。其他决定、旧包与普通应用均不取得原生通道或发行许可。
  if (intent.op==='delivery'&&service?.reviews) {
    const native=service.handoff&&intent.command?.op==='handoff'
    const delivery=native?await service.handoff!(intent.command):await service.reviews.handle(intent.command)
    process.parentPort.postMessage({seq,value:{requestId:intent.requestId,delivery}})
    return
  }
  if (intent.op==='organization'&&service?.organization) {
    // 组织操作与个人聊天分开核权，不能借试验通道调用个人发送或任务执行。
    // 即使误选了演练根以外的目录也按取消处理，禁止将真实目录送往索引器。
    const candidates=!nativeWindows&&service.checkout&&paths?.some((path:string)=>!service.checkout!.canPick(path))?[]:paths
    const request=intent.organization
    const target=request.targetId??request.scopeId??request.command?.scopeId
    // 原先每次读组织都会核验所有待批文件，进入局部简报也会额外读取未选项目。限于全局待办或已指定的原范围。
    if (request.op==='inbox'||request.op==='hub') {
      service.auth?.sweep()
      service.reviews?.sweep()
    } else if (target&&request.op!=='brief'&&request.op!=='engineCheck') {
      // 检查引擎若沿用普通查看的刷新，会意外重读工作文件并改写待批状态。只读检查不参与，真正操作仍按原约束复核。
      service.auth?.sweep(target)
      service.reviews?.sweep(target)
    }
    const organization=service.organization.handle(request,candidates)
    // 切换收件人后立即撤下本机能力，已消费的本次决定不能重新变成可发送。
    if(!organization.error&&['open','select','visit'].includes(request.op)){
      service.organizationQuestion?.detach()
      service.reading?.detach()
      service.runs?.detach()
      service.nativeDelivery?.clear()
      service.nativeQueue?.detach()
    }
    // 原工作冻结可在组织事务中同步作废旧许可。仅变更需要通知，读视图不触发新的读循环。
    if ((service.auth||service.nativeQueue)&&!organization.error) {
      const mutation=organization.plan?.changed||request.op==='queue'&&!['list','reading','nativePreview'].includes(request.command.kind)||
        ['leadChange','remove','appoint','configure','withdraw','bind','refresh','remember','forget'].includes(request.op)
      if (mutation) {
        service.nativeQueue?.check()
        if(request.op==='queue'&&request.command.kind==='capacity')service.records.agents?.wakeChat()
        // 主窗可从全局队列打断任务，输入不一定有项目号。以服务确认的变更范围撤下旧许可，不遍历无关项目。
        const affected=organization.queue?.changed??[organization.plan?.changed??target]
        for (const scope of affected) {
          if (!scope) continue
          service.auth?.sweep(scope)
          service.auth?.changed(scope)
          if(service.nativeQueue)process.parentPort.postMessage({actionChanged:scope})
        }
      }
    }
    process.parentPort.postMessage({seq,value:{requestId:intent.requestId,organization}})
    return
  }
  // 只有按回执编号返回的响应才能完成原请求，后台副作用不依赖页面是否继续等待。
  if(nativeWindows&&intent.op==='view.subscribe')service?.checkout?.reset()
  const value=await service?.channel.receive(intent,paths)??{requestId:intent.requestId,error:'DATABASE_CONFLICT'}
  // 解绑成功须在原响应之外通知主进程。页面即使已离开或等候超时，旧终端也须收回且不能重新获权。
  if(nativeWindows&&intent.op==='project.remove'&&!value.error&&'openChatId' in value&&value.openChatId){
    service?.checkout?.reset()
    process.parentPort.postMessage({localRemoved:intent.projectId})
  }
  process.parentPort.postMessage({seq,value})
})
