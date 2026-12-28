import type {BriefAnswer,BriefCard,BriefField,BriefProof} from '../shared/brief'
import type {BriefCommand} from '../shared/briefCommand'

/** 只传服务签发的查看号、范围与印记，不能把卡片上的其他字段或其他项目送给原任务。 */
export function proofOf({viewId,scopeId,stamp}:BriefCard):BriefProof {
  return {viewId,scopeId,stamp}
}

/** 一次只发一项结构化指令。回执必须属于原请求，断线时不得沿用先前的查看权。 */
export async function requestBrief(command:BriefCommand):Promise<BriefAnswer> {
  const requestId=crypto.randomUUID()
  const reply=await window.organization?.({op:'brief',command,requestId})
  if (reply?.requestId!==requestId||reply.error||!reply.brief) throw Error(reply?.error??'OFFLINE')
  return reply.brief
}

/** 仅用于本次窗口的并行查询。切换选项先取消本地资格，迟到的开始回执仍须把原服务端查看号释放。 */
export class BriefReader {
  private active=true
  private viewId?:string

  /** 请求入口由窗口提供，测试可在本机推迟真实回执。不得借延迟自动补发授权或重试写操作。 */
  constructor(private request:typeof requestBrief=requestBrief) {}

  /** 关闭不阻塞切换。只释放本次查看，不向新一轮的入口发送旧选择或跨项目卡片。 */
  close() {
    this.active=false
    if (this.viewId) {
      void this.request({kind:'end',viewId:this.viewId}).catch(()=>{})
      this.viewId=undefined
    }
  }

  /** 字段、查看标识和原项目同时相符才允许展示。复核只核对仍在授权列表中的项目。 */
  async verify(cards:BriefCard[]) {
    if (!this.active||!this.viewId) return false
    const valid=await Promise.all(cards.map(async card=>card.viewId===this.viewId&&
      (await this.request({kind:'verify',proof:proofOf(card)})).valid))
    return this.active&&valid.every(Boolean)
  }

  /** 主进程只按编号分别查询，浏览顺序取本地原项目列表。任一项目旧结果都不能拼入新快照。 */
  async read(scopes:string[],fields:BriefField[]) {
    const {viewId}=await this.request({kind:'begin',scopes,fields})
    if (!viewId) throw Error('OFFLINE')
    this.viewId=viewId
    if (!this.active) {this.close();return}
    const cards=await Promise.all(scopes.map(async scopeId=>{
      const {card}=await this.request({kind:'read',viewId,scopeId})
      // 即使返回了合法卡片，只要属于另一查看或缺少本次选择，就不纳入本机构建的结果。
      if (!card||card.viewId!==viewId||card.scopeId!==scopeId||card.fields.length!==fields.length||
        !fields.every(field=>card.fields.includes(field))) throw Error('REVISION_CONFLICT')
      return card
    }))
    if (await this.verify(cards)) return cards
  }
}
