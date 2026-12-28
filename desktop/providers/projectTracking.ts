import {z} from 'zod'
import type {ProjectStatus} from '../../shared/local'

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

  /** 只允许一个本机控制器登记。启动仅唤醒预检，实际投递仍需原任务和原生许可。 */
  connect(begin:()=>void,disconnect:()=>void) {
    if(this.begin||this.disconnect||this.status.state!=='idle') throw Error('REVISION_CONFLICT')
    this.begin=begin
    this.disconnect=disconnect
  }

  /** 查询不推进业务。按钮消费本次资格，停止只切断本次提议通道，不推断远端已取消。 */
  handle(action:'status'|'begin'|'stop'):ProjectStatus {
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

  /** 由本地账本确认本次开发结算，独立复核与验收仍由原二版流程处理。 */
  settle(result:'done'|'stopped') {
    if(this.status.state!=='approval')throw Error('OUTCOME_UNKNOWN')
    this.status.state=result
  }

  /** 断管发生在领取前只显示不可用，已经领取的回合继续保留原状态及尝试，不允许重开补发。 */
  close() {
    this.begin=this.disconnect=undefined
    if(['idle','checking'].includes(this.status.state))this.status.state='unavailable'
    if(['running','approval'].includes(this.status.state))this.status.state='unknown'
  }
}
