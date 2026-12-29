import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'
import {after,snapshot} from './auth-proof.mjs'
import {bindWritten} from './w20-project-originals.mjs'

const consumed=new WeakSet()

/** 只经实装主进程读取本批第一笔已成功写入。只带回用来对应已决请求的编号和摘要，不取配置、原文或命令。 */
function completedWrite({app},{profile,database,key,approvalId}){
  const {join}=process.getBuiltinModule('node:path')
  const {lstatSync}=process.getBuiltinModule('node:fs')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite')||
    !lstatSync(database).isFile()||lstatSync(database).nlink!==1)throw Error('IDENTITY_SCOPE')
  // 原提议只生成首份待批申请，不产生 propose 决定。出现第二笔、旧任务或待批中的记录一律不作重放。
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('IDENTITY_STORE')
    // 同次申请、有效后态、消费时间和回执必须齐全。用唯一已落账的请求号，不接收调用者给出的任意号。
    return db.prepare(`SELECT d.requestId,d.digest,a.receiptId,a.attemptId FROM auth_evidence a
      JOIN auth_decisions d ON d.action=a.id AND d.choice='allow' AND d.at=a.decidedAt AND d.reason=''
      WHERE a.scope=? AND a.taskId=? AND a.step=? AND a.version=? AND a.id=? AND a.originalId IS NULL
      AND json_extract(a.spec,'$.kind')='write' AND a.state='succeeded' AND a.proved=1
      AND a.consumedAt IS NOT NULL AND a.finishedAt IS NOT NULL AND a.receiptId IS NOT NULL
      AND (SELECT count(*) FROM auth_decisions)=1 AND (SELECT count(*) FROM auth_actions)=1
      AND (SELECT count(*) FROM auth_results)=1`).get(key.scopeId,key.taskId,key.stepId,key.version,approvalId)
  }finally{db.close()}
}

/** 按原库、宿主计数和两仓原件共同取证。重复答复不得让写入、领取、回执或队列尝试出现第二份。 */
async function evidence(ui,key,approvalId){
  const {app,page,profile,database}=ui
  if(app.windows().length!==1||app.windows()[0]!==page)throw Error('IDENTITY_WINDOW')
  const row=await app.evaluate(completedWrite,{profile,database,key,approvalId})
  if(!row?.requestId||!row.attemptId||!row.receiptId)throw Error('IDENTITY_UNPROVED')
  // 计数取自原宿主真实探针，固定后态还包括用户备注和未改动的服务约定。
  const data=await snapshot(ui,after,1,0,true)
  if(!same([data.允许,data.拒绝,data.已领取,data.回执],[1,0,1,1])||
    !data.用户原备注保留||!data.后端约定未变)throw Error('IDENTITY_COUNT')
  return {row,data}
}

/** 直接调用原窗审批桥。只提取身份、状态和回执，不把文件信息、服务异常或本次内部标识写入报告。 */
async function request(page,command){
  return page.evaluate(async cmd=>{
    const reply=await window.actionApproval(cmd)
    if(reply?.requestId!==cmd.requestId)throw Error('IDENTITY_RESPONSE')
    // 异义重交必须有明确的业务拒绝。无回包、跨窗拒绝和仅隐藏按钮都无法证明请求号被核对。
    if(reply.error&&!reply.desk)return reply.error
    const desk=reply.desk,item=desk?.entries?.[0]
    if(reply.error||desk?.entries?.length!==1||item.kind!=='write'||item.state!=='succeeded')
      throw Error('IDENTITY_HISTORY')
    return {target:desk.target,stamp:desk.stamp,attemptId:desk.attemptId,approvalId:item.approvalId,receiptId:item.receiptId}
  },command)
}

/** 限实装拒测组写入成功至提请命令之间。仅当原请求正文与封存摘要完全一致，才允许同号重读一次、同号改意一次。 */
export async function authIdentity(ui,{key,first}){
  if(process.env.BANDI_W20_CANDIDATE!=='1'||process.env.BANDI_WIN_ACCEPTANCE!=='installed'||
    ui.projectDelivery!==true||key.version!==1)throw Error('IDENTITY_MODE')
  // 该窗只允许一次检查，中止不续发。仅使用原件核对函数，禁止取得新的测试或补样授权。
  if(consumed.has(ui.page))throw Error('IDENTITY_USED')
  consumed.add(ui.page)
  const {check}=bindWritten(ui)
  // 按 shared/auth.ts 的严格字段序重建已经发生的决定。禁止采用新的申请号、核对号或新的决定请求号。
  const {scopeId,taskId,stepId,version}=key,target={scopeId,taskId,stepId,version}
  const {approvalId,stamp}=first
  const before=await evidence(ui,target,approvalId),{row,data}=before
  const command={requestId:row.requestId,target,stamp,op:'decide',approvalId,allow:true,reason:''}
  if(createHash('sha256').update(JSON.stringify(command)).digest('hex')!==row.digest)throw Error('IDENTITY_DIGEST')
  // 在既有申请已终结、核对号已改变的现场才发出重读。即使服务去重有缺陷，也没有可消费的待批申请。
  const read=()=>request(ui.page,{op:'read',target,requestId:randomUUID()})
  const current=await read()
  if(!same(current.target,target)||current.approvalId!==approvalId||current.receiptId!==row.receiptId||
    current.attemptId!==row.attemptId||!current.stamp||current.stamp===stamp)throw Error('IDENTITY_CURRENT')
  // 原号返回同一终态，改为拒绝必须命中本机的摘要冲突，不能把普通旧版冲突当成异义拒绝。
  check()
  if(!same(await request(ui.page,command),current))throw Error('IDENTITY_REPLAY')
  if(await request(ui.page,{...command,allow:false})!=='REQUEST_CONFLICT')throw Error('IDENTITY_CONFLICT')
  // 旧决定不应替换同名文件或写回原件。用初次锁定的物理身份及期望字节和两次账本交叉核对。
  check()
  if(!same(await read(),current)||!same(await evidence(ui,target,approvalId),before))throw Error('IDENTITY_CHANGED')
  return {同号重读:true,同号异义拒绝:true,写入:data.写入,命令:data.命令启动,允许:data.允许,已领取:data.已领取,回执:data.回执}
}
