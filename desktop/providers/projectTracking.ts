import {z} from 'zod'
import {projectSelection,type ProjectSelection,type ProjectStatus} from '../../shared/local'

type Choice={bind:()=>void;confirm:(label:string,originalOrder?:true)=>{task:string;title:string};current:()=>unknown}

const packet=z.strictObject({
  case:z.string().regex(/^W17-[0-9a-f]{16}$/),attemptId:z.uuid(),
  progress:z.strictObject({seq:z.int().min(1).max(32),bytes:z.int().positive().max(4194304)})
})

/** 单次虚构项目提议的窗口状态。进度只能由绑定管道提供，页面不能写入额度、候选或原生终态。 */
export class ProjectTracking {
  private status:ProjectStatus={state:'idle',bytes:0}
  private begin?:()=>void
  private disconnect?:()=>void
  private attempt?:{id:string;question:string;seq:number}
  private choice?:Choice

  /** 只有在同窗专用控制器接入前，才允许登记本批双仓与任务选择器。旧实例不能在运行中升级权限。 */
  choose(choice:Choice) {
    if(this.choice||this.begin||this.status.state!=='idle') throw Error('REVISION_CONFLICT')
    this.choice=choice
    this.status.selection='available'
  }

  /** 只允许一个本机控制器登记。启动仅唤醒预检，实际投递仍需原任务和原生许可。 */
  connect(begin:()=>void,disconnect:()=>void) {
    if(this.begin||this.disconnect||this.status.state!=='idle') throw Error('REVISION_CONFLICT')
    this.begin=begin
    this.disconnect=disconnect
  }

  /** 前端不能凭相同按钮名字切换双仓。按阶段消费本次选择，重复点击只读原结果，错误不尝试其他造样路径。 */
  private select(action:ProjectSelection) {
    const selection=projectSelection.safeParse(action)
    if (!selection.success||!this.choice||!this.begin||this.status.state!=='idle') return
    if (selection.data.op==='bindPair'&&this.status.selection==='available') {
      this.choice.bind()
      this.status.selection='bound'
    } else if (selection.data.op==='confirmExport'&&this.status.selection==='bound') {
      // 只有实际任务、分工与计量创建成功才回显短号，未选择、过期或上次失败都不能发起提议。
      const {label,originalOrder}=selection.data
      const {task,title}=this.choice.confirm(label,originalOrder)
      this.status={...this.status,selection:'confirmed',task,title,...originalOrder?{originalOrder}:{}}
    }
  }

  /** 查询不推进业务。开始前重查本人选中的当前任务，核权失效时停止本机控制器，不触发预检或投递。 */
  handle(action:'status'|'begin'|'stop'|ProjectSelection):ProjectStatus {
    try {
      if (typeof action==='object') this.select(action)
      if (action==='begin'&&this.choice&&this.status.state==='idle') {
        if (this.status.selection!=='confirmed') return {...this.status}
        this.choice.current()
      }
    } catch {
      // 本地建档或分工失败可能已留下部分记录，不能借第二次点击另造一份任务或默默切回原固定样本。
      this.disconnect?.()
      this.close()
      return {...this.status}
    }
    if(action==='begin'&&this.status.state==='idle'&&this.begin) {
      const start=this.begin
      this.begin=undefined
      this.status.state='checking'
      start()
    }
    // 操作申请出现后不能借停止跟踪撤销已经生效的审批，需在原申请另行决定。
    if(action==='stop'&&this.status.state==='running') {
      this.status.state='unknown'
      this.disconnect?.()
    }
    return {...this.status}
  }

  /** 预检和领取结束后才接受该尝试的真实网络进度；一个窗口不能二次预留。 */
  reserve(id:string,question:string) {
    if(this.status.state!=='checking'||this.attempt)throw Error('SCOPE_DENIED')
    this.attempt={id,question,seq:0}
    this.status.state='running'
  }

  /** 逐帧核实同一题号、预留号、序号与累计收件量。只返回当前序号的确认，不携带正文。 */
  observe(raw:unknown) {
    const frame=packet.parse(raw),attempt=this.attempt
    const {seq,bytes}=frame.progress
    if(this.status.state!=='running'||!attempt||frame.case!==attempt.question||frame.attemptId!==attempt.id||
       seq!==attempt.seq+1||bytes<=this.status.bytes)throw Error('OUTCOME_UNKNOWN')
    // 字节数只用于显示传输进度，不可据此创建申请或释放占用。
    attempt.seq=seq
    this.status.bytes=bytes
    return {seq,tracking:true}
  }

  /** 最后一帧与停止可能竞争。必须仍持有观察资格且确实收到过分块，才能交还原候选核验器。 */
  candidate() {
    if(this.status.state!=='running'||!this.attempt?.seq)throw Error('OUTCOME_UNKNOWN')
  }

  /** 仅在原服务成功生成待核对申请后进入审批阶段，后续决定由原任务绑定。 */
  offered() {
    this.candidate()
    this.status.state='approval'
  }

  /** 只向本机工作区回答当前待批尝试是否匹配。不得把另一项审批或新连接的时限附在旧申请上。 */
  protected pendingFor(attemptId:string) {
    return this.status.state==='approval'&&this.attempt?.id===attemptId
  }

  /** 服务结算后同步原尝试。撤销只修饰停止原因，附加用例失败与正常交付均不能据此改写为已撤销。 */
  settle(result:'done'|'stopped'|'failed',reversed=false) {
    if(this.status.state!=='approval'||result==='failed'&&!this.status.originalOrder)throw Error('OUTCOME_UNKNOWN')
    // 撤销标记仅来自核实过的正反回执，页面停止和失联不提供此证据。
    if(reversed&&result!=='stopped')throw Error('OUTCOME_UNKNOWN')
    if(reversed)this.status.reversed=true
    this.status.state=result
  }

  /** 断管发生在领取前只显示不可用，已经领取的回合继续保留原状态及尝试，不允许重开补发。 */
  close() {
    this.begin=this.disconnect=undefined
    this.choice=undefined
    if(['idle','checking'].includes(this.status.state))this.status.state='unavailable'
    if(['running','approval'].includes(this.status.state))this.status.state='unknown'
  }
}
