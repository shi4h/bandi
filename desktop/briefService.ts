import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {BriefAnswer,BriefField,BriefProof} from '../shared/brief'
import type {BriefCommand} from '../shared/briefCommand'
import type {InboxRef} from '../shared/inbox'
import type {InboxService} from './inboxService'
import {projectBrief} from './briefProjection'
import {recordMark} from './briefRecords'
import {atomic,fingerprint} from './queueRecords'

type View={viewId:string,at:string,fields:BriefField[],scopes:Map<string,string|null>}
type Change=Extract<BriefCommand,{kind:'impact'}>

/** 同一决定沿用总览去重键，引用印记只在本次查看有效。省略查看凭据时不能把旧卡当总览原件打开。 */
function scopedRef({scopeId,viewId,stamp}:BriefProof,ref:InboxRef):InboxRef {
  return {key:ref.key,stamp:fingerprint(['brief',scopeId,viewId,stamp,ref.stamp])}
}

/** 读取或复核使用一次短快照。窗口交互不持锁，只有原任务的明确修改才由调用方开启写事务。 */
function reading<T>(db:DatabaseSync,read:()=>T):T {
  if (db.isTransaction) return read()
  db.exec('BEGIN')
  try {return read()}
  finally {db.exec('ROLLBACK')}
}

/** 本机主窗一次只持有一份显式选择。服务保留印记，不缓存卡片、项目内容或跨项目授权历史。 */
export class BriefService {
  private current?:View

  /** 与原待办共用同一连接和受控定位入口。副窗、普通应用和 Bot 均不创建该服务。 */
  constructor(private db:DatabaseSync,private inbox:InboxService) {}

  /** 主窗重新装载时丢弃上一个页面持有的查看号，避免旧引用越过重连边界。 */
  reset() {this.current=undefined}

  /** 先核实这次选择，未选或已撤销的项目连业务表都不能查询。签发过的项目只能复核，刷新须换新查看号。 */
  private grant(scopeId:string,viewId:string) {
    const view=this.current
    if (!view||view.viewId!==viewId||!view.scopes.has(scopeId)) throw Error('SCOPE_DENIED')
    return view
  }

  /** 按第一次的统计时间重算原项目。资格和事实一旦变化即注销旧引用，恢复相同配置也不能使旧卡复活。 */
  private verify(proof:BriefProof,ref?:InboxRef) {
    const {scopeId,viewId,stamp}=proof
    const view=this.grant(scopeId,viewId)
    if (view.scopes.get(scopeId)!==stamp) throw Error('REVISION_CONFLICT')
    const result=projectBrief(this.db,{scopeId,viewId,at:view.at,fields:view.fields})
    if (result.card.stamp!==stamp) {
      view.scopes.delete(scopeId)
      throw Error('REVISION_CONFLICT')
    }
    // 用户可以进入所选项目，也可以精确定位本轮的代表事项。其他项目、其他版本和旁支引用均不可替换。
    const origin=result.card.item?.ref
    if (ref&&(!origin||ref.key!==origin.key||ref.stamp!==scopedRef(proof,origin).stamp)) throw Error('SCOPE_DENIED')
    return result
  }

  /** 从简报进入项目之前再次核对项目及原引用。只有通过复核的受控引用才能在服务内换回总览原件。 */
  checkVisit(scopeId:string,proof:BriefProof,ref?:InboxRef) {
    if (scopeId!==proof.scopeId) throw Error('SCOPE_DENIED')
    const {card}=reading(this.db,()=>this.verify(proof,ref))
    if (card.state==='unknown') throw Error('REVISION_CONFLICT')
    return ref?card.item!.ref:undefined
  }

  /** 原任务当版、项目内编号、原决定和字段授权同时相符才追加影响。只接受用户这一次明确选中的等级。 */
  private change(input:Change):BriefAnswer {
    const {proof,ref,task,level}=input
    return atomic(this.db,()=>{
      const {card,key}=this.verify(proof,ref)
      const original=card.item?.task
      if (!key||!original||original.number!==task.number||original.version!==task.version) throw Error('SCOPE_DENIED')
      // 接受建议与自主指定分别留证。两者均不改方案、审批、依赖、队列和记忆。
      const prior=card.item?.impact
      const source=prior?.source==='suggested'&&prior.level===level?'confirmed':'user'
      recordMark(this.db,key,{field:'impact',source,value:level})
      return {valid:true}
    })
  }

  /** 开始仅分配查看号。每个项目独立读取，复核和定位也只核对原项目，绝不触发全量待办查询。 */
  handle(command:BriefCommand):BriefAnswer {
    if (command.kind==='begin') {
      const viewId=randomUUID()
      this.current={viewId,at:new Date().toISOString(),fields:[...command.fields],
        scopes:new Map(command.scopes.map(scope=>[scope,null]))}
      return {viewId}
    }
    if (command.kind==='end') {
      // 迟到的关闭只能撤销它所属的查看，不能使新选择失效。
      if (command.viewId===this.current?.viewId) this.current=undefined
      return {valid:true}
    }
    if (command.kind==='read'||command.kind==='revoke') {
      const {scopeId,viewId}=command
      const view=this.grant(scopeId,viewId)
      if (command.kind==='revoke') return {valid:view.scopes.delete(scopeId)}
      if (view.scopes.get(scopeId)!==null) throw Error('REVISION_CONFLICT')
      // 服务只记有效性印记；跨项目排序由工作台在用户界面完成。
      const {card}=reading(this.db,()=>projectBrief(this.db,{scopeId,viewId,at:view.at,fields:view.fields}))
      view.scopes.set(scopeId,card.stamp)
      // 旧实现原样交出总览印记，去掉 proof 也可进原步骤。仅用于显示的引用不具备独立打开权限。
      if (card.item) card.item.ref=scopedRef(card,card.item.ref)
      return {card}
    }
    if (command.kind==='impact') return this.change(command)
    return reading(this.db,()=>{
      const {proof}=command
      if (command.kind==='verify') {
        this.verify(proof)
        return {valid:true}
      }
      // 复用总览的单项目定位入口，不给代表项生成新的审批、调度或验收凭据。
      const {ref}=command
      const {card}=this.verify(proof,ref)
      const {scopeId}=proof
      const target=this.inbox.destination(scopeId,card.item!.ref)
      // 总览还能定位个人对话和资料。简报只接受原项目的三类目标，防止通用定位扩展后误入个人场景。
      if (target.page==='chat'||target.page==='personal') throw Error('SCOPE_DENIED')
      return {jump:{proof,item:{scopeId,...ref},target}}
    })
  }
}
