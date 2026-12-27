import type {InboxAnswer,InboxCommand,InboxLocation,InboxNotice,InboxRef} from '../shared/inbox'
import type {Records} from './records'
import type {InboxSource} from './inboxSource'
import {personalDetail,personalOutcome,personalSources} from './inboxPersonal'
import {projectOutcome,projectSources} from './inboxProjects'
import {combine,listItems,nextItem,type Entry} from './inboxList'
import {fingerprint} from './queueRecords'

/** 引用只留原身份和有效性依据。过期后按原对象回查，不能用缓存重现已经撤权的正文、标题或范围名。 */
function reference(source:InboxSource):InboxSource {
  const {scopeId,botId,decision,revision,target,group,kind,version}=source
  return {scopeId,botId,decision,revision,target,group,kind,version,title:'',reason:'',at:'',scopeName:''}
}

/** 定位于本人可见的一项，点击只读。问答与文档在原个人范围再次核对指定版本，项目端仍须走原步骤入口。 */
function locate(records:Records,entry:Entry):InboxLocation {
  const {item,source}=entry
  const {target}=source
  if (target.page==='chat'||target.page==='personal') {
    const detail=personalDetail(records,source)
    if (!detail) return {state:'denied',reason:'无法核实原记录或查看权限，请返回总览。'}
    return {state:'live',item,target,detail}
  }
  return {state:'live',item,target}
}

/** 本机服务在窗口重载期间保留通知位置。全部业务决定仍从原表读取，不单独保存第二份待办状态。 */
export class InboxService {
  private current=new Map<string,InboxSource>()
  private prior=new Map<string,InboxSource>()
  private read=new Set<string>()
  private notices:InboxNotice[]=[]
  private sequence=0
  private revision=''

  /** 仅使用服务创建的本轮新库。通知只跟随本机用户的主窗口，不能共享给任一 Bot。 */
  constructor(private records:Records) {}

  /** 从当前项目的原业务记录重算一次目标，防止定位后、打开前他窗改版。不能仅按草案号打开新修订。 */
  destination(scopeId:string,ref:InboxRef) {
    const entries=combine(projectSources(this.records.db,scopeId))
    const match=entries.find(row=>row.item.key===ref.key&&row.item.stamp===ref.stamp)
    if (!match) throw Error('REVISION_CONFLICT')
    return match.source.target
  }

  /** 根据全部有效项补齐提醒。重复读取与窗口重开只更新展示，原决定没有变化时不再追加提醒。 */
  private observe(entries:Entry[]) {
    const active=new Map<string,InboxSource>()
    const pending:InboxNotice[]=[]
    for (const {item,source} of entries) {
      active.set(item.stamp,reference(source))
      if (item.group==='pending'&&!this.current.has(item.stamp))
        pending.push({key:item.key,stamp:item.stamp,kind:item.kind})
    }
    // 保留有限的历史核对线索，已结束的记录不再参与计数。过旧的引用只能提示过期。
    for (const [stamp,source] of this.current) {
      if (!active.has(stamp)) this.prior.set(stamp,source)
    }
    while (this.prior.size>256) this.prior.delete(this.prior.keys().next().value!)
    // 同一状态短暂离开再回到列表也只能提示一次。已读不代表已答复，不改变队列或原任务。
    const recent=new Map<string,InboxNotice>()
    for (const note of [...pending,...this.notices]) recent.set(note.stamp,note)
    this.notices=[...recent.values()].slice(0,32)
    for (const stamp of this.read) if (!active.has(stamp)&&!this.prior.has(stamp)) this.read.delete(stamp)
    // 读序号按可见事实而非提醒频次递增，分页或另一个窗口的重复刷新不能伪造进度。
    this.current=active
    const revision=fingerprint(entries.map(entry=>entry.item))
    if (this.revision!==revision) {this.revision=revision;this.sequence++}
  }

  /** 只在同一原决定仍有确切结论且权限未失效时展示只读结果，其余情况一律不签发行动目标。 */
  private history(ref:InboxRef):InboxLocation {
    const old=this.prior.get(ref.stamp)
    if (old&&fingerprint([old.scopeId,old.target.page,old.decision])===ref.key) {
      const personal=old.target.page==='personal'||old.target.page==='chat'
      const reason=personal?personalOutcome(this.records,old):projectOutcome(this.records.db,old)
      if (reason) return {state:'closed',reason}
    }
    return {state:'expired',reason:'原请求已失效或不再可见。未打开其他版本，未执行任何操作。'}
  }

  /** 将原范围、修订和用户筛选一起核对。客户端不得指定真实尝试、原始命令、审批或任务版本。 */
  private resolve(command:InboxCommand,entries:Entry[]):InboxAnswer {
    if (command.kind==='locate') {
      const {ref}=command
      const match=entries.find(e=>e.item.key===ref.key&&e.item.stamp===ref.stamp)
      return {location:match?locate(this.records,match):this.history(ref)}
    }
    if (command.kind==='next') {
      const next=nextItem(entries,command)
      return {location:next?locate(this.records,next):{state:'empty',reason:'当前没有仍需你处理的事项。'}}
    }
    // 已读只针对当前仍可见的这一份提醒。失效按钮不能把新版也一并消音。
    const pending=entries.filter(e=>e.item.group==='pending')
    if (command.kind==='seen') {
      const seen=new Map(command.refs.map(ref=>[ref.stamp,ref.key]))
      for (const {item} of pending) if (seen.get(item.stamp)===item.key) this.read.add(item.stamp)
      return {}
    }
    // 历史只给类型和不透明引用。当前有效的通知单列，点击时重读事实，不能直接使用列表中的旧目标。
    const notices=pending.filter(e=>!this.read.has(e.item.stamp)).slice(0,32).map(e=>e.item)
    const history=this.notices.filter(note=>!this.current.has(note.stamp))
    return {view:{...listItems(entries,command),sequence:this.sequence,notices,history}}
  }

  /** 列表、下一项和原通知统一从新的数据库快照计算。读取不核对磁盘、不占写锁，也不创建模型请求。 */
  handle(command:InboxCommand):InboxAnswer {
    const {db}=this.records
    if (db.isTransaction) throw Error('REVISION_CONFLICT')
    db.exec('BEGIN')
    try {
      const entries=combine([...personalSources(this.records),...projectSources(db)])
      this.observe(entries)
      return this.resolve(command,entries)
    } finally {db.exec('ROLLBACK')}
  }
}
