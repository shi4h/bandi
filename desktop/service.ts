import {ProviderInstances} from './providers/registry'
import type {LiveCodex} from './providers/liveCodex'
import type {MacCli} from './providers/macCli'
import {ProjectTracking} from './providers/projectTracking'
import {questionProvider} from './providers/questions'
import {Channel} from './channel'
import {Records} from './records'
import {initializeOrg} from './orgRecords'
import {OrganizationService} from './organization'
import {recoverQueue} from './queueSchedule'
import {isolateProject} from './queueState'
import {InboxService} from './inboxService'
import {CheckoutService} from './checkoutService'
import {AuthService} from './authService'
import {initializeAuth,recoverAuth} from './authRecords'
import {initializeReview} from './reviewRecords'
import {ReviewService} from './reviewService'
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
declare const __WINDOWS_WORKBENCH__:boolean
const live=typeof __LIVE_PROFILE__==='string'
declare const __WORKBENCH__:boolean|'questions'
const workbench=typeof __WORKBENCH__!=='undefined'&&__WORKBENCH__
if (live&&(trial||personal||process.argv[2]!==__LIVE_PROFILE__)) throw Error('问答目录不匹配')

// 独立服务只接收父进程传入的数据目录，不读取其他客户端的历史。
/** 只把可解释的数据库版本冲突传给窗口，不暴露路径或误触发无限重连。 */
function start() {
  try {
    const approval=trial&&typeof __AUTH_TRIAL__==='boolean'&&__AUTH_TRIAL__&&typeof __FILE_ROOT__==='string'
    const delivery=approval&&typeof __DELIVERY_TRIAL__==='boolean'&&__DELIVERY_TRIAL__&&typeof __FILE_GIT__==='string'
    let created=false
    // 只有本次全新专用库完成建表才播种。文件存在但缺少样本也不能在重开时补发许可。
    const records=new Records(process.argv[2],approval?{approval:true,delivery:delivery||undefined,initialize(db,scope) {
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
    if(workbench===true&&(!project||!delivery||live||personal))throw Error('同窗能力不完整')
    if (project) isolateProject(records.db,delivery?'delivery':'proposal')
    // 只有本次新建的隔离队列服务负责失联核对，普通应用与其他预览均不读取队列执行记录。
    if (approval&&!created) atomic(records.db,()=>recoverAuth(records.db))
    if (queue) recoverQueue(records.db)
    // 只读总览与队列共用既有本机事实。普通应用都没有跨范围汇总服务。
    const inbox=queue?new InboxService(records):undefined
    const organization=trial?new OrganizationService(records.db,false,queue,inbox):undefined
    // 文件工具仅在新建的演练包启用。可执行文件和虚构根随打包固定，项目或页面无权替换。
    const checkout=organization&&typeof __FILE_ROOT__==='string'?new CheckoutService({
      db:records.db,home:__FILE_ROOT__,git:typeof __FILE_GIT__==='string'?__FILE_GIT__:undefined,
      current:(id,revision)=>organization.verifyCheckout(id,revision)
    }):undefined
    // 操作核对只绑定当前工作台选中的项目。消息仅传范围和未完数量，正文须回原步骤查证。
    const auth=approval&&organization&&queue?new AuthService({
      db:records.db,home:__FILE_ROOT__,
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
    const tracking=workbench===true&&created?new ProjectTracking():undefined
    let handoff:NativeHandoff|undefined
    if (auth&&created) {
      if (project) handoff=__PROJECT_SEED__({db:records.db,home:__FILE_ROOT__,auth,providers,tracking,
        delivery:reviews&&organization?{git:__FILE_GIT__,owner:id=>organization.actionOwner(id),reviews}:undefined})
      else auth.seed(__AUTH_SEED__(records.db,__FILE_ROOT__))
    } else auth?.changed('')
    // 仅宿主可登记该范围的问答实例。选中它不授予任务执行器或任何项目端口。
    const harness=personal?__QUESTION_SETUP__(providers,records.identity().scopeId):undefined
    const windows=typeof __WINDOWS_WORKBENCH__==='boolean'&&__WINDOWS_WORKBENCH__
    const codex=!windows&&(live||workbench)?new __LIVE_SETUP__(records,providers):undefined
    const tools=workbench==='questions'&&typeof __LOCAL_CLI__==='function'&&(windows||codex)?
      new __LOCAL_CLI__(records,providers,codex,process.argv[2]):undefined
    if(records.agents) {
      records.agents.notify=agentEvent=>process.parentPort.postMessage({agentEvent})
      records.agents.onChange=()=>process.parentPort.postMessage({agentChanged:true})
    }
    const channel=new Channel(records,questionProvider(providers,records),harness)
    return {records,providers,channel,organization,checkout,auth,reviews,handoff,codex,tracking,tools}
  } catch (error) {
    if (error instanceof Error && error.message==='DATABASE_CONFLICT') return
    throw error
  }
}
const service=start()
process.parentPort.on('message',async({data:{seq,cmd}})=>{
  // 页面不能指定尝试，停止只作用于当前专用构建中唯一在途提议。
  if(workbench===true&&['project.begin','project.stop','project.status'].includes(cmd.op)){
    const projectRun=service?.tracking?.handle(cmd.op.slice(8))??{state:'unavailable',bytes:0}
    process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,projectRun}})
    return
  }
  if(cmd.op==='tools') {
    try {
      const tools=await service?.tools?.settings(cmd.choice)
      process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,tools}})
    } catch {process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,error:'OFFLINE'}})}
    return
  }
  // 指定宿主只接收主进程的动作枚举。长耗时验证留在后台，状态回查绝不外发。
  if (service&&(service.codex||service.tools)&&(cmd.op==='codex.status'||cmd.op==='codex.verify')) {
    const codex=service.tools?.local?{state:'blocked'}:service.codex?.status(cmd.op==='codex.verify')
    process.parentPort.postMessage({seq,value:{requestId:cmd.requestId,codex}})
    return
  }
  // 只有主进程能发起退出核对。使用当前服务的连接只读汇总，查询失败与清单为空不能混为一谈。
  if (cmd.op==='exit.impact') {
    const {requestId}=cmd
    try {
      const impact=service&&exitImpact(service.records)
      process.parentPort.postMessage({seq,value:{requestId,impact}})
    } catch {process.parentPort.postMessage({seq,value:{requestId,error:'OUTCOME_UNKNOWN'}})}
    return
  }
  // 关闭请求由主进程产生，窗口解绑不走这里。
  if (cmd.op==='shutdown') {
    // 先使在途回调失效，迟到结果不得写进已关闭或下一次启动的连接。
    service?.reviews?.close()
    service?.auth?.close()
    service?.channel.close()
    await service?.tools?.closeDetection()
    await service?.records.agents?.close()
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
    service?.organization?.resetBrief()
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
    const action=service.auth.handle(intent.command)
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
    const candidates=service.checkout&&paths?.some((path:string)=>!service.checkout!.canPick(path))?[]:paths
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
    // 原工作冻结可在组织事务中同步作废旧许可。仅变更需要通知，读视图不触发新的读循环。
    if (service.auth&&!organization.error) {
      const mutation=organization.plan?.changed||request.op==='queue'&&request.command.kind!=='list'||
        ['leadChange','remove','appoint','configure','withdraw','bind','refresh'].includes(request.op)
      if (mutation) {
        // 主窗可从全局队列打断任务，输入不一定有项目号。以服务确认的变更范围撤下旧许可，不遍历无关项目。
        const affected=organization.queue?.changed??[organization.plan?.changed??target]
        for (const scope of affected) {
          if (!scope) continue
          service.auth.sweep(scope)
          service.auth.changed(scope)
        }
      }
    }
    process.parentPort.postMessage({seq,value:{requestId:intent.requestId,organization}})
    return
  }
  // 只有按回执编号返回的响应才能完成原请求，后台副作用不依赖页面是否继续等待。
  const value=await service?.channel.receive(intent,paths)??{requestId:intent.requestId,error:'DATABASE_CONFLICT'}
  process.parentPort.postMessage({seq,value})
})
