import {isAbsolute,relative,sep,win32} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import type {AuthTarget} from '../shared/auth'
import {bindings} from './orgFolders'
import {attemptOf,fingerprint,itemOf,type Item} from './queueRecords'
import {checkSource} from './queueSource'
import {before,needsParent} from './queueState'

export type AuthKey=AuthTarget
// 仅限本次模拟执行端与工作台内部核验。物理路径、线程和回合不作为窗口发起操作的参数。
export type AuthContext=AuthKey&{
  scopeName:string,taskTitle:string,stepTitle:string,postId:string,botName:string,permission:number,engine:string,
  resourceId:string,root:string,identity:string,itemId:string,attemptId:string,threadId:string,turnId:string,stamp:string,originalOrder?:true
}
type Work=Pick<AuthContext,'scopeName'|'taskTitle'|'stepTitle'|'postId'|'botName'|'resourceId'|'itemId'>

// 原写入只能交换首行。新增验收条件只用于本次明确选择的虚构案例，不从工作标题或自填文字开启命令。
export const originalOrderAcceptance='只改首行，保留其他行。用原列序的虚构空房间号样例检查新表头，电话不可错位。不迁移数据。'
const selected=new WeakMap<DatabaseSync,AuthKey>()

/** 只接收新工作区完成分工后的原开发步骤。资格不落库，重开只读旧回执，不凭同名验收条件取得执行权。 */
export function selectOriginalOrder(db:DatabaseSync,key:AuthKey) {
  if(selected.has(db)||key.version!==1)throw Error('REVISION_CONFLICT')
  const {scopeId,taskId,stepId,version}=key
  selected.set(db,{scopeId,taskId,stepId,version})
}

/** 复核首启选择与已确认版本内的正式验收条件。原回执只能供只读复查，其他任务保持既有摘要结构。 */
function sample(db:DatabaseSync,key:AuthKey,history:AuthContext|null) {
  const {scopeId,taskId,stepId,version}=key
  if(!history?.originalOrder&&!isDeepStrictEqual(selected.get(db),{scopeId,taskId,stepId,version}))return {}
  // 只读本次目标的确认记录。条件被换或版本越界时不能切回普通命令继续用旧许可。
  const row=db.prepare("SELECT json_extract(review,'$.snapshot.form.acceptance') AS goal FROM plan_versions WHERE scope=? AND taskId=? AND version=?")
    .get(scopeId,taskId,version)
  if(version!==1||row?.goal!==originalOrderAcceptance)throw Error('SCOPE_DENIED')
  return {originalOrder:true as const}
}

/** 只认项目当前确认版的实际步骤。新请求按执行状态定位，历史查证只按服务已保存的原条目定位。 */
function locate(db:DatabaseSync,{scopeId,taskId,stepId,version}:AuthKey,history:AuthContext|null):Work{
  const prior=history?.itemId??null
  const rows=db.prepare(`SELECT s.name scopeName,t.title taskTitle,w.title stepTitle,w.postId,
      r.executor botName,b.resource resourceId,q.id itemId
    FROM plan_versions p JOIN org_scopes s ON s.id=p.scope AND s.kind='project'
    JOIN lead_tasks t USING(scope,taskId,version)
    -- 同一项目可以有多份同名任务，步骤、资源与队列均须来自确认的实际工作组。
    JOIN lead_task_steps r ON r.scope=t.scope AND r.plan=t.plan AND r.workGroup=p.workGroup AND r.refused=0
    JOIN org_work w ON w.scope=p.scope AND w.plan=p.workGroup AND w.id=r.step
    JOIN org_work_resources b ON b.scope=w.scope AND b.step=w.id
    JOIN queue_items q ON q.scope=w.scope AND q.taskId=p.taskId AND q.step=w.id
    -- 不能从当前工作反查旧版本并把旧申请继续当作本版的授权。
    WHERE p.scope=? AND p.taskId=? AND w.id=? AND p.version=?
      AND p.version=(SELECT max(version) FROM plan_versions WHERE scope=p.scope AND taskId=p.taskId)
      AND w.active=1 AND w.hasAttempt=1
      AND ((? IS NULL AND q.state='running') OR q.id=?) LIMIT 2`).all(scopeId,taskId,stepId,version,prior,prior) as Work[]
  // 多个实际运行条目或多个工作根都不能由页面挑一个代替。临时待批号由决定服务另行核销。
  if(rows.length!==1)throw Error('REVISION_CONFLICT')
  return rows[0]
}

/** 工作卡与队列来源必须指向同一个执行者和启动版本。停下或失联仅允许追溯原动作，不能续批。 */
function currentItem(db:DatabaseSync,key:AuthKey,work:Work,history:AuthContext|null){
  const item=itemOf(db,work.itemId,key.scopeId)
  const {source}=item
  if(item.step!==key.stepId||item.taskId!==key.taskId||!item.attemptId)throw Error('REVISION_CONFLICT')
  // 追加或撤任可能令工作卡先暂停、队列仍在运行。相反，已申请停止时工作卡也可能尚未变更。
  if(!history&&(item.state!=='running'||item.workState!=='running'||item.expired||item.queueHold||
    before(db,item)||needsParent(db,item)))
    throw Error('REVISION_CONFLICT')
  // 同一任职的另一任务也可能使用同样的标题、能力与目录。先对照定位，再使用队列的完整配置校验。
  if(source.scope!==key.scopeId||source.taskId!==key.taskId||source.step!==key.stepId||source.version!==key.version||
    source.postId!==work.postId||source.executor!==work.botName||source.title!==work.stepTitle)
    throw Error('SCOPE_DENIED')
  return item
}

/** 先在数据库内核实单个授予的资源和演练边界，之后才能让队列读取该根。不能凭缓存路径扩大范围。 */
function boundRoot(db:DatabaseSync,home:string|null,work:Work,item:Item){
  const row=bindings(db,item.scope,work.postId).find(entry=>entry.id===work.resourceId)
  if(!row)throw Error('SCOPE_DENIED')
  const {path:root,identity}=row.index.candidate
  if(!identity||item.source.paths.length!==1||item.source.paths[0]!==root)throw Error('SCOPE_DENIED')
  // 不在事务内解析磁盘路径。校验真实身份和祖先重定向由事务外的 checkSource 统一完成。
  if(!isAbsolute(root))throw Error('SCOPE_DENIED')
  // 总览和工作卡只有只读数据库快照。它们可以核对原根身份，不能据此读取磁盘或推导演练父目录。
  if(home===null)return {root,identity}
  if(!isAbsolute(home))throw Error('SCOPE_DENIED')
  const child=relative(home,root)
  if(!child||isAbsolute(child)||child.split(sep)[0]==='..')throw Error('SCOPE_DENIED')
  return {root,identity}
}

/** 用启动时的独立方案回合登记和实际调用占位交叉验证，不能把给另一线程预留的次数当作许可。 */
function started(db:DatabaseSync,item:Item,root:string,history:AuthContext|null){
  const a=attemptOf(db,item)
  if(!a.startedAt||!a.threadId||!a.turnId)throw Error('REVISION_CONFLICT')
  if(!history&&(a.state!=='running'||a.endedAt!==null))throw Error('REVISION_CONFLICT')
  // 领取时即登记了模拟端的原始线程与回合，只有启动回执和占用也都存在时才允许请求动作。
  const proof=db.prepare(`SELECT c.paths FROM plan_sample_attempts p JOIN queue_calls c
    ON c.attemptId=p.attemptId AND c.scope=p.scope AND c.taskId=p.taskId
    WHERE p.scope=? AND p.taskId=? AND p.version=? AND p.step=? AND p.attemptId=?
      AND p.threadId=? AND p.turnId=? AND c.sessionId=? AND c.state=?`)
    .get(item.scope,item.taskId,item.source.version,item.step,a.id,a.threadId,a.turnId,item.lane,a.endedAt?'ended':'started')
  // 占位记录沿用计量层的 Windows 规范路径。只比对原占用，后续追加的额度或并发名额不在授权依据内。
  const paths=proof&&JSON.parse(String(proof.paths))
  if(!Array.isArray(paths)||paths.length!==1||typeof paths[0]!=='string'||
    !win32.isAbsolute(paths[0])||win32.relative(root,paths[0])!=='')
    throw Error('REVISION_CONFLICT')
  return {attemptId:a.id,threadId:a.threadId,turnId:a.turnId}
}

/** 从可信来源重建所有归属事实。历史凭据仅由只读入口显式传入，不允许从普通申请字段推断核验模式。 */
function resolve(db:DatabaseSync,home:string|null,key:AuthKey,files:boolean,history:AuthContext|null):AuthContext{
  if(files&&(home===null||db.isTransaction))throw Error('REVISION_CONFLICT')
  const {scopeId,taskId,stepId,version}=key
  const work=locate(db,key,history)
  const item=currentItem(db,key,work,history)
  // 先对照范围、执行占位和回合证据，再按本次步骤核对权限版、能力、引擎、交付依赖和目录版本。
  const location=boundRoot(db,home,work,item)
  const attempt=started(db,item,location.root,history)
  checkSource(db,item.source,files)
  const {permission,engine}=item.source
  // 同会话追发正文可以不同，纳入摘要但不返回正文。工作台临时设置 approvalId 不会令自身的决定失效。
  const facts={scopeId,taskId,stepId,version,...work,...location,...attempt,permission,engine,...sample(db,key,history)}
  return {...facts,stamp:fingerprint([facts,item.source.stamp,item.lane,item.body])}
}

/** 核对动作归属，不授予写入或命令许可。外层先在事务外核验磁盘，再在决定事务中仅查库并比较 stamp。 */
export function readAuthContext(db:DatabaseSync,home:string,key:AuthKey,files:boolean):AuthContext{
  // 空父目录只属于私有摘要流程，业务核验即使在纯数据库阶段也不能省略本轮隔离范围。
  if(!home)throw Error('SCOPE_DENIED')
  return resolve(db,home,key,files,null)
}

/** 仅在原任务、尝试、配置、授权和目录仍一致时放行回执查阅。重启或冻结不抹掉证据，不返回任何可执行上下文。 */
export function verifyAuthHistory(db:DatabaseSync,home:string,context:AuthContext):void{
  const actual=resolve(db,home,context,true,context)
  if(!isDeepStrictEqual(actual,context))throw Error('SCOPE_DENIED')
}

/** 仅供原卡片和总览的数据库摘要。待决定时另查运行资格，成功不返回凭据，查看详情和执行仍须复验磁盘。 */
export function verifyAuthSummary(db:DatabaseSync,context:AuthContext,current:boolean):void{
  const actual=resolve(db,null,context,false,current?null:context)
  if(!isDeepStrictEqual(actual,context))throw Error('SCOPE_DENIED')
}
