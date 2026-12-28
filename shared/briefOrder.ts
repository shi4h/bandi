import type {BriefBasis,BriefCard,BriefDue,BriefDuration,BriefField,BriefImpact,BriefWait} from './brief'

const waitOrder:Record<BriefWait,number>={user:0,ai:1,external:2,unknown:Infinity}
const levelOrder={blocker:0,important:1,normal:2} as const

/** 明确期限必须带时区。拒绝本机时区推断与解析器自动顺延的无效日期，只返回可比较的毫秒值。 */
export function deadlineTime(due?:BriefDue){
  if(due?.state!=='known')return
  const {at}=due
  if(!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(at))return
  // 先核对记录所在地的日历日，再用原偏移换算，跨时区换日不能误判为无效。
  const day=at.slice(0,10),midnight=Date.parse(day+'T00:00:00Z')
  if(!Number.isFinite(midnight)||new Date(midnight).toISOString().slice(0,10)!==day)return
  const time=Date.parse(at)
  if(Number.isFinite(time))return time
}

/** 仅汇总本项目已授权且尚未完成的事项。项目最近期限单列，不能替换代表事项本身的期限。 */
export function nearestDeadline(items:BriefBasis[],fields:BriefField[]):BriefDue|undefined {
  if(!fields.includes('due'))return
  let nearest:BriefDue|undefined,earliest=Infinity,unknown=false
  for(const {due} of items){
    const time=deadlineTime(due)
    // 无法证明是否设置时保留未知。有明确时间则展示可见部分中最早的一项，不把未知当作逾期。
    if(time===undefined)unknown||=due?.state!=='unset'
    else if(time<earliest){earliest=time;nearest=due}
  }
  return nearest??{state:unknown?'unknown':'unset'}
}

/** 仅用户指定或由用户确认的建议可参与比较，未确认建议和未设置同等处理。 */
function confirmed(impact?:BriefImpact){
  if(impact?.source==='user'||impact?.source==='confirmed')return impact
}

/** 连续等待时长由本次统计快照提供。保留真实零毫秒，拒绝未来起点或损坏的时长。 */
export function elapsed(duration?:BriefDuration){
  if(duration?.state==='waiting'&&Number.isSafeInteger(duration.ms)&&duration.ms>=0)return duration.ms
}

/** 只读本次允许的比较字段。缺值在同级可核实值之后，同样缺失可继续比较下一项，无须伪造事实。 */
function priority(item:BriefBasis|undefined,fields:BriefField[]){
  const keys:number[]=[]
  if(fields.includes('wait'))keys.push(waitOrder[item?.wait??'unknown'])
  if(fields.includes('impact')){
    const impact=confirmed(item?.impact)
    keys.push(impact?levelOrder[impact.level]:Infinity)
  }
  // 固定按期限、时长顺序，用户勾选的先后不影响优先级。等待越久越靠前。
  if(fields.includes('due'))keys.push(deadlineTime(item?.due)??Infinity)
  if(fields.includes('duration')){
    const ms=elapsed(item?.duration)
    keys.push(ms===undefined?Infinity:-ms)
  }
  return keys
}

/** 两端使用相同的字段次序。缺值相同继续看下一级，所有条件相同则保留原次序。 */
function compare(a:number[],b:number[]){
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return a[i]<b[i]?-1:1
  return 0
}

/** 从单项目的有效事项中一次选出完整原项，定位、期限、影响和时长均取自同一条。无事项则不制造定位入口。 */
export function chooseRepresentative<T extends BriefBasis>(items:T[],fields:BriefField[]):T|undefined {
  let best:T|undefined,keys:number[]|undefined
  for(const item of items){
    const candidate=priority(item,fields)
    // 同分不替换先到的记录，不能让待办数、名称或未选字段改变代表。
    if(!keys||compare(candidate,keys)<0){best=item;keys=candidate}
  }
  return best
}

/** 原始项目列表是恢复建议的唯一输入，稳定排序只生成新数组，不重写卡片、授权或调度事实。 */
export function orderCards(cards:BriefCard[],fields:BriefField[]):BriefCard[] {
  const ranked=cards.map(card=>{
    // 授权字段缺项按未知处理。比较向量仍须等长，避免一张卡的截止与另一张卡的影响错位。
    return {card,keys:priority(selectedBasis(card,fields),fields)}
  })
  return ranked.sort((a,b)=>compare(a.keys,b.keys)).map(row=>row.card)
}

/** 过滤本轮未选或未获准的维度，不能用旧卡片字段补足本次缺失的比较依据。 */
function selectedBasis(card:BriefCard,requested:BriefField[]):BriefBasis{
  if(card.state==='unknown'||!card.item)return {}
  const fields=requested.filter(field=>card.fields.includes(field))
  const item=card.item
  return {
    wait:fields.includes('wait')?item.wait:undefined,
    impact:fields.includes('impact')?item.impact:undefined,
    due:fields.includes('due')?item.due:undefined,
    duration:fields.includes('duration')?item.duration:undefined
  }
}

/** 按本次可见范围号只交换相邻两行。已被移除、位于边界或无效方向时保持原数组，不跨查看保存位置。 */
export function moveCard(cards:BriefCard[],scopeId:string,direction:-1|1):BriefCard[] {
  const index=cards.findIndex(card=>card.scopeId===scopeId)
  const next=index+direction
  if(index<0||!cards[next]||(direction!==-1&&direction!==1))return cards
  const result=cards.slice()
  result[index]=cards[next]
  result[next]=cards[index]
  return result
}

/** 按比较优先级解释本卡可用的规则。只读已选字段，不把项目统计、其他任务或内部定位标识带入说明。 */
export function explainOrder(card:BriefCard,fields:BriefField[]):string {
  const item=selectedBasis(card,fields)
  const keys=priority(item,fields)
  if(!keys.length)return '未选排序字段，按项目原序显示。'
  // 只剩建议时要明确解释它为何不产生顺序，避免用户误以为已自动采纳。
  const suggested=item.impact?.source==='suggested'
  if(keys.every(key=>key===Infinity))
    return (suggested?'建议不参与排序':'缺少可比依据')+'，同等条件按原序。'
  // 行内已有字段值，说明只列实际使用的规则，不重复时间或等级。
  const reasons:string[]=[]
  // 原先每一行都写“等我优先”，会让在途和外部项目看似也在等用户。逐项解释所在分组。
  if(item.wait==='user')reasons.push('等我优先')
  if(item.wait==='ai')reasons.push('执行中排在等我之后')
  if(item.wait==='external')reasons.push('外部等待排在执行中之后')
  if(confirmed(item.impact))reasons.push('按已确认影响')
  if(suggested)reasons.push('建议不参与排序')
  // 与排序共用时间校验，不能让无法核实的时间进入说明。
  if(deadlineTime(item.due)!==undefined)reasons.push('截止从早到晚')
  if(elapsed(item.duration)!==undefined)reasons.push('等待从长到短')
  return reasons.join(' · ')
}
