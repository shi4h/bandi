import type {InboxCommand,InboxFilter,InboxItem,InboxRef,InboxView} from '../shared/inbox'
import type {InboxSource} from './inboxSource'
import {fingerprint} from './queueRecords'

export type Entry={item:InboxItem,source:InboxSource}
type List=Extract<InboxCommand,{kind:'list'}>
type Next=Extract<InboxCommand,{kind:'next'}>

/** 只给已有可见卡片的定位号。普通聊天没有跨范围标记，绝不把答复、审批或导出凭据当作可见性依据。 */
function anchor({target,displayRevision,version}:InboxSource):InboxItem['anchor'] {
  if (target.page==='plan') return {kind:'plan',id:target.draftId,revision:displayRevision}
  if (target.page==='queue') return {kind:'queue',id:target.itemId,revision:displayRevision}
  if (target.page==='work') return {kind:'work',id:target.stepId,revision:version}
}

/** 摘要字段白名单独立于原表。只让用户知道原因和计量进度，定位时再由服务端取出真实的原对象。 */
function project(source:InboxSource):InboxItem {
  const {scopeId,scopeName,botId,botName,title,reason,kind,group,at,version,progress}=source
  // 稳定键跨入口去重，有效性印记识别同一请求的新修订。新提醒和新窗口不会创造第二个决定。
  const key=fingerprint([scopeId,source.target.page,source.decision])
  const stamp=fingerprint([key,source.revision,kind,version,source.target])
  return {key,stamp,scopeId,scopeName,botId,botName,title,reason,kind,group,at,version,progress,anchor:anchor(source)}
}

/** 只用可靠时间排序，缺时间的保留查询次序。未决定工作先到先看，已经交付的成果从最近一份开始。 */
function compare(a:Entry,b:Entry) {
  const x=a.item,y=b.item
  if (x.group!==y.group) return x.group.localeCompare(y.group)
  const left=Date.parse(x.at),right=Date.parse(y.at)
  if (!Number.isFinite(left)||!Number.isFinite(right)) return Number(!Number.isFinite(left))-Number(!Number.isFinite(right))
  return x.group==='recent'?right-left:left-right
}

/** 相同决定在工作卡与补充记录中只留一行。独立请求即使任务名、Bot 和时间相同也不合并。 */
export function combine(sources:InboxSource[]) {
  const active=new Map<string,Entry>()
  for (const source of sources) {
    const item=project(source)
    if (!active.has(item.key)) active.set(item.key,{source,item})
  }
  return [...active.values()].sort(compare)
}

/** 筛选使用服务下发的稳定范围和 Bot 标识，不以可能重名的显示文本匹配。 */
function matches(item:InboxItem,f:InboxFilter) {
  return (!f.scopeId||item.scopeId===f.scopeId)&&(!f.botId||item.botId===f.botId)&&(!f.kind||item.kind===f.kind)
}

/** 用户点击时仅在当前有效的待办中向后寻找。上次查看的条目已移除时从第一条仍有效的记录开始。 */
export function nextItem(entries:Entry[],command:Next) {
  const list=entries.filter(({item})=>item.group==='pending'&&matches(item,command.filter??{}))
  const index=list.findIndex(e=>e.item.key===command.after?.key&&e.item.stamp===command.after.stamp)
  if (index<0) return list[0]
  // 本次打开不等于处理。还剩一项时允许用户主动回到它，不能暗中把它从计数中扣除。
  return list[index+1]??list[0]
}

/** 每份游标绑定筛选、当前结果顺序和页尾。中途插入、撤权或替换记录时要求重读，不拼接两份快照。 */
function page(rows:InboxItem[],query:List) {
  const context=fingerprint([query.filter??{},rows.map(row=>row.stamp)])
  const cursorOf=(row:InboxRef)=>fingerprint([context,row.key])
  const start=query.cursor?rows.findIndex(row=>cursorOf(row)===query.cursor)+1:0
  if (query.cursor&&!start) throw Error('REVISION_CONFLICT')
  const items=rows.slice(start,start+(query.limit??32))
  const cursor=start+items.length<rows.length?cursorOf(items.at(-1)!):undefined
  return {items,total:rows.length,cursor}
}

/** 侧栏数字统计所有待决定项，页签按范围和成员筛选计数。提醒、运行和成果不增加侧栏待办数。 */
export function listItems(entries:Entry[],query:List):Omit<InboxView,'notices'|'history'|'sequence'> {
  const filter=query.filter??{}
  const counts={pending:0,running:0,recent:0}
  const scopes=new Map<string,string>(),bots=new Map<string,string>()
  const rows:InboxItem[]=[]
  let pending=0
  for (const {item} of entries) {
    if (item.group==='pending') pending++
    // 筛选候选取自当前可见事项，已失权的范围或成员不得保留显示名称。
    scopes.set(item.scopeId,item.scopeName)
    if (item.botId&&item.botName) bots.set(item.botId,item.botName)
    if (!matches(item,filter)) continue
    counts[item.group]++
    if (!filter.group||filter.group===item.group) rows.push(item)
  }
  // 个人待办确实为零才在空态附最近一次交付。筛掉其他范围不等于全部处理完，不得带出别处的成果摘要。
  const empty=filter.group==='pending'&&!pending&&!filter.scopeId&&!filter.botId&&!filter.kind
  const latest=empty?entries.find(row=>row.item.group==='recent')?.item:undefined
  return {...page(rows,query),pending,counts,latest,scopes:[...scopes].map(([id,name])=>({id,name})),
    bots:[...bots].map(([id,name])=>({id,name}))}
}
