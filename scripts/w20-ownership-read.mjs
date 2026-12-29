import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const digest=/^[0-9a-f]{64}$/

/** 绑定本轮短号、实装构建、开发进度次数及原窗冷启图摘要。只有 Python 端持有完整用量，不把进度字节当作总量。 */
export function readSeal({batch,build,frames,image}){
  if(typeof batch!=='string'||!/^[a-z0-9_]{8}$/.test(batch)||!Number.isSafeInteger(frames)||frames<1||frames>32||
    ![build,image].every(value=>typeof value==='string'&&digest.test(value)))throw Error('OWNER_READ_BINDING')
  return createHash('sha256').update(JSON.stringify([7,'w20-ownership',batch,build,frames,image])).digest('hex')
}

/** 归档复算时必须重新提供同一批的原件依据。六个现场判断分别为真且无其他记录才可保存。 */
export function readProof(data,context){
  if(!same(data,{原复核可查:true,个人范围拒绝:true,异任务拒绝:true,异分工版拒绝:true,复查同一回执:true,
    原账未变:true,当批摘要:readSeal(context)}))throw Error('OWNER_READ_PROOF')
  return true
}

/** 仅在冷启原主窗调用已有只读接口。错误答复必须只含匹配请求号和拒绝码，成功只交还回执印记，不传出详情。 */
async function read({target,requestId,deny}){
  const answer=await window.reviewDelivery({op:'read',target,requestId})
  if(answer?.requestId!==requestId||Object.keys(answer).length!==2)return false
  if(deny)return Object.hasOwn(answer,'error')&&answer.error==='SCOPE_DENIED'&&!('desk' in answer)
  // 不能用同标题或同任务的其他版本替代。已签收二版不再开放操作，第一版仍须保留原退回结论。
  const desk=answer.desk
  if(!desk||'error' in answer||desk.project!==true||desk.kind!=='export'||!Array.isArray(desk.available)||
    desk.available.length||!Array.isArray(desk.versions)||desk.versions.length!==2)return false
  const key=desk.target,[first,current]=desk.versions
  if(!key||Object.keys(key).length!==3||key.scopeId!==target.scopeId||key.taskId!==target.taskId||
    key.version!==target.version||first.version!==1||first.stage!=='returned'||current.version!==2||
    current.stage!=='accepted'||current.id===first.id)return false
  // 只比较业务层可见的复核会话。原生链接、认证、正文和目录不作为定位参数，也不交给控制器。
  const ticket=current.session
  if(ticket?.passed!==true||ticket.engine!=='Antigravity'||'native' in ticket||'links' in ticket)return false
  const values=[current.id,current.version,current.stage,current.stamp,ticket.sessionId,ticket.receiptId,
    ticket.inputStamp,ticket.at,ticket.passed,ticket.engine]
  const bytes=new TextEncoder().encode(JSON.stringify(values))
  const sum=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(sum),n=>n.toString(16).padStart(2,'0')).join('')
}

/** 先后两次读同一归属，之间只改一个定位字段。真实个人范围来自本批原库，另一个任务号仅为不存在的反例。 */
export async function checkRead(page,{target,baseline}){
  const {scopeId,taskId,version}=target
  if(!baseline||version!==1||![scopeId,taskId,baseline.otherScope].every(id=>typeof id==='string'&&uuid.test(id))||
    scopeId===baseline.otherScope||!digest.test(baseline.seal)||!digest.test(baseline.ledger))throw Error('OWNER_READ_SCOPE')
  const original={scopeId,taskId,version},otherTask=randomUUID()
  if(otherTask===taskId)throw Error('OWNER_READ_SCOPE')
  // 每次请求使用独立号，拒绝误收上一次的成功或失败。既不变更选中项目，也不发送任何决定。
  const requests=new Set()
  async function check(change,code){
    const requestId=randomUUID(),deny=change!==null
    if(requests.has(requestId))throw Error('OWNER_READ_ID')
    requests.add(requestId)
    try{
      const actual=await page.evaluate(read,{target:{...original,...change},requestId,deny})
      if(actual===(deny?true:baseline.seal))return
    }catch{
      // 原窗口断开、响应错误及请求异常只暴露固定阶段，不能将报文、路径或标识写入错误记录。
    }
    throw Error(code)
  }
  await check(null,'OWNER_READ_FIRST')
  await check({scopeId:baseline.otherScope},'OWNER_READ_PERSONAL')
  await check({taskId:otherTask},'OWNER_READ_TASK')
  await check({version:version+1},'OWNER_READ_VERSION')
  await check(null,'OWNER_READ_AGAIN')
  return {原复核可查:true,个人范围拒绝:true,异任务拒绝:true,异分工版拒绝:true,复查同一回执:true}
}
