import {z} from 'zod'

// 只归并本地服务已确认归属的只读问答结果。客户端原始消息及操作请求不属于此契约。
const id=z.string().refine(value=>value.trim().length>0)
const owner={requestId:id,scopeId:id,chatId:id,attemptId:id}
const seq=z.int().positive()
const terminal=z.enum(['completed','failed','stopped'])
const packet=z.discriminatedUnion('kind',[
  z.strictObject({...owner,kind:z.literal('delta'),seq,text:z.string()}),
  z.strictObject({...owner,kind:z.literal('finished'),seq,state:terminal,reason:z.string().optional()}),
  z.strictObject({...owner,kind:z.literal('unknown'),seq}),
  z.strictObject({...owner,kind:z.literal('snapshot'),seq,text:z.string(),
    state:z.union([terminal,z.literal('running'),z.literal('unknown')]),reason:z.string().optional()}),
  // 视图失联是本机观察结果，不占用服务端的事件序号。
  z.strictObject({...owner,kind:z.literal('offline')})
])

export type AttemptEvent=z.infer<typeof packet>
type Owner=Pick<AttemptEvent,keyof typeof owner>
export type AttemptView=Readonly<Owner & {
  seq:number
  text:string
  state:'running'|'unknown'|z.infer<typeof terminal>
  requiredSeq?:number
  reason?:string
}>

/** 以服务已登记且已授权的尝试标识建立空视图。零表示尚未接收事件，不创建或重发尝试。 */
export function observeAttempt(identity:Owner):AttemptView {
  const {requestId,scopeId,chatId,attemptId}=z.object(owner).parse(identity)
  return {requestId,scopeId,chatId,attemptId,seq:0,text:'',state:'running'}
}

/** 保留最近连续正文和缺口上界。断线期间更早的回包不能提前解除待核实状态。 */
function pending(view:AttemptView,minimum:number):AttemptView {
  if (view.requiredSeq!==undefined && view.requiredSeq>=minimum) return view
  return {...view,state:'unknown',requiredSeq:minimum}
}

/** 接受同一尝试的完整快照或连续终态，失败保留片段。冲突正文或空答复不能标为完成。 */
function reconcile(view:AttemptView,event:Extract<AttemptEvent,{kind:'snapshot'|'finished'}>):AttemptView {
  const {seq,state,reason}=event
  const text=event.kind==='snapshot'?event.text:view.text
  if (seq<(view.requiredSeq??0)) return view
  if (!text.startsWith(view.text) || (state==='completed' && !text.trim())) return pending(view,seq)
  // 快照已涵盖所需区间，后续事件从该序号继续。待核实状态仍需更新的权威证据。
  const next:AttemptView={...view,seq,text,state,requiredSeq:undefined}
  if (state==='unknown') return pending(next,seq+1)
  if (state==='failed') return {...next,reason:reason?.trim()||'问答失败，已保留收到的内容'}
  return next
}

/** 按原请求、范围、聊天和尝试归并服务事件。返回原对象表示忽略，requiredSeq 仅用于查询本地快照。 */
export function mergeEvent(view:AttemptView,raw:unknown):AttemptView {
  if (view.state!=='running' && view.state!=='unknown') return view
  const parsed=packet.safeParse(raw)
  if (!parsed.success) return view
  const event=parsed.data
  // 不用当前窗口的聊天推断事件目的地，未知尝试和他域事件不能改变本视图。
  if (event.scopeId!==view.scopeId || event.chatId!==view.chatId ||
      event.attemptId!==view.attemptId || event.requestId!==view.requestId) return view
  if (event.kind==='offline') return pending(view,view.seq+1)
  if (event.seq<=view.seq) return view
  // 发现缺口后暂停增量，直至取得覆盖最高已见序号的快照，禁止拼接不完整的成功答复。
  if (event.kind==='snapshot') return reconcile(view,event)
  if (view.state==='unknown' || event.seq!==view.seq+1) return pending(view,event.seq)
  if (event.kind==='finished') return reconcile(view,event)
  if (event.kind==='unknown') return pending({...view,seq:event.seq},event.seq+1)
  return {...view,seq:event.seq,text:view.text+event.text}
}
