import {authCommand,type AuthAnswer,type AuthTarget} from '../shared/auth'
import {readAuthContext} from './authContext'
import {executeLocal,prepareLocal} from './authLocal'
import {afterRefusal,local,offerFor,proposal,review,valid,verifyOwner,type Trial} from './authPolicy'
import {answer,consume,createRequest,expire,finish,history,replay,uncertain,type Decision,type Operation} from './authRecords'
import {atomic,fingerprint} from './queueRecords'

type Config=Trial&{
  owner:(scopeId:string,secondary:boolean,leave?:boolean)=>string,notify:(scopeId:string,count:number)=>void,
  clock?:()=>number,schedule?:(start:()=>Promise<void>)=>void
}
type Review=ReturnType<typeof review>
const errors=['SCOPE_DENIED','SOURCE_CHANGED','REVISION_CONFLICT','REQUEST_CONFLICT','OUTCOME_UNKNOWN']

/** 从本机账本读取待核对或在途数量。关窗提示只需要计数，不能把项目标题或动作正文送往其他窗口。 */
function outstanding({db}:Trial) {
  return Number(db.prepare("SELECT count(*) AS n FROM auth_actions WHERE state IN ('pending','approved','running','unknown')").get()?.n)
}

/** 所有决定在单个本机服务串行落账，具体文件操作和命令在短事务之外。没有浏览器传入的执行通道。 */
export class AuthService {
  // 只在本次工作区存活期间关联拒绝与其明确选中的新预览。重开不重建权限，旧库无需补表。
  private readonly followUps=new Map<string,string>()
  private timer?:NodeJS.Timeout
  private closed=false
  private now:()=>number
  /** 只由全新隔离包注入项目根、原窗口绑定和变更通知。测试时可分别推进时钟和领取时序。 */
  constructor(private config:Config) {
    this.now=config.clock??Date.now
  }

  /** 首次使用由模拟端发起，或由专用宿主传入已核实的提议约束。入口不向窗口开放，不接受外部补丁或命令。 */
  seed(key:AuthTarget,binding?:{context:string,spec:string}) {
    const {db,home}=this.config
    if (this.closed||db.prepare('SELECT 1 FROM auth_actions').get()) throw Error('REVISION_CONFLICT')
    const c=readAuthContext(db,home,key,true)
    // 模型等待期间仅用户备注变动也会改变整件印记。不能把先前提议直接套用到本次重读的另一个版本。
    const spec=prepareLocal(local(home,c),'write')
    if (binding&&(binding.context!==c.stamp||binding.spec!==spec.stamp)) throw Error('SOURCE_CHANGED')
    const row=proposal(c,{spec},this.now())
    this.register(row)
    this.changed(key.scopeId)
  }

  /** 结算时验证两份不同的操作来自同一次拒测选择。无本次关联、事后改号或历史拼接均不能作为新命令依据。 */
  follows(rejected:Operation,next:Operation) {
    return this.config.desk===true&&!this.closed&&rejected.spec.kind==='command'&&rejected.state==='denied'&&
      rejected.decidedAt===next.createdAt&&this.followUps.get(rejected.id)===fingerprint([rejected.basis,next.basis])
  }

  /** 仅普通工作区原步能在写后直接撤销。其他受控入口仍按各自严格的写入、命令两次规则核实。 */
  get deskActions() {return this.config.desk===true&&!this.closed}

  /** 初次提议和后续申请共用挂起步骤检查。只有本人主动发起的后续申请才带窗口请求号。 */
  private register(row:Operation,cmd?:Extract<Decision,{op:'propose'}>) {
    const {db}=this.config
    atomic(db,()=>{
      verifyOwner(this.config,row,false,true)
      createRequest(db,row,cmd)
    })
  }

  /** 回到同一核对页可继续查看同一状态。切换窗口、绑定、申请、版本、提供的选项或回执都会改变核对号。 */
  private stamp(owner:string,view:Review) {return fingerprint([owner,view.stable])}

  /** 页面只能读取原申请、提出有限后续动作或决定已核对的申请。无效或异窗提交一律没有执行效果。 */
  handle(raw:unknown,secondary=false):AuthAnswer {
    const parsed=authCommand.safeParse(raw)
    if (!parsed.success) return {requestId:'',error:'INVALID_REQUEST'}
    const cmd=parsed.data,{requestId}=cmd
    // 不能用正在关闭的服务核定一次决定或结果。重开只能查询原始账本。
    try {
      if (this.closed) throw Error('OUTCOME_UNKNOWN')
      // 切回总览不会重新选择组织。必须单独撤下本窗口的旧印记，不撤销已经交给执行器的决定。
      if (cmd.op==='leave') {
        this.config.owner(cmd.scopeId,secondary,true)
        return {requestId}
      }
      // 优先核对发起窗口。总览或另一项目拿到旧定位也不能据此复查磁盘。
      const {target}=cmd
      const owner=this.config.owner(target.scopeId,secondary)
      this.sweep(target.scopeId)
      let view=review(this.config,target)
      // 同号同义只能重读当前状态。即使调用方没有收到原答复，也不会重新生成申请或再次安排执行。
      if (cmd.op!=='read'&&!replay(this.config.db,cmd)) {
        if (cmd.stamp!==this.stamp(owner,view)) throw Error('REVISION_CONFLICT')
        this.submit(cmd,view)
        // 决定已落账，交还重新读取的状态，不能套用提交前的可操作选项。
        view=review(this.config,target)
      }
      return {requestId,desk:{...view.page,stamp:this.stamp(owner,view)}}
    } catch (cause) {
      // 磁盘和数据库错误可能含绝对路径，窗口只可获得约定的业务错误。
      const code=cause instanceof Error?cause.message:''
      return {requestId,error:errors.includes(code)?code:'SCOPE_DENIED'}
    }
  }

  /** 按锁前已展示的 view 处理申请或答复。只有原动作的明确允许才安排执行，拒绝后新提的操作必须等独立决定。 */
  private submit(cmd:Decision,view:Review) {
    const {current,offers}=view
    if (cmd.op==='propose') {
      const row=proposal(current.context,offerFor(offers,cmd.kind),this.now())
      this.register(row,cmd)
    } else {
      this.recordDecision(cmd,view)
      // 拒绝没有执行回调。允许也须等答复交回窗口后再由服务异步核权领取。
      if (cmd.allow) {
        const run=()=>this.perform(cmd.target,current.id)
        if (this.config.schedule) this.config.schedule(run)
        else setImmediate(run)
      }
    }
    this.changed(cmd.target.scopeId)
  }

  /** 对本窗核实的原申请落账。文件检查放在短事务外，锁内一次登记原答复与可选新申请，只保留本次关联凭据。 */
  private recordDecision(cmd:Extract<Decision,{op:'decide'}>,view:Review) {
    const {db}=this.config,{current}=view
    if (cmd.approvalId!==current.id||current.state!=='pending') throw Error('REVISION_CONFLICT')
    if(cmd.followUp&&(cmd.allow||!view.page.allowFollowUp))throw Error('SCOPE_DENIED')
    valid(this.config,current,this.now())
    // 旧实现拒测后下一次轮询立即停止，用户无法另审撤销。先核新操作原件，两项意图必须同进退。
    const offer=cmd.followUp?afterRefusal(this.config,current,cmd.followUp):undefined
    const next=atomic(db,()=>{
      verifyOwner(this.config,current,false)
      const at=this.time()
      answer(db,cmd,at)
      // 原确认只决定拒绝，所选的补救动作一律生成新待批号。任何挂接失败均回滚，不能复活旧许可。
      if(!offer)return
      const row=proposal(current.context,offer,Date.parse(at))
      verifyOwner(this.config,row,false,true)
      createRequest(db,row)
      return row
    })
    // 只有事务已提交的新号可以参与这次运行的结算，服务重开后没有依据继续执行。
    if(next)this.followUps.set(current.id,fingerprint([current.basis,next.basis]))
  }

  /** 在实际启动的最后时刻复查，失权、回拨、过期、换版或改过其他行都使未消费的决定失效。 */
  private claim(key:AuthTarget,id:string) {
    const {db}=this.config
    const row=history(db,key).at(-1)
    if (row?.id!==id||row.state!=='approved') return
    // 先查实际目标再锁定消费，排队间隙出现的修改不能沿用旧版本。
    try {
      valid(this.config,row,this.now())
      atomic(db,()=>{
        verifyOwner(this.config,row,false)
        consume(db,id,this.time())
      })
      return row
    } catch (error) {
      this.invalidate(row,error)
    }
  }

  /** 先登记唯一消费再调用限定执行器。写入与命令都按实际回执落账，失联只保留待核实，绝不自动补跑。 */
  private async perform(key:AuthTarget,id:string) {
    if (this.closed) return
    const {db,home}=this.config
    try {
      const row=this.claim(key,id)
      if (!row) return
      // 领取之后立即用服务内的完整动作重验，任何结果异常都不能重走领取。
      const pending=executeLocal(local(home,row.context),row.spec)
      // 命令已领取却可能长时间没有回执。先启动执行再通知两窗查账，不能在最终核验和系统调用之间让出窗口。
      if (row.spec.kind==='command') this.changed(key.scopeId)
      const result=await pending
      // 退出后不把迟到的结果写到旧连接或新服务，由下次独立核查处理缺失的回执。
      if (!this.closed) atomic(db,()=>finish(db,row,result))
    } catch {
      if (!this.closed) atomic(db,()=>uncertain(db,id,this.time()))
    } finally {
      if (!this.closed) this.changed(key.scopeId)
    }
  }

  /** 数据库使用可比较的 UTC 时间，以便同一时限同时约束窗口决定与后台领取。 */
  private time() {return new Date(this.now()).toISOString()}

  /** 只作废尚未消费的原编号。新申请和已实际执行的回执不受迟到的失效通知影响。 */
  private invalidate(row:Operation,error:unknown) {
    const at=this.time()
    const changed=error instanceof Error&&error.message==='SOURCE_CHANGED'
    const reason=changed?'原件、目录或执行程序已变化。此次没有执行，请重新比较。':
      at>=row.expiresAt||at<row.createdAt?'本次申请已超出有效时间，没有执行。':'原步骤或权限已变化，请返回任务核对。'
    return atomic(this.config.db,()=>expire(this.config.db,row.id,reason,at))
  }

  /** 在读待办及答复前核验未决动作。只扫描本库有待批标记的步骤，避免在组织视图中读取无关项目文件。 */
  sweep(scopeId?:string) {
    const {db}=this.config
    // 项目内操作只触碰本项目。跨范围扫未决项仅供到期计时和用户明确查看全局待办时使用。
    const selector=`SELECT scope AS scopeId,taskId,step AS stepId,version FROM auth_actions
      WHERE state IN ('pending','approved')`
    const targets=(scopeId===undefined?db.prepare(selector).all():
      db.prepare(selector+' AND scope=?').all(scopeId)) as AuthTarget[]
    for (const key of targets) {
      // 表内同一步最多一个未决动作。失效更新还会比对原编号，不能撤下新的提议。
      const row=history(db,key).at(-1)!
      try {valid(this.config,row,this.now())}
      catch (error) {if (this.invalidate(row,error)) this.changed(key.scopeId)}
    }
  }

  /** 只发送失效范围及整体未完数。按最近的截止时间唤醒一次，用户关闭弹窗不等于停止或延长许可。 */
  changed(scopeId:string) {
    const {db,notify}=this.config
    // 项目断管可能晚于服务开始关闭，此时通知会在已销毁的窗口上重挂计时器。只允许存活的原服务刷新审批。
    if(this.closed||!db.isOpen)return
    notify(scopeId,outstanding(this.config))
    clearTimeout(this.timer)
    // 前一项可能已被另一个窗口决定，每次仅为剩余申请中最早的到期时间设一次提醒。
    const next=db.prepare("SELECT min(expiresAt) AS due FROM auth_actions WHERE state IN ('pending','approved')").get()?.due
    if (next&&!this.config.clock) {
      this.timer=setTimeout(()=>this.sweep(),Math.max(1,Date.parse(String(next))-this.now()+1))
      this.timer.unref()
    }
  }

  /** 退出后不再启动尚未领取的工作；重开时以持久记录区分已消费和未消费，关闭无需伪造执行回执。 */
  close() {
    this.closed=true
    this.followUps.clear()
    clearTimeout(this.timer)
  }
}
