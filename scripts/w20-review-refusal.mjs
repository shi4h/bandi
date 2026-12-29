import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'
import {ledger} from './review-proof.mjs'

const reason='01 核对电话与房间列顺序。02 补充房间号为空的测试。'
const header='姓名,房间,电话'

/** 只认本批实装原窗与已批准的双仓交付。预检、普通签收和窗口替换都不允许借本次负例发送决定。 */
function original(ui){
  if(process.env.BANDI_W20_CANDIDATE!=='1'||process.env.BANDI_WIN_ACCEPTANCE!=='installed'||
    ui.projectDelivery!==true||ui.app.windows().length!==1||ui.app.windows()[0]!==ui.page)throw Error('REFUSAL_WINDOW')
}

/** 原服务决定是否可办。只转交核对所需字段，仓库位置、文件、会话正文、完整回执均留在当前应用内。 */
async function read(ui,target){
  original(ui)
  const view=await ui.page.evaluate(async cmd=>{
    const reply=await window.reviewDelivery(cmd),desk=reply?.desk
    if(reply?.requestId!==cmd.requestId||reply.error||desk?.project!==true||desk.kind!=='export')
      throw Error('REFUSAL_READ')
    // 既要看到真实整版核对号，也要看到历次取证的版号，不能把任务分工号误作成果版。
    const {target,stamp,available,versions}=desk
    return {target,stamp,available,versions:versions.map(row=>({
      id:row.id,version:row.version,stamp:row.stamp,stage:row.stage,reason:row.reason,
      decided:!!row.decidedAt,submitted:!!row.submittedAt,reviewed:!!row.session,
      test:row.test&&{source:row.test.source,checks:row.test.checks.map(check=>check.passed)},
      columns:row.columnCheck,issues:row.issues.map(issue=>[issue.item,!!issue.resolvedAt])
    }))}
  },{op:'read',requestId:randomUUID(),target})
  if(!same(view.target,target)||!(/^[0-9a-f]{64}$/.test(view.stamp)))throw Error('REFUSAL_TARGET')
  return view
}

/** 核对同一首版原件和原测试，在二版另有列依据且仅解决第一条、未补测时，才允许检验被禁止的决定。 */
function verifySecond(first,current){
  const [ready]=first.versions,[old,next]=current.versions
  if(first.stamp===current.stamp||current.versions.length!==2||old.id!==ready.id||old.stamp!==ready.stamp||
    old.version!==1||old.stage!=='returned'||old.reason!==reason||!old.decided||old.submitted||
    old.reviewed||!same(old.test,ready.test))throw Error('REFUSAL_FIRST_LOST')
  // 此时唯一允许的下一步是本人单独发起补测。不要调用 test 或 handoff 即可验证提交和签收的拒绝。
  if(next.version!==2||!next.id||next.id===old.id||next.stamp===old.stamp||next.stage!=='testing'||
    next.test||next.reviewed||next.submitted||next.decided||!same(current.available,['test'])||
    !same(next.columns,{front:header,agreement:header})||!same(next.issues,[['01',true],['02',false]]))
    throw Error('REFUSAL_SECOND')
}

/** 同步核对真实落账。仅当首版一笔开发已结算、无二版尝试或复核、决定顺序完全相符时返回前后对照所需的快照。 */
async function evidence(ui){
  const {导出:task}=await ledger(ui)
  if(!task?.负责人不变||!task.独立任职||task.分工版!==1||task.尝试总数!==1||task.未结束!==0||
    task.复核次数!==0||!same(task.决定.map(row=>row.动作),['准备','退回','准备','核对01']))throw Error('REFUSAL_LOG')
  // 首版结果必须来自已批准命令，二版的核对进度不能复制首版的回执或测试数量。
  const [old,next]=task.版本
  if(task.版本.length!==2||old.阶段!=='已退回'||!old.原操作?.原写入回执及后态一致||old.测试项!==1||
    next.阶段!=='未测试'||!same(next.意见核对,['01'])||next.测试项!==0||next.复核||next.提交||next.决定)
    throw Error('REFUSAL_EVIDENCE')
  return task
}

/** 只发送一条预期受阻的本机决定。新通信号排除同号重读，错号、失联或范围不足都不能算版本冲突。 */
async function refused(ui,command,prior){
  original(ui)
  const blocked=await ui.page.evaluate(async cmd=>{
    const reply=await window.reviewDelivery(cmd)
    return reply?.requestId===cmd.requestId&&reply.error==='REVISION_CONFLICT'&&!reply.desk
  },{...command,requestId:randomUUID()})
  // 每次拒绝后重新读原窗，避免一次异常改变现场、下一条决定却碰巧变为有效。
  return blocked===true&&same(await read(ui,prior.target),prior)
}

/** 在首版退回之前保存这一版的真实核对号，返回仅能在同批二版调用一次的检查。不会构造测试回报或交接外发。 */
export async function reviewRefusal({ui,target:key,interactive,drift,preflight}){
  if(interactive!==true||drift!==true||preflight||key.version!==1||!key.stepId)throw Error('REFUSAL_MODE')
  original(ui)
  const installed=await ui.app.evaluate(({app},profile)=>app.isPackaged&&app.getPath('userData')===profile,ui.profile)
  if(installed!==true)throw Error('REFUSAL_PROFILE')
  // 复核桥仅接受原项目、任务和分工版。开发步骤号只用于原审批，不得透传进严格的交付请求。
  const {scopeId,taskId,version}=key,target={scopeId,taskId,version}
  const first=await read(ui,target),[ready]=first.versions
  if(first.versions.length!==1||!ready.id||!ready.stamp||ready.version!==1||ready.stage!=='ready'||
    ready.decided||ready.submitted||ready.reviewed||!same(first.available,['return'])||
    !same(ready.test,{source:'approved',checks:[true]}))throw Error('REFUSAL_FIRST')
  let used=false
  /** 旧操作仍指首版，缺测试的提交和验收必须使用二版当前有效印记，避免三个反例全被过期印记拦下。 */
  return async function check(){
    if(used)throw Error('REFUSAL_USED')
    used=true
    const current=await read(ui,target)
    verifySecond(first,current)
    const before=await evidence(ui),stamp=current.stamp
    // 退回原因与首版真实决定完全相同，仅使用旧核对号。续两项只检验缺测试时的业务拒绝。
    if(!await refused(ui,{op:'return',target,stamp:first.stamp,reason},current))throw Error('REFUSAL_OLD')
    if(!await refused(ui,{op:'submit',target,stamp},current))throw Error('REFUSAL_SUBMIT')
    if(!await refused(ui,{op:'accept',target,stamp},current))throw Error('REFUSAL_ACCEPT')
    const after=await evidence(ui)
    // 输出只含本批实测的固定判定和增量，不暴露任务、核对号、时间及版本内容。
    if(!same(before,after))throw Error('REFUSAL_CHANGED')
    return {旧版决定拒绝:true,缺测试提交拒绝:true,缺测试验收拒绝:true,
      新增决定:after.决定.length-before.决定.length,新增尝试:after.尝试总数-before.尝试总数}
  }
}
