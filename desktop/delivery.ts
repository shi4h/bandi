import {z} from 'zod'
import {claimHistory,finishHistory,historyPage,recordEvent} from './history'
import type {PreparedInput} from './input'
import {textInput} from './readonly'
import type {Address,Records} from './records'

export type Job={scopeId:string;chatId:string;attemptId:string;requestId:string}
export type Transport=(packet:ReturnType<typeof textInput>,emit:(text:string)=>void)=>Promise<{text:string;citations:number[]}>
type Flight={job:Job;seq:number}

// 适配器只能报告文本与引用。先拒绝额外动作，再交给历史模块按受理时的资料编号核对。
const answer=z.strictObject({text:z.string(),citations:z.array(z.int().positive())})

/** 只负责已受理的只读问答，不发现外部会话，也不从历史记录恢复调用。 */
export class Delivery {
  private readonly active=new Map<string,Flight>()
  private closed=false

  /** records 来自上层受理服务，投递结束和关闭均不接管其连接生命周期。 */
  constructor(private readonly records:Records) {}

  /** 仅允许原输入和宿主注入的适配器。expiresAt 为受理时的验证截止毫秒，领取前复验，过期不投递。 */
  start(owner:Job,input:PreparedInput,transport:Transport,expiresAt?:number):void {
    if (this.closed) return
    const {scopeId,chatId,attemptId,requestId}=owner
    const job={scopeId,chatId,attemptId,requestId}
    // 在同步边界投影，后续切换聊天或修改调用参数不能影响归属和发送内容。
    const packet=textInput(input)
    if (!claimHistory(this.records,job,input,expiresAt)) return
    const flight={job,seq:0}
    this.active.set(attemptId,flight)
    void this.run(flight,packet,transport)
  }

  /** 查询时重验可见范围，只有本实例持有实时回调的尝试能显示运行中。 */
  page(address:Address,before?:number) {
    this.records.locate(address)
    return historyPage(this.records.db,address,before,this.active)
  }

  /** 关闭即放弃跟踪，不能据此推断适配器已经停止。明确保留待核实并忽略后来的回包。 */
  close():void {
    this.closed=true
    for (const flight of this.active.values()) this.end(flight,false)
  }

  /** 仅接收当前投递的增量，宿主连续编号。撤权或无法确认写入时停止接收，避免补拼不完整答复。 */
  private append(flight:Flight,text:string) {
    const {job,seq}=flight
    if (this.active.get(job.attemptId)!==flight) return
    try {
      if (recordEvent(this.records,{...job,kind:'delta',seq:seq+1,text})) {
        flight.seq++
        return
      }
    } catch {
      // 写入失败时不保留异常详情，防止把本机路径或原始响应交给页面。
    }
    this.end(flight,false)
  }

  /** 仅适配器明确报告的失败可结束占用。连接异常和无法核实的最终答复均不得释放重发。 */
  private async run(flight:Flight,packet:ReturnType<typeof textInput>,transport:Transport) {
    const {job}=flight
    let raw:unknown
    try {
      raw=await transport(packet,text=>this.append(flight,text))
    } catch (error) {
      // 仅识别约定错误，客户端异常原文不写入历史。
      this.end(flight,error instanceof Error && error.message==='MODEL_FAILED')
      return
    }
    if (this.active.get(job.attemptId)!==flight) return
    try {
      // 规范化回执必须覆盖所有已接收片段，来源仅从原选区反查。
      const output=[{type:'message',state:'completed',...answer.parse(raw)}]
      if (finishHistory(this.records,job,flight.seq+1,{...job,output})) {
        this.active.delete(job.attemptId)
        return
      }
    } catch {
      // 无法验证引用、当前任职或回执时，与断线一样保留最后一段可信正文。
    }
    this.end(flight,false)
  }

  /** 主动撤销回调资格再记失败或失联。若已撤权，只允许收紧本次在途状态，不写入正文或原因。 */
  private end(flight:Flight,failed:boolean) {
    const {job,seq}=flight
    if (this.active.get(job.attemptId)!==flight) return
    this.active.delete(job.attemptId)
    try {
      // 归并器统一给出固定失败原因，未知状态沿用原尝试，均保留已接收的片段。
      const base={...job,seq:seq+1}
      if (recordEvent(this.records,failed?{...base,kind:'finished',state:'failed'}:{...base,kind:'unknown'})) return
    } catch {
      // 任职失效等情形无法再通过正常历史写入，下面仅对原领取记录作条件更新。
    }
    try {
      this.records.db.prepare(`UPDATE attempts SET state='unknown'
        WHERE id=? AND scope=? AND chat=? AND calls=1 AND state='running'
        AND EXISTS (SELECT 1 FROM chat_history WHERE attemptId=attempts.id AND requestId=?)`)
        .run(job.attemptId,job.scopeId,job.chatId,job.requestId)
    } catch {
      // 数据库已关闭或不可写时不重试，失去回调证明的 running 在下次读取也只能是待核实。
    }
  }
}
