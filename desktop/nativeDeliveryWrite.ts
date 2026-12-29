import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {DeliveryTest} from '../shared/nativeDelivery'
import {readCheckoutTextSync} from './checkoutFiles'
import {digest} from './checkoutGitScope'
import {deliveryAttempt,developmentInput,type DeliveryRun} from './nativeDeliveryIntent'
import {latestDelivery,saveDelivery,type Edition} from './nativeDeliveryRecords'
import {deliveryCurrent,deliveryGit,deliveryInventory} from './nativeDeliverySource'
import {prepareDeliveryCheck,runDeliveryCheck} from './nativeDeliveryCheck'
import {safeText} from './nativeReviewEvidence'
import {scanDirectory} from './projectIndex'
import {checkSource} from './queueSource'
import {bindNativeWrite,type NativeWriteRequest} from './providers/nativeApproval'
import type {NativeFilePatch} from './providers/nativeFileApproval'
import {projectTurn} from './providers/projectAgent'

const now=()=>new Date().toISOString()
type Selection=ReturnType<typeof developmentInput>

/** 操作有效期同时取墙钟和单调时钟。失联或一次漂移后永久失效，原物理文件恢复也不能复用旧申请。 */
export function liveApproval(check:()=>void) {
  const start=Date.now(),tick=performance.now()
  let valid=true
  return ()=>{
    if(!valid)return false
    try {
      check()
      const elapsed=Date.now()-start
      valid=elapsed>=0&&elapsed<300000&&performance.now()-tick<300000
    } catch {valid=false}
    return valid
  }
}

/** 开发者的说明只是文字回报。超过正文限制、含路径或凭据的内容不进入交付历史，更不能替代真实测试。 */
function explanation(text:string) {
  try {
    if(text.trim()&&text.length<=8000) {
      safeText(text)
      return text
    }
  } catch { /* 此处仅隐藏不适合转交的原文，实际写入与测试证据仍按原件单独核验。 */ }
  return '开发回报未收录，请回到原步骤核对。'
}

/** 一次实际开发尝试只受理一次原位修改。独立审核和本地测试都绑定这一份写后证据，禁止串用其他任务的许可。 */
export class NativeDeliveryWriter {
  private readonly selection:Selection
  private edition?:Edition
  private seal?:string
  private requested=false

  /** input 由既有原生队列的单次领取产生。核对目录和待处理意见后才允许模型收到与预览一致的完整提示。 */
  constructor(private db:DatabaseSync,private input:DeliveryRun) {
    this.selection=developmentInput(db,input)
    if(this.selection.prompt!==input.run.prompt)throw Error('SOURCE_CHANGED')
  }

  /** 封存号把每次状态改变限制在原尝试。任何已获准操作缺少结果都只可待核实，不能从终端文字猜测成功。 */
  private save() {
    if(!this.edition)throw Error('REVISION_CONFLICT')
    this.seal=saveDelivery(this.db,this.edition,this.seal)
  }

  /** 显式判断写前、写后原件。程序身份、用户决定、有效目录和其他项目文件必须始终对应原授权。 */
  private current(edition:Edition) {
    const {root}=this.input
    deliveryAttempt(this.db,this.input)
    if(edition.nextStamp) {
      if(!deliveryCurrent(root,edition))throw Error('SOURCE_CHANGED')
      return
    }
    // approved 与实际文件落盘之间存在间隙，未收到完成事件前不能把任意外部改动认成本次补丁。
    const file=readCheckoutTextSync(root.path,edition.path)
    if(file.version!==edition.priorStamp||file.text!==edition.priorText||
      deliveryGit(root).git!==edition.git||deliveryInventory(root,edition.path)!==edition.inventory)throw Error('SOURCE_CHANGED')
  }

  /** 只给页面已展示的原件签发真实修改请求。补丁或目录失效、同回合二次申请都必须由用户重新核对分工。 */
  private prepare(itemId:string,patch:NativeFilePatch):NativeWriteRequest {
    const {source,root,attemptId}=this.input
    if(this.requested||!this.selection.files.some(file=>file.path===patch.path&&file.text===patch.before)||
      patch.after.length>12000||patch.after===patch.before)throw Error('SCOPE_DENIED')
    this.requested=true
    deliveryAttempt(this.db,this.input)
    // 客户端思考期间若有旁支改动，不能把新清单当成原授权的基线。仅在写前重验原档案。
    checkSource(this.db,source,true)
    const {target,head,git,issues,reviewer,owner}=this.selection
    const previous=latestDelivery(this.db,target.scopeId,target.taskId)?.edition
    if(previous&&previous.target.version>=target.version)throw Error('REVISION_CONFLICT')
    const prior=readCheckoutTextSync(root.path,patch.path)
    const edition:Edition={target,developer:source.step!,reviewer,reviewRequired:!!reviewer,itemId,
      rootId:root.identity,path:patch.path,priorText:patch.before,nextText:patch.after,priorStamp:prior.version,git,
      inventory:deliveryInventory(root,patch.path),view:{id:randomUUID(),version:target.version,number:(previous?.view.number??0)+1,
        owner,writer:source.executor,createdAt:now(),stage:'writing',attemptId,rootName:root.name,head,issues,reviewRequired:!!reviewer,
        patch:'修改 '+patch.path+'\n'+patch.diff,before:digest(patch.before),after:digest(patch.after)}}
    // 手动确认与写回分开记载，原始文件全文只存服务端。展示的差异不能从缩略的操作步骤反推。
    const {view}=edition,current=liveApproval(()=>this.current(edition))
    if(!current())throw Error('SOURCE_CHANGED')
    this.edition=edition
    this.save()
    return {detail:source.executor+' · '+source.title+' · 分工 v'+target.version+'\n目录 '+root.path+
      '\n基线 '+head+'\n原件 SHA-256 '+view.before+'\n'+view.patch,current,
      decide:allowed=>{
        if(allowed&&current())view.approvedAt=now()
        else {
          view.stage='rejected'
          view.decidedAt=now()
          view.reason=current()?'未许可写入，本次不执行。':'申请已失效，本次不执行。'
        }
        this.save()
        if(allowed&&!view.approvedAt)throw Error('SOURCE_CHANGED')
      },complete:success=>this.complete(edition,success)}
  }

  /** 对客户端发来的“完成”再做整份文件读回。只验工具状态会遗漏实际字节与已展示差异不符的问题。 */
  private complete(edition:Edition,success:boolean) {
    const {root}=this.input
    if(!success||!edition.view.approvedAt||edition.view.writtenAt)throw Error('OUTCOME_UNKNOWN')
    deliveryAttempt(this.db,this.input)
    const actual=readCheckoutTextSync(root.path,edition.path)
    if(actual.text!==edition.nextText||actual.version===edition.priorStamp)throw Error('OUTCOME_UNKNOWN')
    // 写后索引只解释本任务的已批准变化。复核或验收仍需检查这份后态、同级文件、原分支与任职。
    edition.nextStamp=actual.version
    edition.catalog=scanDirectory(root).version
    this.current(edition)
    edition.view.writtenAt=now()
    edition.view.stage='testing'
    this.save()
  }

  /** 请求本人核对完整命令、参数、标准输入及执行范围。拒测只停止本次交接，保留已写入原件和独立撤销路径。 */
  private async test(edition:Edition) {
    const {root,question,run}=this.input
    this.current(edition)
    const request={path:edition.path,text:edition.nextText,root:root.path,question:question+'\n'+this.selection.feedback}
    const check=prepareDeliveryCheck(request)
    const record:DeliveryTest={command:check.command,input:check.input,description:check.description,status:'waiting',requestedAt:now()}
    edition.view.checks=record
    this.save()
    const current=liveApproval(()=>{
      this.current(edition)
      if(prepareDeliveryCheck(request).identity!==check.identity)throw Error('SOURCE_CHANGED')
    })
    const detail=check.description+'\n原件 '+edition.path+'\nSHA-256 '+edition.view.after+'\n'+check.command+
      '\n标准输入全文\n'+check.input
    const answer=await run.ask({title:'允许执行此命令？',detail,options:['拒绝','允许一次']},current)
    record.decidedAt=now()
    if(answer!=='允许一次'||!current()) {
      record.status=current()?'refused':'expired'
      edition.view.stage='rejected'
      edition.view.reason='测试未获有效许可。已保留原修改，未启动测试。'
      this.save()
      throw Error(edition.view.reason)
    }
    // 先登记许可，再运行独立子进程。进程失联不重放，也不把已授权算成已测试。
    record.status='allowed'
    this.save()
    await runDeliveryCheck(request,check,record,run.signal)
    record.finishedAt=now()
    this.current(edition)
    const passed=edition.view.checks?.status as DeliveryTest['status']
    edition.view.stage=passed==='passed'?(edition.reviewRequired?'reviewing':'ready'):'rejected'
    if(passed!=='passed')edition.view.reason='测试没有通过，已保留本次修改。'
    this.save()
    run.step({id:'test-'+edition.view.id,title:record.description,state:passed==='passed'?'done':'failed',detail:record.output})
    if(passed!=='passed')throw Error(edition.view.reason)
  }

  /** 调用既有 app-server 适配器。只有本轮开发使用补丁专用约束，客户端的通用命令入口不会得到许可。 */
  async execute(turn=projectTurn) {
    const {run}=this.input
    let answer=''
    const record=run.text
    run.patchOnly=true
    run.text=value=>{answer=value;record(value)}
    bindNativeWrite(run,(item,patch)=>this.prepare(item,patch))
    try {
      await turn(run)
      const edition=this.edition
      if(!edition)throw Error('没有收到可核对的单文件原位修改，请检查需求、文件及分工。')
      if(edition.view.stage==='rejected')throw Error(edition.view.reason)
      if(!edition.view.writtenAt)throw Error('OUTCOME_UNKNOWN')
      edition.view.explanation=explanation(answer)
      await this.test(edition)
    } catch(error) {
      this.interrupted()
      throw error
    } finally {run.text=record}
  }

  /** 只有已经授权且缺乏写入或命令回执才判未知。写后测试准备失败要如实展示已改动范围和未测事实。 */
  private interrupted() {
    const edition=this.edition
    if(!edition||!['writing','testing'].includes(edition.view.stage))return
    const {view}=edition
    const uncertain=view.approvedAt&&!view.writtenAt||view.checks?.status==='allowed'
    view.stage=uncertain?'unknown':'rejected'
    view.reason=uncertain?'实际操作回执不完整，请先核对原件，禁止自动重试。':
      view.writtenAt?'已保留本次修改，未能完成测试。':'未完成写入核对。'
    if(view.checks?.status==='allowed')view.checks.status='unknown'
    this.save()
    if(uncertain)throw Error('OUTCOME_UNKNOWN')
  }
}
