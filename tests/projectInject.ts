import {createConnection,type Socket} from 'node:net'
import {isDeepStrictEqual} from 'node:util'
import {propose,trialEngines} from '../desktop/providers/project'
import type {ProposalPort} from '../desktop/providers/registry'
import {seedDelivery,seedProposal} from './reviewFixture'
import {projectReviewWire} from './projectReviewWire'
import {selection,selectionQuestion} from './projectSelection'
import {seedLoginProposal} from './projectLoginFixture'
import type {ProjectTracking} from '../desktop/providers/projectTracking'

declare const __PROJECT_CHANNEL__:string
type Session=Parameters<typeof projectReviewWire>[0]&{tracking?:ProjectTracking}
type Active=Awaited<ReturnType<typeof propose>>

/** 一条控制消息只接受一行规范 JSON，不能把重复键、分包尾料或正文中的名字解释成第二次指令。 */
async function* messages(socket:Socket) {
  socket.setEncoding('utf8')
  let buffer=''
  for await (const chunk of socket.iterator({destroyOnReturn:false})) {
    buffer+=chunk
    if (Buffer.byteLength(buffer)>2048) throw Error('INVALID_REQUEST')
    if (!buffer.includes('\n')) continue
    // 各阶段都要先有宿主回执才可发下一条，因此不能提前塞入同意、候选或完成通知。
    const data=JSON.parse(buffer)
    if (JSON.stringify(data)+'\n'!==buffer||!data||Array.isArray(data)||typeof data!=='object') throw Error('INVALID_REQUEST')
    buffer=''
    yield data
  }
}

/** 从当前握手严格按序读取一条消息。停止或迟到都不是明确接收，不得以默认值继续下一阶段。 */
async function read(input:ReturnType<typeof messages>) {
  const {done,value}=await input.next()
  if (done) throw Error('OUTCOME_UNKNOWN')
  return value as Record<string,unknown>
}

/** 对原登录卡提交已约定的追加。原工作先停下，再由同一任职的新回合确认接收，最后单独确认方案。 */
async function changeLogin(input:ReturnType<typeof messages>,socket:Socket,run:Active) {
  const request=await read(input)
  if (Object.keys(request).length!==1||typeof request.next!=='string') throw Error('INVALID_REQUEST')
  const next=await run.supplement(request.next)
  try {
    // 上级已匹配另一独立线程的投递、最终正文和终态。还须等待方案决定，不能凭模型的肯定答复自动改变业务。
    socket.write('{"received":true}\n')
    if (!isDeepStrictEqual(await read(input),{confirm:true})) throw Error('INVALID_REQUEST')
    socket.end(JSON.stringify({revision:next.confirm()})+'\n')
  } finally {
    next.lost()
  }
}

/** 专用双仓的问答和选择必须分开完成。只从原任职回查当前一条问题，服务端不接收外来草稿或旧分工。 */
async function selected(session:Session,socket:Socket,input:ReturnType<typeof messages>,question:string) {
  if (!session.delivery) throw Error('SCOPE_DENIED')
  const draft=selection(session.db,session.home,question)
  socket.write(JSON.stringify({question,text:draft.question})+'\n')
  const binding=await read(input)
  // 只有已核实的这一题和当前任职能获得本次投递许可。三个摘要分别关联实际线程、回合与独立进程。
  const links=binding.links as Record<string,unknown>
  if (!links||!isDeepStrictEqual(binding,{case:question,links})||draft.question!==selectionQuestion||
      !isDeepStrictEqual(Object.keys(links).sort(),['installation','thread','turn'])||
      !Object.values(links).every(id=>typeof id==='string'&&/^[0-9a-f]{64}$/.test(id))||
      new Set(Object.values(links)).size!==3) throw Error('SCOPE_DENIED')
  socket.write('{"permitted":true}\n')
  const reply=await read(input)
  if (!isDeepStrictEqual(links,reply.links)) throw Error('SCOPE_DENIED')
  socket.write(JSON.stringify(draft.accept(reply))+'\n')
  // 答复到达不代表用户已选定它。先收到明确的选择，再把本轮产生的原工作号交给开发程序。
  if (!isDeepStrictEqual(await read(input),{choose:question})) throw Error('INVALID_REQUEST')
  const {key,proof}=draft.choose()
  socket.write(JSON.stringify({proof})+'\n')
  if (!isDeepStrictEqual(await read(input),{proceed:true})) throw Error('INVALID_REQUEST')
  return key
}

/** 仅同窗专用提议接收有限进度。原提议端和安全追加仍只认两段握手及唯一候选。 */
function proposalPort(socket:Socket,input:ReturnType<typeof messages>,question:string,tracking?:ProjectTracking):ProposalPort {
  return {
    open(attemptId) {
      tracking?.reserve(attemptId,question)
      socket.write(JSON.stringify({reserved:attemptId})+'\n')
      return read(input)
    },
    async permitted() {
      socket.write('{"permitted":true}\n')
      let row=await read(input)
      // 每段都要复核预留与连续序号。停止销毁本次管道，迟到的正文不能生成申请。
      while(tracking&&Object.hasOwn(row,'progress')) {
        socket.write(JSON.stringify(tracking.observe(row))+'\n')
        row=await read(input)
      }
      tracking?.candidate()
      return row
    }
  }
}

/** 在本次空库建立分工，逐步验证投递、候选和本地操作。内部异常不把原始请求或路径带入控制端。 */
async function serve(session:Session,socket:Socket,nonce:string,channel:{
  input:ReturnType<typeof messages>,wire:ReturnType<typeof projectReviewWire>
}) {
  let run:Active|undefined
  const {tracking}=session
  // 同窗允许先做个人问答。开始预检后才限制本次提议的等待时间，不为未点击的项目预留额度。
  const deadline=()=>socket.setTimeout(110_000,()=>socket.destroy())
  if(tracking)tracking.connect(()=>{
    deadline()
    socket.write('{"begin":true}\n')
  },()=>socket.destroy())
  else deadline()
  socket.write(JSON.stringify({hello:nonce})+'\n')
  const {input,wire}=channel
  try {
    const data=await read(input),login=data.login===true
    if(tracking&&(tracking.handle('status').state!=='checking'||login||!session.delivery||data.question!==undefined))
      throw Error('SCOPE_DENIED')
    const question=session.delivery&&typeof data.question==='string'?data.question:undefined
    const expected=session.delivery?{case:data.case,login:false,delivery:true,...(question?{question}:{})}:{case:data.case,login}
    if (typeof data.case!=='string'||!/^W17-[a-f0-9]{16}$/.test(data.case)||!isDeepStrictEqual(data,expected))
      throw Error('INVALID_REQUEST')
    // 仅在控制器建立单次通道后准备样本。不走自动模拟派发，也不在重开时创建新工作。
    const seed=session.delivery?seedDelivery:login?seedLoginProposal:seedProposal
    const key=question?await selected(session,socket,input,question):seed(session.db,session.home)
    const {providers}=session,{scopeId}=key
    const instanceId='proposal-'+data.case,port=proposalPort(socket,input,data.case,tracking)
    providers.register({scopeId,instanceId,engine:trialEngines.proposal,driverKind:'codex-app-server',
      available:()=>!socket.destroyed&&session.db.isOpen,ports:{proposal:port,...(login?{supplement:port}:{})}})
    // 只有登录试验包含一次安全暂停后的接收资格。不能从提议端推导复核、任意操作或补充权限。
    providers.select(scopeId,instanceId,'proposal')
    if (login) providers.select(scopeId,instanceId,'supplement')
    run=await propose({...session,key,caseId:data.case})
    tracking?.offered()
    socket.write('{"offered":true}\n')
    if (login) return await changeLogin(input,socket,run)
    // 最终状态来自本机回执，不接受页面或调试脚本提供的完成状态。
    if (!isDeepStrictEqual(await read(input),{verify:true})) throw Error('INVALID_REQUEST')
    const settled=run.finish()
    tracking?.settle(settled)
    if (!session.delivery||settled!=='done') return socket.end(JSON.stringify({settled})+'\n')
    // 完整开发回执入账后，才等待本人发起交接。首版退回和二版补测都沿用原交付页。
    const waiting=wire.enable(key)
    socket.write(JSON.stringify({settled})+'\n')
    await waiting
  } finally {
    // 非预期断管保留唯一原尝试，不会按“没有回包”退款，也不会自动再开进程。
    run?.lost()
    tracking?.close()
    if (!socket.writableEnded) socket.destroy()
  }
}

/** 仅由 W17 的全新服务进程调用一次。管道仅承载随机题号、不可续接的摘要及候选，无凭据或外部地址。 */
export function __PROJECT_SEED__(session:Session) {
  const [name,nonce]=__PROJECT_CHANNEL__.split('.')
  const socket=createConnection('\\\\.\\pipe\\bandi-'+name)
  socket.on('error',()=>socket.destroy())
  // 窗口只通过原有审批接口看到申请。握手或联调失败不转入旧模拟造样入口，也不暴露本机诊断。
  const input=messages(socket),wire=projectReviewWire(session,socket,()=>read(input))
  void serve(session,socket,nonce,{input,wire}).catch(()=>socket.destroy())
  return wire.run
}
