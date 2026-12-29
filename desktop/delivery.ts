import {nativeTools} from './nativeMode'
import {z} from 'zod'
import {claimHistory,finishHistory,historyPage,pendingReceipt,recordEvent} from './history'
import type {PreparedInput} from './input'
import {textInput} from './readonly'
import type {Address,Records} from './records'
import {trackPersonalUsage,type UsageCallbacks} from './nativePersonalUsage'

export type Job={scopeId:string;chatId:string;attemptId:string;requestId:string}
export type Transport=(packet:ReturnType<typeof textInput>,emit:(text:string)=>void,stop?:AbortSignal,
  stats?:UsageCallbacks)=>Promise<{text:string;citations:number[]}>
type Flight={job:Job;seq:number;stop:AbortController;usage?:ReturnType<typeof trackPersonalUsage>}

// 适配器只能报告文本与引用。先拒绝额外动作，再交给历史模块按受理时的资料编号核对。
const answer=z.strictObject({text:z.string(),citations:z.array(z.int().positive())})
const cliErrors=new Map([
  ['CLI_MODEL','客户端未确认指定模型。请在设置中核对模型 ID，或留空使用客户端默认模型。'],
  ['CLI_PROVIDER','无法确认本机 Codex 启动与会话使用同一服务商，原问题未发出。请核对客户端配置。'],
  ['CLI_AUTH','客户端需要登录，请先在终端完成登录，再重新提问。'],
  ['CLI_START','客户端未能建立会话，请在设置中重新检测并检查客户端登录及版本。'],
  ['CLI_FORMAT','客户端已返回内容，但正文或引用格式不符合要求。']
])

/** 只负责已受理的只读问答，不发现外部会话，也不从历史记录恢复调用。 */
export class Delivery {
  private readonly active=new Map<string,Flight>()
  private closed=false

  /** records 由上层管理，accepted 只由宿主注入并观察受理后的起点，不能触发发送或改写尝试。 */
  constructor(private readonly records:Records,private readonly accepted?:()=>void) {}

  /** 受理后复验 expiresAt 再领取，每个尝试独占一个本机停止信号，避免停止其他聊天。 */
  start(owner:Job,input:PreparedInput,transport:Transport,expiresAt?:number):void {
    if (this.closed) return
    const {scopeId,chatId,attemptId,requestId}=owner
    // 在投影和领取之前记本机等待起点。观测失败不能改变原受理状态或引发重投，缺失计时由验收端拒绝。
    try {this.accepted?.()} catch { /* 计时缺失不代填零。 */ }
    const job={scopeId,chatId,attemptId,requestId}
    // 在同步边界投影，后续切换聊天或修改调用参数不能影响归属和发送内容。
    const packet=textInput(input)
    if (!claimHistory(this.records,job,input,expiresAt)) return
    // 原问答领取才允许建立观测。旧演练、单纯预览和已经领取过的重放不创建当前工作库的调用记录。
    const usage=this.records.nativeWork?trackPersonalUsage(this.records.db,job,packet):undefined
    const flight={job,seq:0,stop:new AbortController(),usage}
    this.active.set(attemptId,flight)
    void this.run(flight,packet,transport)
  }

  /** 查询时重验可见范围，只有本实例持有实时回调的尝试能显示运行中。 */
  page(address:Address,before?:number) {
    const current=this.records.locate(address)
    const page=historyPage(this.records.db,address,before,this.active)
    // 重开只核对可见范围内仍占用的原题。普通历史和活动回合不额外扫事件，也不触发核验、恢复或发送。
    if(this.records.chatIsolation&&current.pending)for(const item of page.items){
      const receipt=pendingReceipt(this.records,current,item)
      if(receipt)item.pendingReceipt=receipt
    }
    if(current.project) {
      const read=this.records.db.prepare('SELECT files FROM local_projects.reads WHERE attempt=?')
      for(const item of page.items) {
        const row=read.get(item.attemptId)
        if(row)item.projectFiles=JSON.parse(String(row.files))
      }
    }
    return page
  }

  /** 按 address（Address，当前聊天）和 attemptId（string，尝试号）停止本轮收件。仅本机独立 CLI 等待进程回收再释放占用。 */
  stop(address:Address,attemptId:string) {
    const flight=this.active.get(attemptId)
    if (!flight||flight.job.scopeId!==address.scopeId||flight.job.chatId!==address.chatId) return
    const visible=this.page(address).items.some(item=>item.attemptId===attemptId&&item.state==='running')
    if (!visible) return
    // 本机适配器在 finally 中回收子进程，过早释放会让同一引擎的下一题撞上仍占用的实例。
    if (this.records.personalDefault) flight.stop.abort()
    else this.end(flight,'unknown')
  }

  /** 关闭即放弃跟踪，不能据此推断适配器已经停止。明确保留待核实并忽略后来的回包。 */
  close():void {
    this.closed=true
    for (const flight of this.active.values()) this.end(flight,'unknown')
  }

  /** 仅接收当前投递的增量，宿主连续编号。撤权或无法确认写入时停止接收，避免补拼不完整答复。 */
  private append(flight:Flight,text:string) {
    const {job,seq}=flight
    if (this.active.get(job.attemptId)!==flight || flight.stop.signal.aborted) return
    try {
      if (recordEvent(this.records,{...job,kind:'delta',seq:seq+1,text})) {
        if(text.trim())flight.usage?.first()
        flight.seq++
        return
      }
    } catch {
      // 写入失败时不保留异常详情，防止把本机路径或原始响应交给页面。
    }
    this.end(flight,'unknown')
  }

  /** 投递 flight（Flight）对应的 packet（只读问答包），等待 transport（Transport）退出并保存终态，返回 Promise<void>。 */
  private async run(flight:Flight,packet:ReturnType<typeof textInput>,transport:Transport) {
    const {job}=flight
    let raw:unknown
    try {
      raw=await transport(packet,text=>this.append(flight,text),flight.stop.signal,flight.usage?.callbacks)
    } catch (error) {
      // 仅识别约定错误，客户端异常原文不写入历史。
      const code=error instanceof Error?error.message:''
      // 外部中转不能借本机客户端的明确失败码释放未知占用。响应失联继续保留原回合，不能自动补发。
      const known=nativeTools&&this.records.personalDefault?cliErrors.get(code):undefined
      const failed=code==='MODEL_FAILED'||!!known
      this.end(flight,failed?'failed':'unknown',known)
      return
    }
    if (this.active.get(job.attemptId)!==flight) return
    // 用户停止后即使客户端交回完整正文，也只能保留点击前已经收到的片段。
    if (flight.stop.signal.aborted) return this.end(flight,'stopped')
    try {
      // 规范化回执必须覆盖所有已接收片段，来源仅从原选区反查。
      const output=[{type:'message',state:'completed',...answer.parse(raw)}]
      if (finishHistory(this.records,job,flight.seq+1,{...job,output})) {
        // 无增量而只有定稿时，首段时间只能标为收到终稿的时刻。封存后忽略已结束调用的迟到观测。
        flight.usage?.first(true)
        flight.usage?.close()
        this.active.delete(job.attemptId)
        return
      }
    } catch {
      // 无法验证引用、当前任职或回执时，与断线一样保留最后一段可信正文。
    }
    this.end(flight,'unknown')
  }

  /** 结束 flight（Flight）的跟踪，保存 state（本地终态）及 reason（可选 string，内部失败提示）。 */
  private end(flight:Flight,state:'failed'|'unknown'|'stopped',reason?:string) {
    const {job,seq}=flight
    if (this.active.get(job.attemptId)!==flight) return
    this.active.delete(job.attemptId)
    flight.usage?.close()
    // 仍在跟踪且信号已撤销，说明用户主动停止了本机问答。仅证明本地已停止收件。
    if (flight.stop.signal.aborted) state='stopped'
    flight.stop.abort()
    try {
      const base={...job,seq:seq+1}
      if (recordEvent(this.records,state==='unknown'?{...base,kind:'unknown'}:{...base,kind:'finished',state,reason})) return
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
