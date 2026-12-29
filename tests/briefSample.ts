import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {recordMark,recordWait,type TaskKey} from '../desktop/briefRecords'
import {leadTerms,saveLeadDraft} from '../desktop/lead'
import {registerLeadTask} from '../desktop/leadTasks'
import {appoint,revokePost,scopeOf,updatePost} from '../desktop/orgRecords'
import {registerWork} from '../desktop/orgWork'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan} from '../desktop/planWork'
import {addBudget,setCapacity} from '../desktop/queueMeter'
import {atomic,items} from '../desktop/queueRecords'
import {schedule} from '../desktop/queueSchedule'
import {arm} from '../desktop/queueState'
import type {BriefLevel} from '../shared/brief'

const projects={
  care:['养老服务平台','小林'],weekly:['内部周报','小禾'],legal:['外部合作','小周'],audit:['月度核对','小陆'],
  store:['商城系统','小叶'],press:['内容周刊','小文'],empty:['乙空项目','小夏'],other:['丙独立项目','小秋']
} as const
type Sample=keyof typeof projects
type ScopeIds=Record<Sample,string>
type Project={scopeId:string,postId:string}
type Pending={kind:'approval'|'accept'|'external',minutes:number,titles:string[],level?:BriefLevel,due?:string}
const title='核对结果'

/** 在本次写事务内排除重复装载或混用已有项目。只读初始化标志，不读取聊天、任职草案和记忆内容。 */
function ensureEmpty(db:DatabaseSync){
  const fresh=db.prepare(`SELECT count(*)=1 AND min(kind)='personal'
    AND NOT EXISTS(SELECT 1 FROM org_work) AND NOT EXISTS(SELECT 1 FROM plan_drafts)
    AND NOT EXISTS(SELECT 1 FROM queue_items) AND NOT EXISTS(SELECT 1 FROM attempts)
    AND NOT EXISTS(SELECT 1 FROM task_runs) AND NOT EXISTS(SELECT 1 FROM org_rules) AS ok FROM org_scopes`).get()
  if(!fresh?.ok)throw Error('必须新建空白项目演练库')
}

/** 项目由原始任职方法创建首任。任期草稿、普通草稿和记忆独立落库，供窗口逐一核对是否越界。 */
function project(db:DatabaseSync,key:Sample):Project{
  const [name,botName]=projects[key]
  const scopeId=randomUUID()
  db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(scopeId,name)
  const postId=appoint(db,scopeOf(db,scopeId),{botName,skills:['项目跟进'],engine:'Codex'},true)
  // 内容周刊以实际撤任形成空缺，不能仅凭缺少任务显示未知。
  if(key==='press')revokePost(db,scopeOf(db,scopeId),postId)
  else markInputs(db,key,{scopeId,postId})
  return {scopeId,postId}
}

/** 只向本轮虚构负责人写入其项目独有的短标记。任务、步骤名称和简报来源均不用这些私有输入。 */
function markInputs(db:DatabaseSync,key:Sample,{scopeId,postId}:Project){
  const [{termId,leadRevision}]=leadTerms(db,scopeId)
  const body='样本标记-'+key
  saveLeadDraft(db,scopeId,{postId,termId,leadRevision,body,override:''})
  // 项目成员直接对话与负责人任期是两种入口，原任职记忆也单独登记。
  const input={scopeId,postId,body,revision:scopeOf(db,scopeId).revision}
  updatePost(db,{...input,op:'draft',requestId:randomUUID(),override:''})
  updatePost(db,{...input,op:'remember',requestId:randomUUID()})
}

/** 将本次时钟折到东八区，取未来周四及随后周五。下月十日保持更晚，测试跨月与本机时区互不影响。 */
function deadlines(now:number){
  const day=86400000,local=new Date(now+8*3600000)
  const thursday=now+8*3600000+((4-local.getUTCDay()+7)%7||7)*day
  const friday=new Date(thursday+day).toISOString().slice(0,10)
  const nextMonth=new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth()+1,10)).toISOString().slice(0,10)
  return {legal:new Date(thursday).toISOString().slice(0,10)+'T18:00:00+08:00',weekly:friday+'T12:00:00+08:00',
    care:friday+'T17:00:00+08:00',audit:nextMonth+'T10:00:00+08:00'}
}

/** 同名任务绑定各自项目，月度核对的五个独立原申请同属一份任务。外部依赖与待验收只录交接，无模拟审批。 */
function waiting(db:DatabaseSync,{scopeId,postId}:Project,input:Pending,now:number){
  const key:TaskKey={scopeId,taskId:'核对一号',version:1}
  const planId=randomUUID()
  const ids=input.titles.map(stepTitle=>{
    const id=randomUUID()
    // 申请号逐步独立，避免错误地把五个决定折叠成一个，也不能用审批表示待验收。
    registerWork(db,scopeId,{id,planId,title:stepTitle,postId,requiresDeliveryPostId:postId,
      approvalId:input.kind==='approval'?randomUUID():undefined})
    return id
  })
  registerLeadTask(db,scopeId,{taskId:key.taskId,title,version:key.version,planId,proposerId:null,deliveryId:postId})
  // 统一取本轮虚构等待起点，不伪称刚刚执行完成过。交接总是按原步骤登记。
  const since=new Date(now-input.minutes*60000).toISOString()
  for(const stepId of ids)recordWait(db,{...key,stepId,kind:input.kind,since})
  if(input.due)recordMark(db,key,{field:'due',source:'user',value:input.due})
  if(input.level){
    // 原型标为已确认，须先产生对应建议，再模拟同一任务用户确认的两次独立事实。
    recordMark(db,key,{field:'impact',source:'suggested',value:input.level})
    recordMark(db,key,{field:'impact',source:'confirmed',value:input.level})
  }
}

/** 只发布商城的一步虚构方案。无目录、无真实执行端，保留唯一未确认的 Bot 建议及未设置期限。 */
function prepareStore(db:DatabaseSync,{scopeId,postId}:Project){
  const taskId=randomUUID()
  const review=reviewPlan(planContext(db,scopeId,false),{goal:title,acceptance:'核对演练结果',basis:'',feedback:'',
    proposer:{role:'user',postId:'',leadRevision:0},deliveryId:postId,deliverySkill:'项目跟进',
    steps:[{key:'check',title:'商城自动测试',input:'自动检查虚构商品',postId,skill:'项目跟进',override:'',
      resourceIds:[],dependsOn:[],requiresDelivery:true,independent:false}]})
  // 原始发布方法同时登记正式任务与队列工作，不能直接改工作状态假装有模拟回合。
  publishPlan(db,scopeId,{taskId,baseVersion:0,draftId:randomUUID(),requestId:randomUUID(),review})
  recordMark(db,{scopeId,taskId,version:1},{field:'impact',source:'suggested',value:'important'})
  setCapacity(db,1,0)
  addBudget(db,scopeId,taskId,1,0)
  // 只就绪这一条。调度在事务提交后按原凭据预留并开始，测试不会发出任何完成或验收回执。
  const rows=items(db,scopeId)
  if(rows.length!==1||rows[0].taskId!==taskId)throw Error('商城模拟任务未唯一登记')
  arm(db,rows[0])
}

/** 在已核验的新库事务中建立六组对照、空项目与独立丙。旧组织库保留授权样本，实装库只接受独立交接。 */
export function populate(db:DatabaseSync,pending:'approval'|'accept'='approval'):ScopeIds{
  // 实装表上的临时编号不能代替真实审批原件。调用方仍须单独核验本轮物理原库及运行角色。
  const review=pending==='accept'
  if(!db.isTransaction||db.prepare('PRAGMA application_id').get()?.application_id!==(review?0x42445233:0x42445032)||
    db.prepare('PRAGMA user_version').get()?.user_version!==(review?1:5))throw Error('简报样本与原库不符')
  ensureEmpty(db)
  const now=Date.now(),due=deadlines(now)
  const map={} as Record<Sample,Project>
  for(const key of Object.keys(projects) as Sample[])map[key]=project(db,key)
  // 仅看期限时外部合作最先，加入等待方与确认影响后养老优先。
  waiting(db,map.care,{kind:pending,minutes:2,titles:[review?'等待测试验收':'等待测试许可'],level:'blocker',due:due.care},now)
  waiting(db,map.weekly,{kind:'accept',minutes:180,titles:['验收内部周报'],level:'normal',due:due.weekly},now)
  waiting(db,map.legal,{kind:'external',minutes:2880,titles:['等待合作方确认'],level:'important',due:due.legal},now)
  waiting(db,map.audit,{kind:pending,minutes:60,level:'normal',due:due.audit,
    titles:['核对月初资料','核对月末资料','核对库存资料','核对交接资料','核对汇总资料']},now)
  // 完整空项目只保留在任者。丙用另一项目同名任务检验未选范围没有查询或定位。
  prepareStore(db,map.store)
  waiting(db,map.other,{kind:pending,minutes:1,titles:['核对独立资料']},now)
  return Object.fromEntries(Object.entries(map).map(([key,p])=>[key,p.scopeId])) as ScopeIds
}

/** 仅供显式建立演练夹具的本机持有者使用。自行管理事务，启动本地商城模拟回合，返回八个项目编号。 */
export function seedBrief(db:DatabaseSync):ScopeIds{
  if(db.isTransaction)throw Error('样本必须在独立事务外初始化')
  // 在申请写锁前完成数据库身份核验。调用方不得传入任何既有用户库或旧版测试库。
  if(db.prepare('PRAGMA application_id').get()?.application_id!==0x42445032||
    db.prepare('PRAGMA user_version').get()?.user_version!==5)throw Error('简报样本只支持新版独立演练库')
  const ids=atomic(db,()=>populate(db))
  // 原调度器持有独立短事务，启动证据必须来自新模拟回合，不能因失败重复初始化。
  const changed=schedule(db,ids.store)
  const rows=items(db,ids.store)
  if(!changed.has(ids.store)||rows.length!==1||rows[0].state!=='running')throw Error('未启动商城模拟任务')
  return ids
}
