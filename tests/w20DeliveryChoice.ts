import type {DatabaseSync} from 'node:sqlite'
import {lstatSync} from 'node:fs'
import {join} from 'node:path'
import {selectOriginalOrder,type AuthKey} from '../desktop/authContext'
import {DeskTracking} from '../desktop/reviewDesk'
import type {ProjectTracking} from '../desktop/providers/projectTracking'
import {deliverySource} from '../desktop/projectDelivery'
import {directory,sameDirectory} from '../desktop/projectIndex'
import {meterView} from '../desktop/queueMeter'
import {fingerprint,items} from '../desktop/queueRecords'
import {fresh,plans} from './authFixture'
import {controlledProject} from './reviewFixture'

type Options={db:DatabaseSync;home:string;tracking:ProjectTracking;notify:(scope:string)=>void;desk?:(phase:'empty'|'bound'|'confirmed')=>void}

/** 在首次工作区连接时锁定本批两仓和两份文件的身份。只读元数据，内容仍由原授权服务在本人选择后核实。 */
export function deskOriginals(db:DatabaseSync,home:string) {
  const roots=[home,join(home,'前端'),join(home,'服务')].map(path=>directory(path))
  const files=[join(home,'前端','导出模板.csv'),join(home,'服务','字段约定.csv')]
  /** 本机新库不固定用户可移动的子目录。只对这次双仓资格额外拒绝换件、链接和已被重存的文件。 */
  function original() {
    if(roots.some(root=>!sameDirectory(root)))throw Error('SOURCE_CHANGED')
    return fingerprint(files.map(file=>{
      const info=lstatSync(file,{bigint:true})
      if(!info.isFile()||info.nlink!==1n||info.ino===0n)throw Error('SOURCE_CHANGED')
      return [info.dev,info.ino,info.birthtimeNs,info.size,info.ctimeNs,info.mtimeNs].map(String)
    }))
  }
  const stamp=original()
  /** 选仓前只允许完整空库；已选后不得覆盖本人的其他任务、名额或预算。发送前另由原分工核对已确认的唯一任务。 */
  return (phase:'empty'|'bound'|'confirmed')=>{
    if(original()!==stamp)throw Error('SOURCE_CHANGED')
    if(phase==='empty')fresh(db,home)
    if(phase==='confirmed')return
    // 曾经只在设置名额时检查旧值，会先留下半份任务。确认前已改名额时必须原样保留本人的设置。
    const state=db.prepare(`SELECT capacity=0 AND NOT EXISTS(SELECT 1 FROM queue_budgets)
      AND NOT EXISTS(SELECT 1 FROM queue_items) AND NOT EXISTS(SELECT 1 FROM queue_calls)
      AND NOT EXISTS(SELECT 1 FROM plan_drafts) AND NOT EXISTS(SELECT 1 FROM review_tasks)
      AND (SELECT count(*) FROM org_scopes)=? AS ok FROM queue_capacity`).get(phase==='empty'?1:2)
    if(!state?.ok)throw Error('SCOPE_DENIED')
  }
}

/** 仅受控新库的当前双仓可进入本人选择流程。目录从宿主给出的当批根查找，用户不能把标签或题号解释成路径。 */
export function chooseDelivery({db,home,tracking,notify,desk}:Options) {
  let chosen:ReturnType<typeof controlledProject>|undefined
  let key:AuthKey|undefined
  let title=''
  /** 每次准备联系外部前重新解析原分工，防止本人确认后删改任职、任务或目录仍能使用旧决定。 */
  function current() {
    if (!key) throw Error('SCOPE_DENIED')
    desk?.('confirmed')
    const source=deliverySource(db,key)
    const usage=meterView(db,key.scopeId,key.taskId)
    // 使用原计划确定执行者、双仓权限和依赖。旧审批、已得回执或新任务不能消费这一轮资格。
    if (!source||source.taskTitle!==title||usage.capacity!==1||usage.occupied!==0||
      usage.limit!==3||usage.held||usage.used||usage.revision!==1||
      items(db).some(item=>item.taskId!==key!.taskId||item.attemptId||item.state!=='queued'))
      throw Error('REVISION_CONFLICT')
    return key
  }
  tracking.choose({
    /** 已逐一选择前端和服务后，按原受控档案赋予开发仅前端和复核双仓权限，不建立任务或分配次数。 */
    bind() {
      if (chosen) throw Error('REVISION_CONFLICT')
      desk?.('empty')
      chosen=controlledProject(db,home,3)
      notify(chosen.view.scope.id)
    },
    /** 标签与可选空房样例只进本机已确认方案。只给已握手的普通工作区本次分工，不开放给旧工作台。 */
    confirm(label,originalOrder) {
      if (!chosen||key) throw Error('REVISION_CONFLICT')
      if(originalOrder&&(!desk||!(tracking instanceof DeskTracking)))throw Error('SCOPE_DENIED')
      desk?.('bound')
      const {view,send}=chosen
      const scopeId=view.scope.id
      title=label+' · 核对导出列顺序'
      const {submit}=plans(send,scopeId)
      // 用户的选择和编号由原分工服务记录，不能只在界面显示一个名字而仍向隐藏的新任务派发。
      const model=submit({kind:'new',scopeId,entry:'project',body:title}).model!
      key=chosen.confirm(model,originalOrder)
      const task=current().taskId.slice(0,8)
      // 接受原分工并复查范围后才绑定本机条件。换任务、重开或伪造同名标签都没有此能力。
      if(originalOrder)selectOriginalOrder(db,key)
      notify(scopeId)
      return {task,title}
    },
    current
  })
  return current
}
