import {randomUUID} from 'node:crypto'
import type {Approval} from '../shared/agent'
import type {NativeDecision,NativeRunCommand} from '../shared/nativeRun'
import type {NativeQueueRun} from './nativeQueue'
import type {RunLog} from './nativeRunLog'

const lifetime=300_000
type Decision=Extract<NativeRunCommand,{op:'answer'}>
type Request={action:NativeDecision;valid:()=>boolean;consume:(value?:string)=>boolean}

/** 同一尝试中逐次处理独立决定。有效期、回合、原件与页面核对号缺一不可；关闭或超时只能回拒。 */
export class NativeRunDecision {
  private pending?:Request
  constructor(private ctx:NativeQueueRun,private log:RunLog,private notify:()=>void){}

  /** 有效许可永不落盘。重载或切换作用域时更换许可号，旧窗口传回的决定不能作用于新页面。 */
  detach(){
    if(this.pending)this.pending.action.permit=randomUUID()
  }

  /** 失联、撤权、停止或原件变化时立即撤销申请。原始操作的最终结果另由执行端核实。 */
  close(){this.pending?.consume()}

  /** 从原生适配器接收本次真实问题或操作。拒绝任何重入申请，防止界面显示一份差异、实际通过另一份。 */
  ask(value:Omit<Approval,'id'>,current?:()=>boolean):Promise<string> {
    const {ctx,log}=this
    if(this.pending||!ctx.valid()||!value.detail.trim()||value.detail.length>256000||
      !value.input&&(!current||!value.options.includes('拒绝')||!value.options.includes('允许一次')))
      return Promise.resolve(value.input?'':'拒绝')
    const issued=Date.now(),tick=performance.now()
    const action=log.request(value,randomUUID(),issued+lifetime)
    action.permit=randomUUID()
    // 预检会在领取后、引擎启动前询问复核材料。此时仅预留名额，不能提前登记开始或用量。
    const valid=()=>{
      try {
        return !ctx.signal.aborted&&ctx.valid()&&(!current||current())&&Date.now()>=issued&&
          Date.now()<action.expiresAt&&performance.now()-tick<lifetime
      }catch{return false}
    }
    return new Promise<string>(resolve=>{
      const cancel=()=>this.close()
      // 到期只拒绝，不回到客户端重复申请。计时器不能替代最终同一事件循环内的再次检验。
      const timer=setTimeout(cancel,lifetime)
      timer.unref()
      const consume=(answer?:string)=>{
        if(this.pending?.action!==action)return false
        const approved=answer!==undefined&&valid()
        this.pending=undefined
        clearTimeout(timer)
        ctx.signal.removeEventListener('abort',cancel)
        delete action.permit
        action.decidedAt=new Date().toISOString()
        action.answer=approved?answer:'申请失效，未授予权限'
        log.data.stage='等待执行回报'
        // 先落账再把决定交到原生端。磁盘故障、主窗关闭或身份不符一律不给予操作许可。
        let saved=false
        try{log.save();saved=true}
        finally{resolve(approved&&saved?answer!:value.input?'':'拒绝')}
        if(!ctx.signal.aborted)ctx.progress('running')
        this.notify()
        return approved
      }
      this.pending={action,valid,consume}
      ctx.signal.addEventListener('abort',cancel,{once:true})
      if(!valid())return cancel()
      ctx.progress(value.input?'question':'approval')
      this.notify()
    })
  }

  /** 实际读取时复验这次授权。如用户在外部改动了文件，界面会及时撤下旧差异。 */
  check(){
    if(this.pending&&!this.pending.valid())this.close()
    return !!this.pending
  }

  /** 只允许原任务本次操作对应的一次决定。重复点击与过期旧票不能消费新问题。 */
  answer(command:Decision) {
    const {pending,ctx}=this
    if(!pending||command.attemptId!==ctx.ticket.id||command.decisionId!==pending.action.id||
       command.permit!==pending.action.permit)return false
    if(!pending.action.input&&!pending.action.options.includes(command.answer))return false
    return pending.consume(command.answer)
  }
}
