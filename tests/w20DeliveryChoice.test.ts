import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import {ProjectTracking} from '../desktop/providers/projectTracking'
import {queueView} from '../desktop/queueView'
import {isolateProject} from '../desktop/queueState'
import {Records} from '../desktop/records'
import {initializeReview} from '../desktop/reviewRecords'
import {projectSelection} from '../shared/local'
import {windowFor} from './authFixture'
import {options,reviewRepo} from './reviewRepo'
import {chooseDelivery} from './w20DeliveryChoice'

const pair={op:'bindPair',developer:'front',reviewer:'pair'} as const
const task={op:'confirmExport',label:'虚构甲组',template:'header',review:'Antigravity',limit:3} as const

/** 仅造两处本机 Git 检出和独立库。计数器止于预检唤醒，不能当成一次模型回报，不启动外部进程。 */
function choice(t:TestContext) {
  // 测试清理按登记顺序执行。若先登记仓库回收，Windows 会因 SQLite 尚未关闭而拒删本例新目录。
  let records:Records|undefined
  t.after(()=>records?.db.close())
  const {base,home}=reviewRepo(t)
  records=new Records(base,{delivery:true,initialize:initializeReview})
  const {db}=records
  isolateProject(db,'delivery')
  const tracking=new ProjectTracking()
  const current=chooseDelivery({db,home,tracking,notify:()=>{}})
  const effects={began:0,closed:0}
  tracking.connect(()=>{effects.began++},()=>{effects.closed++})
  return {db,tracking,current,effects,view:()=>queueView(db)}
}

test('未选双仓不造任务，确认后按本人标签登记两步，开发输入无本地标题且再次选择不能新建',options,t=>{
  const {db,tracking,current,effects,view}=choice(t)
  assert.equal(tracking.handle('begin').state,'idle')
  assert.equal(tracking.handle(task).selection,'available')
  assert.equal(tracking.handle(pair).selection,'bound')
  assert.equal(tracking.handle('begin').state,'idle')
  assert.equal(view().groups.length,0)
  assert.equal(view().capacity,0)
  assert.equal(effects.began,0)
  // 分工已确认仍不代表发送或批准本机操作。标签仅保存在本地目标，开发输入与复核输入不泄露该文字。
  const selected=tracking.handle(task)
  assert.equal(selected.selection,'confirmed')
  assert.equal(selected.title,task.label+' · 核对导出列顺序')
  assert.equal(selected.task,current().taskId.slice(0,8))
  assert.equal(tracking.handle({...task,label:'改名无效'}).title,selected.title)
  assert.equal(view().groups.length,1)
  assert.equal(view().groups[0].budget.limit,3)
  assert.deepEqual(view().groups[0].rows.map(r=>r.engine),['Codex','Antigravity'])
  assert.ok(db.prepare('SELECT body FROM queue_items').all().every(row=>!String(row.body).includes(task.label)))
  assert.equal(view().occupied,0)
  // 控制器未接收题号前不应有任何预留、批准、写入或外发；点击两次也只产生一次唤醒。
  assert.equal(tracking.handle('begin').state,'checking')
  tracking.handle('begin')
  assert.deepEqual(effects,{began:1,closed:0})
  assert.equal(view().occupied,0)
  assert.equal(db.prepare('SELECT count(*) n FROM auth_actions').get()?.n,0)
})

test('错仓、额外路径、目录越权和伪造次数都不能绑定，原任务预算变化后禁止旧开始',options,t=>{
  for (const change of [{...pair,home:'外部路径'},{...pair,developer:'pair'},
    {...task,label:'任意/路径'},{...task,limit:4},{...task,review:'Codex'},{...task,template:'login'}])
    assert.ok(!projectSelection.safeParse(change).success)
  const {tracking,db,current,effects}=choice(t)
  tracking.handle(pair)
  tracking.handle(task)
  const {scopeId,taskId,version}=current()
  // 原计划的授权摘要不允许被新的预算决定替换。即使本人追加额度，也没有授权复用这一轮投递。
  const send=windowFor(db,scopeId)
  send({op:'queue',command:{kind:'budget',scopeId,taskId,version,amount:1,revision:1}})
  assert.equal(tracking.handle('begin').state,'unavailable')
  assert.deepEqual(effects,{began:0,closed:1})
  assert.throws(()=>current(),/REVISION_CONFLICT/)
})

test('普通工作台和自填样例不具备工作区附加检查资格',options,t=>{
  const {db,tracking,effects}=choice(t)
  for(const originalOrder of [false,'true',1,'示例号码'])assert.ok(!projectSelection.safeParse({...task,originalOrder}).success)
  assert.equal(tracking.handle(pair).selection,'bound')
  assert.equal(tracking.handle({...task,originalOrder:true}).state,'unavailable')
  assert.deepEqual(effects,{began:0,closed:1})
  assert.equal(db.prepare('SELECT count(*) n FROM lead_tasks').get()?.n,0)
})

test('没有登记选择能力的 W19 和故障对照不能升级分步选择或被新动作代为启动',()=>{
  const tracking=new ProjectTracking()
  let calls=0
  tracking.connect(()=>{calls++},()=>{})
  for (const value of [pair,task]) assert.deepEqual(tracking.handle(value),{state:'idle',bytes:0})
  assert.equal(calls,0)
  tracking.handle('begin')
  assert.equal(calls,1)
})
