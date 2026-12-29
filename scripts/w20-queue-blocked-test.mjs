import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import test from 'node:test'
import {build} from 'esbuild'
import {testArea} from './win-test-area.mjs'
import {blockedLedger,blockedProof,blockedShots,queueBlocked} from './w20-queue-blocked.mjs'

const mode='queue-blocked',names=['T06-等待名额-1024','T06-等待额度-1280','T06-只读入口-1440']
const example={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:{
  原生角色:'desk',有Git:true,双仓绑定:0,已确认任务:2,任职默认:['Codex','Codex'],本步引擎:['Antigravity','Codex'],
  两单等待顺序:['等待名额','等待额度','等待调度'],并发名额:1,每单额度:1,错误调度按钮:0,首单只读入口:0,
  首单说明:'此步骤不能从只读队列启动，请核对引擎、目录和分工。',次单原文预览:true,未勾选验证:true,
  验证:0,发送:0,尝试:0,预留:0,已用:0,截图:names.map(n=>n+'.png')}}

test('只认原场景和三张原尺寸，操作来源、角色、步骤、用量、按钮与额外字段都不得混用',()=>{
  assert.deepEqual(blockedShots,{[mode]:names.join(' ')})
  assert.equal(blockedProof(mode,example),true)
  const error={message:'QUEUE_BLOCKED_PROOF'}
  assert.throws(()=>blockedProof('queue-expire',example),error)
  for(const edit of [{来源:'真实第三方 Codex'},{主窗新增:1},{操作:'人工'},{其他:'虚构回显'}])
    assert.throws(()=>blockedProof(mode,{...example,...edit}),error)
  // 未知用量、旧提示、正反入口对调和截图错档均不是当前零投递闭环。
  const result=example.结果
  for(const edit of [{原生角色:'desktext'},{有Git:false},{双仓绑定:1},{错误调度按钮:1},{首单只读入口:1},
    {首单说明:'可调度，尚未启动。'},{次单原文预览:false},{未勾选验证:false},{本步引擎:[...result.本步引擎].reverse()},
    {两单等待顺序:['等待额度','等待调度']},{截图:[...result.截图].reverse()},{实传:[]},{验证:4},{发送:1},
    {尝试:1},{预留:1},{已用:null},{已用:false}])assert.throws(()=>blockedProof(mode,{...example,结果:{...result,...edit}}),error)
})

test('不接受其他场景、未知构建阶段或常规临时根，不申请工作区启动',async()=>{
  let starts=0
  for(const change of [{mode:'qread'},{stage:'unknown'},{output:'shots'}])
    await assert.rejects(queueBlocked({mode,stage:'installed',launch(){starts++},...change}))
  assert.equal(starts,0)
})

/** 原建库与组织分工服务仅在内存编译。注入拒绝连接的只读桥，绝不启动外部进程或拿占位回执冒充真实执行。 */
async function local(){
  const contents=[
    "export {Records} from './desktop/records'",
    "export {initializeReview} from './desktop/reviewRecords'",
    "export {OrganizationQuestionStore} from './desktop/organizationQuestionStore'",
    "export {isolateProject} from './desktop/queueState'",
    "export {enableQueueReading} from './desktop/queueReading'",
    "export {windowFor,plans} from './tests/authFixture'"
  ].join('\n')
  const code=await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,platform:'node',target:'node24',
    write:false,logLevel:'silent',format:'cjs',external:['electron','node-pty']})
  const mod={exports:{}}
  new Function('module','require',code.outputFiles[0].text)(mod,createRequire(import.meta.url))
  return mod.exports
}

/** 按实际项目入口创建一个无目录任务，原任职固定 Codex。只把本次覆盖和原条目号交给只读核对。 */
function confirm({send,plans},task){
  const {id,revision}=send({op:'open'}).view.scope
  const project=send({op:'project',name:task.scope,botName:task.owner,scopeId:id,revision,
    engine:'Codex',skills:['项目跟进'],selection:[]}).view
  const scopeId=project.scope.id,{submit,edit}=plans(send,scopeId)
  const draft=submit({kind:'new',scopeId,entry:'project',body:task.title}).model
  draft.form.acceptance='仅供虚构文字核对，本次不执行。'
  draft.form.steps[0].override=task.override
  const review=edit(draft,{kind:'review',form:draft.form}).model
  const {taskId}=edit(review,{kind:'confirm',reviewId:review.reviewId})
  const group=send({op:'queue',command:{kind:'list'}}).queue.view.groups.find(g=>g.taskId===taskId)
  return {...task,id:taskId,itemId:group.rows[0].itemId}
}

test('全新正式表从两单未分配到作正反对照，拒绝换号、错引擎、错误额度、原件替换和额外尝试',async t=>{
  // Windows 上先登记关闭数据库，再登记回收目录。相反顺序会使已结束用例的文件仍被占用。
  let db,port,starts=0
  t.after(()=>{port?.close();if(db?.isOpen)db.close();assert.equal(starts,0)})
  const api=await local(),profile=testArea(t,'org').root,database=join(profile,'bandi-p3-review.sqlite')
  const records=new api.Records(profile,{delivery:true,initialize:api.initializeReview})
  db=records.db
  api.isolateProject(db,'delivery')
  new api.OrganizationQuestionStore(records,true)
  port=api.enableQueueReading({db,created:true,notify:()=>{},connect(){starts++;throw Error('NO_CLIENT')}})
  const send=api.windowFor(db),queue=command=>send({op:'queue',command}).queue,tasks=[]
  const app={getPath:()=>profile,isPackaged:true}
  const check=(phase,extra={})=>blockedLedger({app},{profile,database,tasks,phase,...extra})
  assert.equal(check(-1),true)
  // 初始库为空，确认后尚未调整资源；只追加一项时另一项仍不可启动。
  for(const task of [{scope:'A 商城',owner:'小林',title:'A 商城核对虚构书签',override:'Antigravity'},
    {scope:'B 订单',owner:'小谭',title:'B 订单核对虚构纸船',override:''}])tasks.push(confirm({send,plans:api.plans},task))
  assert.equal(check(0),true)
  assert.throws(()=>check(1),/QUEUE_BLOCKED_COUNT/)
  queue({kind:'capacity',capacity:1,expected:0})
  assert.equal(check(1),true)
  const budget=taskId=>queue({kind:'budget',taskId,revision:0,version:1,amount:1})
  budget(tasks[0].id)
  assert.throws(()=>check(2),/QUEUE_BLOCKED_COUNT/)
  budget(tasks[1].id)
  assert.equal(check(2),true)
  const [first,second]=queue({kind:'list'}).view.groups.map(group=>group.rows[0])
  assert.equal(first.reason,example.结果.首单说明)
  assert.ok(!first.reading&&second.reading==='preview')
  // 只看第二单的原文，不请求核验。错号和追加一次计量均必须导致原证无效。
  const {itemId,token}=second
  assert.equal(queue({kind:'reading',itemId,token,decision:{action:'status'}}).reading.state,'idle')
  assert.equal(check(2),true)
  assert.throws(()=>check(2,{profile:'其他'}),/QUEUE_BLOCKED_SCOPE/)
  assert.throws(()=>check(2,{tasks:[tasks[0],tasks[0]]}),/QUEUE_BLOCKED_DUPLICATE/)
  assert.throws(()=>check(2,{tasks:[{...tasks[0],itemId},tasks[1]]}),/QUEUE_BLOCKED_ITEM/)
  assert.throws(()=>check(2,{tasks:[{...tasks[0],override:''},tasks[1]]}),/QUEUE_BLOCKED_PLAN/)
  db.prepare("INSERT INTO queue_attempts(id,itemId,threadId,turnId,state) VALUES('虚构',?,'会话','回合','claimed')").run(itemId)
  assert.throws(()=>check(2),/QUEUE_BLOCKED_ACTIVITY/)
})
