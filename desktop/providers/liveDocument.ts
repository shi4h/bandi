import type {Records} from '../records'
import {LiveCodex} from './liveCodex'
import {ProviderInstances} from './registry'
import {independentDocument} from './documentChannel'

// 原验收入口仍可按既有接口使用文档核验。普通本机工作台直接引用 documentChannel，不把中转实现装入服务。
export {NativeDocument,documentKey,documentDeadline,executeDocument,checkDocumentSource,type DocumentTarget} from './documentChannel'

/** 独立短时文档能力只挂在选定工作区。启动、重开和查看均不发题，验证请求仍受原生四证与守卫限制。 */
export class LiveDocument {
  readonly quick={goal:'整理带出处的周报',criteria:'引用全部选中片段，列出冲突和需要谁确认的事项。'}
  private instances=new ProviderInstances()
  private host:LiveCodex

  /** records 只允许从本次服务的原连接读个人任职。测试可以提供本机封闭管道，不接受外部报告。 */
  constructor(private records:Records,connect?:ConstructorParameters<typeof LiveCodex>[2]) {
    this.host=new LiveCodex(records,this.instances,connect)
  }

  /** 只有用户显式要求才验证，单纯读取状态不延长有效期。 */
  status(verify=false) {return this.host.status(verify)}

  /** 新核对取得独立内存凭据，序列化后的旧方案仅供比对，不可充当新凭据。 */
  target(scopeId:string) {
    if(this.records.identity().scopeId!==scopeId)throw Error('SCOPE_DENIED')
    return independentDocument(this.records,this.host,this.instances)
  }

  /** 服务失联立即撤销所有内存会话。保留未知占用交给原任务核对。 */
  close(){this.instances.close()}
}
