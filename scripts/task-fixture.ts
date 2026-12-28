import {execFile} from 'node:child_process'
import fs,{existsSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {Channel} from '../desktop/channel'
import type {TaskHarness} from '../desktop/taskDesk'
import type {QuestionDriver} from '../desktop/providers/questions'
import {questionDriver as question} from './send-fixture'
export {instanceId,driverKind} from './send-fixture'
import {verifyTaskProof} from './task-proof'

const parts=['计划 6 月 18 日上线，周三再核对准备情况。','建议改到 6 月 20 日，等产品负责人确认。',
  'A6  上线准备清单已完成首轮核对，最终日期待确认。']
// 只有独立周报演练提供首次快捷提议，原首版环回与普通窗口都不能据此取得任务权限。
const route=process.env.BANDI_REPORT_ROUTE
const weekly=route==='quick'||route==='full'
const message=weekly?'【模拟】周一计划 6 月 18 日上线，周三建议改到 6 月 20 日。清单仅完成首轮核对，最终日期待确认。':
  '【模拟】两份日期不一致，最终日期待确认。'
const goal=weekly?'整理本周工作进展':'整理上线计划'
const quickCriteria='核对上线日期和准备进展，单列待确认项及出处。'
const criteria=weekly?(route==='full'?'列出两个日期各自的出处、首轮核对进展及待确认项。':quickCriteria):'保留日期出处'
const excerpts=parts.map((text,index)=>({number:index+1,text}))
const {BANDI_PYTHON:python,BANDI_BINARY:binary,BANDI_PROJECT:project}=process.env
const recovery=process.env.BANDI_TASK_RECOVERY

/** 只在独立恢复样本的服务中观察确认。丢弃已收到的首版成功答复，让主进程按原超时机制处理。 */
function observeConfirmation() {
  const receive=Channel.prototype.receive
  let dropped=false
  // 仅拦截本次模拟服务返回给 IPC 的确认答复，原派发事务、模型替身和发布都必须真实走完。
  Channel.prototype.receive=async function(raw,paths) {
    if (!raw || typeof raw!=='object' || !('op' in raw) || raw.op!=='task.confirm')
      return receive.call(this,raw,paths)
    fs.appendFileSync(join(__dirname,'task-confirms'),'1')
    const reply=await receive.call(this,raw,paths)
    const work=reply.status?.work
    // 不能把受理前失败或没有完整首版的回复记作“已完成后丢失”。其余消息仍立即正常响应。
    if (recovery!=='lost' || dropped || !work || reply.requestId!==work.confirmationId ||
        work.state!=='submitted' || work.document?.version!==1) return reply
    dropped=true
    writeFileSync(join(__dirname,'task-dropped'),'1',{flag:'wx'})
    return new Promise<never>(()=>{})
  }
}

// 丢回执可在本机客户端环回后单独演练。失败替身只运行纯模拟，避免把合成失败记为客户端失败。
if (recovery!==undefined) {
  const local=!(python||binary||project)
  const loopback=recovery==='lost'&&python&&binary&&project
  if ((!local&&!loopback) || route || !['lost','failed'].includes(recovery)) throw Error('恢复演练配置异常')
  observeConfirmation()
}
// 仅受控演练的独立服务允许模拟一次暂存刷盘失败。注入发生在应用临时副本，正常入口不会加载。
if (weekly) {
  if (python || binary || project) throw Error('周报演练禁止连接外部客户端')
  const sync=fs.fsyncSync
  /** 只测试暂存阶段故障，其他时刻仍由系统完成实际刷盘。 */
  fs.fsyncSync=fd=>{
    if (existsSync(join(__dirname,'export-fault'))) throw Error('虚构刷盘异常')
    return sync(fd)
  }
}
type Packet=Parameters<TaskHarness['simulate']>[0]
type Receipt=Awaited<ReturnType<TaskHarness['simulate']>>

/** 独立窗口只允许三处固定样本。问答使用本机替身，任务环回另启控制组核对同一答复。 */
export const questionDriver:QuestionDriver={
  ...question,probe,accepts:packet=>packet.question===(weekly?'【模拟】两份记录对上线日期的说法一致吗？':'【模拟】何时上线？')
}

/** 复用问答的合成身份，任务授权仍由独立的任务服务验证。 */
function probe(input:Parameters<QuestionDriver['probe']>[0]):ReturnType<QuestionDriver['probe']> {
  const route=question.probe(input)
  if (!route) return
  return {...route,async transport(packet) {
    if (JSON.stringify(packet.excerpts)!==JSON.stringify(excerpts)) throw Error('MODEL_FAILED')
    return {text:message,citations:[1,2,3]}
  }}
}

/** 只把调度器的原始业务包写给已指定的本机环回程序。控制进程不继承个人配置，不记录正文或异常。 */
function loopback(packet:Packet):Promise<Receipt> {
  if (!python || !binary || !project) throw Error('UNAVAILABLE')
  const {SystemRoot,WINDIR,TEMP,TMP,HOME,USERPROFILE,APPDATA,LOCALAPPDATA}=process.env
  return new Promise((resolve,reject)=>{
    const child=execFile(python,['-B','-X','utf8','-m','scripts.codex_task',binary],{
      env:{SystemRoot,WINDIR,TEMP,TMP,HOME,USERPROFILE,APPDATA,LOCALAPPDATA},cwd:project,windowsHide:true,timeout:30000
    },(error,stdout)=>{
      // 限定的控制器将回执与脱敏证据分开，执行结果只回填原尝试，失败保持未知。
      try {
        if (error) throw Error('OUTCOME_UNKNOWN')
        const raw:unknown=JSON.parse(stdout)
        // 控制器只输出一行规范 JSON。先排除解析后会隐藏的重复字段，再核实独立任务配置及原领取归属。
        if (JSON.stringify(raw)+'\n'!==stdout.replace(/\r\n$/,'\n')) throw Error('OUTCOME_UNKNOWN')
        const {evidence,receipt}=verifyTaskProof(packet,raw)
        writeFileSync(join(__dirname,'task-evidence.json'),JSON.stringify(evidence),{flag:'wx'})
        resolve(receipt)
      } catch {reject(Error('OUTCOME_UNKNOWN'))}
    })
    child.stdin!.on('error',()=>reject(Error('OUTCOME_UNKNOWN')))
    child.stdin!.end(JSON.stringify(packet)+'\n')
  })
}

// 仅编入单独的测试服务。与问答分开绑定目标，普通启动既不读取测试变量也不注入此对象。
export const harness:TaskHarness={
  quick:weekly?{goal,criteria:quickCriteria}:undefined,
  target:scopeId=>({purpose:'task-simulation',scopeId,engine:'Codex',model:binary?'gpt-5.4':'模拟模型',
    profileRef:binary?'CDX-task-loopback-01':'模拟任务',policyRevision:binary?'P1-CDX-TASK-LOCAL-01':'测试'}),
  /** 只处理本轮退回的两条虚构要求。回应第一条并绑定新版首段，不能凭空指定负责人或代用户核对。 */
  async revise(packet) {
    const {attemptId,sessionId,turnId,items,version}=packet
    if (binary || python || project || version!==1 || packet.goal!==goal || packet.criteria!==criteria ||
        JSON.stringify(packet.excerpts)!==JSON.stringify(excerpts)) throw Error('SOURCE_CHANGED')
    // 重做只用原三份材料、原始版本和当时意见，不接受其他模板或新范围。
    if (items.length!==2 || items[0].id!==1 || items[0].text!=='单列待确认项' ||
        items[1].id!==2 || items[1].text!=='标明负责人') throw Error('REVISION_CONFLICT')
    writeFileSync(join(__dirname,'revision-started'),'1',{flag:'wx'})
    const facts=parts.map((text,i)=>text+' ['+(i+1)+']')
    const result=['待核实：上线日期存在分歧，最终日期尚未确定。',...facts].join('\n')
    return {attemptId,sessionId,turnId,state:'submitted',result,responses:[
      {id:1,reply:'已将待确认的日期分歧单列在首段。',paragraph:1},
      {id:2,reply:'原件未提供具体姓名，尚未补充。',paragraph:null}
    ]}
  },
  /** 双重核对输入后只允许一份独立调用，禁止环回失败后退回固定样本。 */
  async simulate(packet) {
    // 旧的独占标记只能证明首次进入成功。重复调用抛错时调度器会保留未知，必须在任何拒绝之前另行计数。
    fs.appendFileSync(join(__dirname,'task-calls'),'1')
    const {attemptId,sessionId,turnId}=packet
    if (packet.goal!==goal||packet.criteria!==criteria||packet.message!==message||
        JSON.stringify(packet.excerpts)!==JSON.stringify(excerpts)) throw Error('SOURCE_CHANGED')
    // 原子创建仅一次的标记，回查或重载不能再启动一次执行。
    writeFileSync(join(__dirname,'task-started'),'1',{flag:'wx'})
    if (recovery==='failed') return {attemptId,sessionId,turnId,state:'failed'}
    if (python || binary || project) return loopback(packet)
    const lines=parts.map((text,i)=>text+' ['+(i+1)+']')
    return {attemptId,sessionId,turnId,state:'submitted',result:[...lines,'待核实：最终日期尚未确定。'].join('\n')}
  }
}
