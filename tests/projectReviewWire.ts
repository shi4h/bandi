import type {Socket} from 'node:net'
import {isDeepStrictEqual} from 'node:util'
import type {AuthService} from '../desktop/authService'
import {observeManualDelivery,observeProjectHandoff} from '../desktop/projectDelivery'
import {projectHandoff} from '../desktop/projectHandoff'
import {reviewRoute,trialEngines} from '../desktop/providers/project'
import type {ProviderInstances,ReviewPort} from '../desktop/providers/registry'
import type {ProjectReviewGrant,ProjectReviewHost} from '../desktop/projectReview'
import type {ReviewService} from '../desktop/reviewService'
import {reviewCommand,type ReviewAnswer,type ReviewCommand,type ReviewTarget} from '../shared/review'

type Delivery={git:string,owner:(id:string)=>string,reviews:ReviewService}
type Binding={providers:ProviderInstances,db:ProjectReviewHost['db'],home:string,auth:AuthService,delivery?:Delivery}
type Read=()=>Promise<Record<string,unknown>>
type Signal={run:(cmd:ReviewCommand)=>Promise<ReviewAnswer>,enable:(target:ReviewTarget,manual?:boolean)=>Promise<void>}

/** 控制端等待期间只可请求本预留的新鲜核权。收件本体只出现在本机管道一次，后续核权不返回任何资料。 */
function transmitter(socket:Socket,read:Read,manual:boolean):ReviewPort {
  return async(packet,current)=>{
    if (!current(packet)) throw Error('SCOPE_DENIED')
    const {attemptId}=packet
    socket.write(JSON.stringify({review:packet})+'\n')
    // 限量重查接收方仍然具备原资格。不能把一次允许回复用在另一笔尝试上。
    // 手动两次挑战和一次复核各自静默时每 250 毫秒核权，沿用单次上限会在总期限前误断管。
    // 仅手动模式按三段分配核权帧，仍只允许一份正式收件、一份终态，原通道和总时限不变。
    for (let sequence=1;sequence<=(manual?1536:512);sequence++) {
      const row=await read()
      if (isDeepStrictEqual(row,{check:attemptId,sequence})) {
        const eligible=current(packet)
        socket.write(JSON.stringify({eligible,sequence})+'\n')
        if (!eligible) throw Error('SCOPE_DENIED')
        continue
      }
      // 只允许宿主的唯一终态。实际字段、归属和计量由 projectHandoff 在原任务再次核验。
      if (sequence===1||Object.keys(row).length!==1||!row.opinion||!current(packet)) throw Error('OUTCOME_UNKNOWN')
      return row.opinion
    }
    throw Error('OUTCOME_UNKNOWN')
  }
}

/** 仅供一次性新建的双仓包使用。原页只查询本通道能否交接，发送仍须开发已结算、宿主核准和主窗本人确认。 */
export function projectReviewWire(session:Binding,socket:Socket,read:Read):Signal {
  let target:ReviewTarget|undefined,spent=false,release:(()=>void)|undefined
  let route:ReturnType<typeof reviewRoute>
  let expires=performance.now()+240_000,interactive=false,provided=false
  const live=()=>!!target&&!socket.destroyed&&session.db.isOpen&&performance.now()<expires
  // 交接按钮和实际入口只读同一份实时条件，不另存“有资格”状态，也不因重开或更换窗口补发机会。
  const available=(key:ReviewTarget)=>!spent&&live()&&route?.current()===true&&isDeepStrictEqual(target,key)
  if (session.delivery) observeProjectHandoff(session.db,available)

  /** 仅请求外层在新夹具内独占创建固定虚构用例。先消耗机会，失联时不猜测文件是否写入，拒绝再次请求。 */
  async function provide() {
    if(!interactive||provided||!target||!available(target))throw Error('SCOPE_DENIED')
    provided=true
    socket.write('{"example":true}\n')
    if(!isDeepStrictEqual(await read(),{provided:true}))throw Error('OUTCOME_UNKNOWN')
  }

  /** 固定原任务与分工，返回等待本次关闭的承诺。控制端失联须唤醒原页，不能让旧按钮一直留到下一次点击。 */
  function enable(key:ReviewTarget,manual=false) {
    if (!session.delivery||target||spent||socket.destroyed) throw Error('SCOPE_DENIED')
    target={scopeId:key.scopeId,taskId:key.taskId,version:key.version}
    const {providers,db}=session,instanceId='review-'+key.taskId
    providers.register({scopeId:key.scopeId,instanceId,engine:trialEngines.review,driverKind:'antigravity-acp',
      available:live,ports:{review:transmitter(socket,read,manual)}})
    // 只在原开发完成后绑定一次，交接等待期间不会随宿主后来的选择换人。
    providers.select(key.scopeId,instanceId,'review')
    route=reviewRoute(db,providers,target)
    if (!route) throw Error('CAPABILITY_UNVERIFIED')
    // 原连接从启动开始计时，手动审批稍迟就会失去交接。仅手动用途在开发结算后获得十分钟的本人操作期。
    if(manual) {
      interactive=true
      expires=performance.now()+600_000
      socket.setTimeout(0)
      observeManualDelivery(db,{available,until:Date.now()+600_000,provide})
    }
    return new Promise<void>(resolve=>{
      release=resolve
      // 连接空闲超时与单次授权总期限并不相同。仅撤掉尚未开始的交接，在途回执仍由原核权与计量处理。
      const timer=setTimeout(()=>{if (target&&!spent) socket.destroy()},Math.max(0,Math.ceil(expires-performance.now())))
      timer.unref()
      socket.once('close',()=>{
        clearTimeout(timer)
        const scope=target?.scopeId
        target=undefined
        resolve()
        // 原服务已关闭则没有待刷新的页面。正常交接在收件后已经通知并清空目标，不能再改写该版。
        if (scope&&session.db.isOpen) session.auth.changed(scope)
      })
    })
  }
  /** 本机传输在数据库事务之外。业务服务核实真实结果后只交回原核对页，逐项解决和验收仍需新的决定。 */
  async function run(raw:ReviewCommand):Promise<ReviewAnswer> {
    const parsed=reviewCommand.safeParse(raw),requestId=parsed.success?parsed.data.requestId:''
    const {db,home,delivery,auth}=session
    if (!parsed.success||parsed.data.op!=='handoff'||!delivery||!route||!available(parsed.data.target)||
        interactive!==(parsed.data.manualReview===true)||interactive&&!provided)
      return {requestId,error:'SCOPE_DENIED'}
    spent=true
    // 本人已授权两次挑战和一次复核。另设单次执行上限，用户的思考时间不挤占本次核权和收件时间。
    if(interactive) {
      expires=performance.now()+280_000
      socket.setTimeout(280_000,()=>socket.destroy())
    }
    const command=parsed.data
    // 原绑定在该控制器收到两项实测资格后才建立。使用一次就销毁，切换窗口或换版不会重新发放。
    const grant:ProjectReviewGrant={requestId,stamp:command.stamp,eligible:live,route}
    const host={db,home,git:delivery.git,owner:delivery.owner,authorization:(id:string)=>id===requestId?grant:undefined}
    try {
      const result=await projectHandoff(host,command)
      if (!socket.destroyed) socket.end(JSON.stringify(result)+'\n')
      // 不论是否收到原生结论，这次机会都已消费。旧页和总览同步撤下入口，失败不能改作模拟交接。
      if (db.isOpen) auth.changed(command.target.scopeId)
      if (result.status!=='reviewed') return {requestId,error:'OUTCOME_UNKNOWN'}
      // 投递成功不能直接验收。窗口只能拿到服务重新核过的版本视图，不能取得本机证明、凭据或模型正文。
      return await delivery.reviews.handle({op:'read',target:command.target,requestId})
    } catch {
      return {requestId,error:'OUTCOME_UNKNOWN'}
    } finally {
      target=undefined
      release?.()
    }
  }
  return {run,enable}
}
