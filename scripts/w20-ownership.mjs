import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual as equal} from 'node:util'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {reviewPanel,reviewShot} from './review-window.mjs'
import {exerciseDesk} from './w20-desk-exercise.mjs'
import {ownershipState} from './w20-ownership-state.mjs'
import {checkRead,readProof,readSeal} from './w20-ownership-read.mjs'
import {snapshot} from './win-accept-archive.mjs'
import {bind} from './w20-qualification.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

const label='T13-冷启原交付'
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

/** 只认原生控制端三个彼此不同的不可续接摘要。比较失败只给固定原因，不让原始编号或摘要进入诊断。 */
function linkage(links,role){
  assert.ok(links&&equal(Object.keys(links).sort(),['installation',role,'turn'].sort()),'OWNER_LINKS')
  const values=Object.values(links)
  assert.ok(values.every(item=>typeof item==='string'&&/^[0-9a-f]{64}$/.test(item))&&new Set(values).size===3,'OWNER_LINKS')
  return {...links}
}

/** 给现有项目通道加只读观察。只有复核首个正文通知在包外消费，其余帧原封不动转发，许可必须由原服务签发。 */
export function observer(control,inspect){
  let question,developer,permit,review,links,finished=false
  let allowed=false,answered=false,frames=0,checked=0

  /** 记录当次原服务出站的预留与二版目标，收件校验只保留本机核对必需的编号和版次。 */
  function write(row){
    if(Object.hasOwn(row,'reserved')){
      assert.ok(question&&!developer&&uuid.test(row.reserved),'OWNER_RESERVATION')
      developer=row.reserved
    }else if(row.permitted===true){
      assert.ok(permit&&!allowed,'OWNER_PERMISSION')
      allowed=true
    }else if(row.manualReview){
      assert.ok(answered&&!review&&developer!==row.manualReview.attemptId,'OWNER_REVIEW')
      const {attemptId,input}=row.manualReview
      const {scopeId,taskId,planVersion,version,developerId,reviewerId,sourceStamp,testStamp,test}=input
      review={attemptId,scopeId,taskId,planVersion,version,developerId,reviewerId,sourceStamp,testStamp,testId:test.attemptId}
      assert.ok([attemptId,scopeId,taskId,developerId,reviewerId,test.attemptId].every(id=>uuid.test(id)),'OWNER_ID')
    }else if(row.eligible===true){
      // 两次挑战也会收到核权，计数本身不代表业务复核已收到正文。
      assert.ok(review&&row.sequence===checked+1,'OWNER_CHECK')
      checked++
    }
    control.write(row)
  }

  /** 校验开发许可、首次真实进度及完整候选的同源性。原生线程摘要只留在内存，用后销毁。 */
  async function proposal(row){
    if(!question){
      assert.ok(typeof row.case==='string'&&/^W17-[0-9a-f]{16}$/.test(row.case),'OWNER_CASE')
      question=row.case
      return
    }
    assert.ok(developer&&row.case===question&&row.attemptId===developer&&!answered,'OWNER_PROPOSAL')
    if(!permit){
      permit=linkage(row.links,'thread')
      assert.ok(equal(row,{case:question,attemptId:developer,links:permit}),'OWNER_CLAIM')
      return
    }
    assert.ok(allowed,'OWNER_PERMISSION')
    if(row.progress){
      // 原管道随后独立核查每个累计字节和完整序号。此处先在交还首帧前拍下本机原预留。
      assert.ok(row.progress.seq===++frames&&frames<=32&&Number.isSafeInteger(row.progress.bytes)&&row.progress.bytes>0)
      if(frames===1)await inspect('proposal',{developer})
      return
    }
    assert.ok(frames>0&&row.answer&&equal(row.links,permit),'OWNER_ANSWER')
    answered=true
  }

  /** 只有核权后、同一复核预留的首个带号正文可触发一次观察。核对完仍须回原服务重验许可，禁止自行确认。 */
  async function read(){
    let row=await control.read()
    if(!review){
      await proposal(row)
      return row
    }
    if(Object.hasOwn(row,'reviewFrame')){
      assert.ok(!links&&checked>0&&equal(row,{reviewFrame:review.attemptId,links:row.links}),'OWNER_ACTIVITY')
      links=linkage(row.links,'session')
      assert.ok(new Set([...Object.values(permit),...Object.values(links)]).size===6,'OWNER_DUPLICATE')
      await inspect('active',{developer,review,links})
      // 只返回观察完成，不返回 eligible、候选或原任务授权。下一帧还须是本次复核的连续核权。
      control.write({observed:review.attemptId})
      row=await control.read()
      assert.ok(equal(row,{check:review.attemptId,sequence:checked+1}),'OWNER_RECHECK')
    }
    if(row.opinion){
      const value=row.opinion
      // 未认证须保留原服务的未启动核实机会；该结果不能通过下方的已复核和归属检查。
      if(!links&&equal(value,{attemptId:review.attemptId,status:'authentication_required'}))return row
      assert.ok(!finished&&links&&value.attemptId===review.attemptId&&equal(links,value.links),'OWNER_OPINION')
      finished=true
    }
    return row
  }

  /** 原服务提交真实复核之后再回查本机回执。缺任一原证、未观察或错误正式收件立即中止。 */
  async function settled(result){
    assert.ok(finished&&answered&&result.review==='reviewed'&&result.settled==='done'&&result.frames===frames,'OWNER_TERMINAL')
    await inspect('reviewed',{developer,review,links})
    return {question,developer,review,links}
  }
  return {write,read,settled}
}

/** 跨进度、业务首帧、结算和冷启逐次比对同一个本地任务及占用。只保留当批内存印记，不向页面回显。 */
export function snapshots(){
  let first,pending,complete
  return (stage,state)=>{
    if(stage==='proposal'){
      assert.ok(!first&&state.attempts.length===1,'OWNER_START')
      first=state
      return
    }
    assert.ok(first&&equal(first.target,state.target)&&first.task===state.task&&
      first.attempts[0]===state.attempts[0]&&state.attempts.length===3,'OWNER_ATTEMPT')
    if(stage==='active'){
      assert.ok(!pending&&state.edition&&!state.receipt,'OWNER_ACTIVE')
      pending=state
      return
    }
    // 二版输入及原三次尝试均不随核销或签收变化，回执仅允许在实际收件后首次出现。
    assert.ok(pending&&pending.edition===state.edition&&equal(pending.attempts,state.attempts)&&state.receipt,'OWNER_STAMP')
    if(stage==='reviewed'){
      assert.ok(!complete,'OWNER_DUPLICATE')
      complete=state
    }else assert.ok(stage==='accepted'&&equal(complete,state),'OWNER_REOPEN')
  }
}

/** 只读本批同一物理库，按原阶段比对归属。已验收二版另取跨范围核验基准，不能用于在途或未决版本。 */
async function sample(ui,work,stage,scope){
  work.guard(ui)
  assert.ok(!lstatSync(join(ui.profile,'meter.jsonl'),{throwIfNoEntry:false}),'OWNER_EXTRA')
  const {baseline,...state}=await ui.app.evaluate(ownershipState,{profile:ui.profile,database:ui.database,stage,readback:stage==='accepted',
    developer:scope.developer,review:scope.review,links:scope.links})
  work.compare(stage,state)
  work.guard(ui)
  return {target:state.target,baseline}
}

/** 回到原项目核验已签收的二版。目标只来自原任务，严禁用同名卡替换。只记录失败行，不持久化异常消息。 */
async function reopenReceipt(ui,target,reselect=true){
  const {page}=ui
  const selected=button(page.getByRole('navigation',{name:'工作空间',exact:true}),'导出服务')
  await selected.waitFor()
  assert.ok(await selected.getAttribute('data-scope-id')===target.scopeId,'OWNER_SCOPE')
  // 两组都必须先确认已自动恢复到原项目，再对照重选是否会把新进入的身份清掉。真实归属用例始终重选。
  await page.locator('nav [data-scope-id="'+target.scopeId+'"].active').waitFor({timeout:10000})
  assert.equal(await selected.isEnabled(),true)
  if(reselect)await selected.click()
  // 首批重启在查看原交付处中止。判别缺卡、缺按钮、版号、交互等问题，保持所有原归属和焦点断言。
  const panel=reviewPanel(page,target)
  await page.locator('.leadTask[data-task-id="'+target.taskId+'"]').waitFor({timeout:12000})
  try{await panel.open(2,'accepted')}
  catch(error){
    const line=/review-window\.mjs:(\d+)/.exec(error.stack??'')?.[1]??'0'
    // 冷启曾在首读出现告警。只分类既有固定提示，禁止记录错误原文、业务正文或任职、路径标识。
    const known=['当前任务或目录已无权查看','本次差异或依据已变化','分工或交付版本已变化','本次决定与原记录不一致',
      '尚未核实本次结果','当前文件或仓库无法用于此次复核','本次内容超过可复核范围','暂时无法读取本机交付记录','交付记录已更新']
    const alerts=await panel.dialog.locator('[role=alert]').allTextContents()
    const reason=alerts.length===1?known.findIndex(text=>alerts[0].startsWith(text))+1:0
    throw Error('OWNER_PANEL_'+line+'_'+reason)
  }
  // 仅核对原结论，不续开已验收版本的任何业务决定。
  await panel.body.getByText('Antigravity 已独立核对列顺序与空房间号用例。',{exact:true}).waitFor()
  await panel.absent('验收此版本','退回修改','提交本版验收','模拟独立复核')
  await panel.body.locator('.deliverySection.small').scrollIntoViewIfNeeded()
  return panel
}

/** 包内入口在普通工作区冷启后的对照。只从空库经本机合成交付，核对原二版可读，不生成正式原生归属证明。 */
export async function previewReceipt({launch,stage,reselect}){
  assert.ok(stage==='stage'&&process.env.BANDI_WIN_ACCEPTANCE==='stage')
  let first,guard
  // 预检沿用真实交付的页面与操作链。输入树只能收到合成协议，额外项目通道或来源混用均拒绝。
  async function open(options){
    assert.ok(!first&&options.mode==='desk'&&options.deskProject===true)
    first=await launch(options)
    guard=bind(first,tmpdir(),false)
    return first
  }
  const result=await exerciseDesk({launch:open,stage})
  assert.equal(result.外发,0)
  const raw=await launch({mode:'desk',runtime:'{}'})
  const watch=watchMainWindow(raw)
  try{
    assert.ok(!raw.project&&!raw.projectDelivery&&raw.build===first.build)
    const ui=await attach(raw,1280)
    guard(ui)
    // 只读当前批次同一库。精确找到唯一封存的二版，不能将入口缺失或已失效当作原交付仍在。
    const target=await ui.app.evaluate(({app},{profile,database})=>{
      const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
      if(app.getPath('userData')!==profile)throw Error('OWNER_SCOPE')
      const db=new DatabaseSync(database,{readOnly:true})
      try{
        const rows=db.prepare("SELECT scope scopeId,taskId,planVersion AS version FROM review_versions WHERE version=2 AND stage='accepted'").all()
        if(rows.length!==1)throw Error('OWNER_REOPEN')
        return rows[0]
      }finally{db.close()}
    },{profile:ui.profile,database:ui.database})
    assert.equal(typeof reselect,'boolean')
    const panel=await reopenReceipt(ui,target,reselect)
    await panel.close()
    guard(ui)
    assert.ok(!raw.errors.length&&!ui.errors.length&&watch.check()===0)
    return {...result,合成二版回查:true,手动重选:reselect}
  }finally{
    watch.end()
    await finishFiles(raw)
    confirmTrialExit(raw.child)
  }
}

/** 冷启只打开已验收原交付。无问答运行环境、无项目管道。两次核原会话和三次拒绝之间，原账和回执不应变化。 */
async function cold(launch,work,scope){
  const raw=await launch({mode:'desk',runtime:'{}'})
  const watch=watchMainWindow(raw)
  try{
    assert.ok(!raw.project&&!raw.projectDelivery&&raw.build===work.build,'OWNER_REOPEN')
    const ui=await attach(raw,1280)
    const before=await sample(ui,work,'accepted',scope)
    const panel=await reopenReceipt(ui,before.target)
    const observed=await checkRead(ui.page,before)
    const path=join(work.output,label+'-1280.png')
    assert.ok(!lstatSync(path,{throwIfNoEntry:false}))
    await reviewShot(ui,work.output,label)
    checkImage(path,1280)
    await panel.close()
    const after=await sample(ui,work,'accepted',scope)
    assert.ok(equal(before,after),'OWNER_READ_CHANGED')
    assert.ok(!raw.errors.length&&!ui.errors.length&&watch.check()===0,'OWNER_WINDOW')
    return {files:ui.files,evidence:{...observed,原账未变:true}}
  }finally{
    watch.end()
    await finishFiles(raw)
    confirmTrialExit(raw.child)
  }
}

/** T13 实装单批入口。沿用原受控双仓逐次许可，冷启只查本机归属。独立旁证不改旧报告、原库或原生能力结论。 */
export async function ownership({launch,control,stage}){
  const parent=tmpdir()
  assert.ok(control&&stage==='installed'&&process.env.BANDI_WIN_ACCEPTANCE===stage&&process.env.BANDI_W20_CANDIDATE==='1')
  // 本批短旁证只可进入主控在仓内 release 新签发的隔离根，不能只凭临时目录名称认定归属。
  assert.ok(dirname(parent)===fileURLToPath(new URL('../release',import.meta.url)),'OWNER_READ_ROOT')
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&realpathSync.native(parent)===parent)
  for(const name of ['workspace-w20.json','.w20-created','T13-read.json'])assert.ok(!lstatSync(join(parent,name),{throwIfNoEntry:false}))
  const work={compare:snapshots()}
  let first,scope
  const pass=observer(control,(stage,packet)=>sample(first,work,stage,packet))

  /** 首次只接受带原生手动通道的独占新工作区。结算回调在交付界面核销之前完成，不追加任何决定。 */
  async function initial(options){
    assert.ok(!first&&options.mode==='desk'&&options.deskProject===true)
    first=await launch(options)
    const {project,root}=first
    try{
      assert.ok(first.projectDelivery&&project&&dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
      work.guard=bind(first,parent,false)
      work.build=first.build
      return {...first,project:{...project,async run(channel,build){
        // 必须复用外层同一连接，不能用另一个控制器的真结果填补缺证。
        assert.ok(channel===pass&&build===work.build)
        const result=await project.run(channel,build)
        scope=await pass.settled(result)
        return result
      }}}
    }catch(error){
      project?.close()
      await finishFiles(first)
      throw error
    }
  }

  const result=await exerciseDesk({launch:initial,control:pass,stage})
  assert.ok(scope&&first&&scope.question,'OWNER_MISSING')
  work.output=join(parent,'evidence-'+scope.question)
  // 原库自首次启动起不得被替换。补充核对新建图目录的物理身份时仍保留最初的目录、库及文件号检查。
  const initialGuard=work.guard,outputGuard=bind(first,work.output,false)
  work.guard=ui=>{initialGuard(ui);outputGuard(ui)}
  // 首个进程已由原驱动确认正常退出，冷启只签发工作区新启动号，不保留原运行环境。
  const {files:截图,evidence}=await cold(launch,work,scope)
  const 归属={开发在途绑定:true,开发候选同源:true,复核正文在途绑定:true,复核候选同源:true,
    本机尝试:3,同库冷启:1,原任务一致:true,原尝试一致:true,原复核回执一致:true,原交付已验收:true,
    冷启新增尝试:0,冷启新增投递:0,新增窗口:0,原生续接:null,原生停止:null}
  safeJson({归属,截图})
  // 六个判断在不同批次可能完全相同，不能仅凭文件名归属。用本次原图和进度绑定，不写出客户端号、题号或资料。
  work.guard(first)
  try{
    const image=createHash('sha256').update(snapshot(join(work.output,label+'-1280.png'),1500000)).digest('hex')
    const context={batch:basename(parent).slice(-8),build:work.build,frames:result.frames,image}
    const data={...evidence,当批摘要:readSeal(context)}
    readProof(data,context)
    work.guard(first)
    writeFileSync(join(parent,'T13-read.json'),safeJson(data),{flag:'wx'})
  }
  catch{throw Error('OWNER_READ_FILE')}
  return {...result,owner:{归属,截图}}
}
