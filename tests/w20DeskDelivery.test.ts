import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync} from 'node:fs'
import type {Socket} from 'node:net'
import {Duplex} from 'node:stream'
import {test,type TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {AuthService} from '../desktop/authService'
import {checker,misplaced,runCheck,sampleOutcome} from '../desktop/authLocalCommand'
import {history} from '../desktop/authRecords'
import {originalOrderAcceptance} from '../desktop/authContext'
import type {LocalResult} from '../desktop/authLocal'
import {queueView} from '../desktop/queueView'
import {OrganizationService} from '../desktop/organization'
import {ProviderInstances} from '../desktop/providers/registry'
import {meterView} from '../desktop/queueMeter'
import {isolateProject} from '../desktop/queueState'
import {Records} from '../desktop/records'
import {exportExample} from '../desktop/reviewChecks'
import {DeskTracking} from '../desktop/reviewDesk'
import {initializeReview} from '../desktop/reviewRecords'
import {ReviewService} from '../desktop/reviewService'
import {projectReturn} from '../shared/review'
import {after,decide,desk,prior} from './authHarness'
import {plans,windowFor} from './authFixture'
import {projectConnection} from './projectInject'
import {checked,command} from './reviewExportHarness'
import {options,reviewRepo} from './reviewRepo'

const nonce='3'.repeat(48),caseId='W17-1234567890abcdef'
const pair={op:'bindPair',developer:'front',reviewer:'pair'} as const
const task={op:'confirmExport',label:'双仓虚构乙',template:'header',review:'Antigravity',limit:3} as const
const offer={case:caseId,login:false,delivery:true,manualDelivery:true}

/** 仅在进程内收发规范 JSON 行。测试无真实管道、网络、登录或窗口，候选和复核意见都是本例明确注入的对照。 */
function transport() {
  const sent:Record<string,unknown>[]=[]
  const socket=new Duplex({
    read(){},
    write(chunk,_encoding,done) {
      sent.push(JSON.parse(chunk.toString('utf8')))
      done()
    }
  }) as Socket
  // 服务的时间约束由实际等待逻辑负责；测试管道不注册系统套接字，只验证一次连接上的收发与关闭。
  socket.setTimeout=()=>socket
  function write(row:Record<string,unknown>) {socket.push(JSON.stringify(row)+'\n')}
  /** 每次只接收一帧。等待超时即失败，绝不把失联、空帧或下一轮回复当成当前结果。 */
  async function read() {
    const end=performance.now()+5000
    while(!sent.length&&!socket.destroyed&&performance.now()<end)await delay(5)
    const row=sent.shift()
    assert.ok(row)
    return row
  }
  return {socket,sent,write,read}
}

/** 每例新建真实虚构 Git 双仓、专用 SQLite 库和主窗身份。只有首次握手成功后才能经本例本人选择创建项目。 */
function session(t:TestContext) {
  let records:Records|undefined
  const pipe=transport()
  t.after(()=>{pipe.socket.destroy();records?.db.close()})
  const repo=reviewRepo(t),{base,home}=repo
  records=new Records(base,{delivery:true,initialize:initializeReview})
  const {db}=records
  isolateProject(db,'delivery')
  // 真实同窗身份和授权服务，测试只控制本人点击的顺序。实际写入、命令和回执核对均由原服务执行。
  const org=new OrganizationService(db,false,true)
  const owner=(id:string)=>org.actionOwner(id)
  const starts:(()=>Promise<void>)[]=[]
  // 只观察传给原窗口的范围和待批数。失联通知必须在冻结事务提交后发出，不能靠窗口下一次查询补救。
  const changes:{scope:string,count:number,committed:boolean}[]=[]
  const auth=new AuthService({db,home,owner,desk:true,schedule:run=>starts.push(run),
    notify:(scope,count)=>{changes.push({scope,count,committed:!db.isTransaction})}})
  const git=repo.input.git,reviews=new ReviewService({db,home,git,owner,notify:id=>auth.changed(id)})
  const tracking=new DeskTracking(),providers=new ProviderInstances()
  const handoff=projectConnection({db,home,tracking,providers,auth,delivery:{git,owner,reviews},
    chooseDelivery:true,desk:true},pipe.socket,nonce,true)
  const tasks=()=>db.prepare('SELECT count(*) n FROM lead_tasks').get()?.n
  return {...pipe,db,repo,tracking,org,auth,reviews,starts,handoff,tasks,changes}
}
type Session=ReturnType<typeof session>

/** 双向握手只提供当前工作区的选择入口。提前点发送和主进程收到握手都不能造任务、扣额度或唤醒控制器。 */
async function ready(h:Session) {
  h.socket.emit('connect')
  assert.deepEqual(await h.read(),{hello:nonce})
  assert.equal(h.tracking.handle(pair).state,'unavailable')
  assert.equal(h.tracking.handle('begin').desk,'waiting')
  h.write({desk:nonce})
  assert.deepEqual(await h.read(),{ready:true})
  assert.equal(h.tracking.handle('begin').selection,'available')
  assert.equal(h.tasks(),0)
  assert.deepEqual(h.sent,[])
}

/** 受理工作区本人选择的双仓分工。附加条件留在本地，内存只发送原控制帧到提出写入，不提供审批结论。 */
async function proposal(h:Session,originalOrder=false) {
  await ready(h)
  const {tracking,db,org}=h
  assert.equal(tracking.handle(pair).selection,'bound')
  const chosen=tracking.handle(originalOrder?{...task,originalOrder:true}:task)
  assert.equal(chosen.selection,'confirmed')
  assert.equal(chosen.originalOrder,originalOrder?true:undefined)
  assert.equal(h.tasks(),1)
  assert.deepEqual(h.sent,[])
  // 本人独立发送。收到符合本次题号和尝试的许可后只递交表头与测试类别，不提供文件路径或命令。
  assert.equal(tracking.handle('begin').state,'checking')
  assert.deepEqual(await h.read(),{begin:true})
  h.write(offer)
  const {reserved:attemptId}=await h.read()
  assert.equal(typeof attemptId,'string')
  const proof={case:caseId,attemptId,links:{thread:'a'.repeat(64),turn:'b'.repeat(64),installation:'c'.repeat(64)}}
  h.write(proof)
  assert.deepEqual(await h.read(),{permitted:true})
  h.write({case:caseId,attemptId,progress:{seq:1,bytes:30}})
  assert.deepEqual(await h.read(),{seq:1,tracking:true})
  // 进度不能证明候选已受理。只有原提议成功登记申请后才进入工作总览决定。
  h.write({...proof,answer:{case:caseId,columns:['姓名','房间','电话'],test:'columns'}})
  assert.deepEqual(await h.read(),{offered:true})
  const record=db.prepare('SELECT scope,taskId,planVersion,developer FROM review_tasks').get()!
  const target={scopeId:String(record.scope),taskId:String(record.taskId),version:Number(record.planVersion)}
  const key={...target,stepId:String(record.developer)}
  assert.equal(org.handle({op:'visit',targetId:key.scopeId,requestId:randomUUID()}).view?.scope.id,key.scopeId)
  return {target,key,approval:()=>desk(h.auth.handle({op:'read',target:key,requestId:randomUUID()}))}
}

for(const reason of ['未监听','错握手','名额已改','原件已换','非空'])test('工作区首启项目禁用不影响原服务 '+reason,options,async t=>{
  const h=session(t)
  if(reason==='未监听')h.socket.destroy(Error('ENOENT'))
  else {
    h.socket.emit('connect')
    assert.deepEqual(await h.read(),{hello:nonce})
    // 只改本例账户设置、目录或操作，不取任何已用工作区。错误不允许回落到旧自动创建路径。
    if(reason==='名额已改')windowFor(h.db)({op:'queue',command:{kind:'capacity',expected:0,capacity:2}})
    if(reason==='原件已换')writeFileSync(h.repo.other,'姓名,电话,房间\n')
    if(reason==='非空') {
      // 未在组织窗口进入主会话时不能创建项目。按该窗口原身份与当前版本创建，防止用伪造版本替代非空回归。
      const send=windowFor(h.db),{id,revision}=send({op:'open'}).view!.scope
      send({op:'project',scopeId:id,revision,name:'虚构别组',botName:'小禾',engine:'Codex',skills:['项目跟进'],selection:[]})
    }
    h.write({desk:reason==='错握手'?'0'.repeat(48):nonce})
  }
  // 失败只撤销开发资格。重复开始不能造任务，主窗原有工作区仍可读。
  await delay(40)
  assert.ok(h.socket.destroyed)
  assert.deepEqual(h.tracking.handle('begin'),{state:'unavailable',bytes:0})
  assert.deepEqual(h.sent,[])
  assert.equal(h.tasks(),0)
  assert.ok(h.org.handle({op:'open',requestId:randomUUID()}).view)
})

test('工作区改备注使原许可失效，同一事件内不可重提旧提议',options,async t=>{
  const h=session(t),{approval,key}=await proposal(h)
  const old=approval()
  const edited=prior+'虚构后附行\n'
  writeFileSync(h.repo.file,edited)
  // 不等下一轮结算，立即重读并提交一条手工构造的意图。相同表头也不能授权另一个全件版本。
  const current=approval()
  const attempt=h.auth.handle({op:'propose',kind:'write',stamp:current.stamp,target:key,requestId:randomUUID()})
  assert.equal(current.entries[0].state,'expired')
  assert.deepEqual({available:current.available,newState:attempt.desk?.entries.at(-1)?.state,error:attempt.error},
    {available:[],newState:undefined,error:'REVISION_CONFLICT'})
  // 旧按钮提交和即时重新请求均不得留下第二份可执行操作。用户的编辑和未决计量继续保留。
  assert.equal(h.auth.handle(decide(old)).error,'REVISION_CONFLICT')
  assert.equal(history(h.db,key).length,1)
  assert.equal(h.starts.length,0)
  assert.equal(readFileSync(h.repo.file,'utf8'),edited)
  const end=performance.now()+3000
  while(h.tracking.handle('status').state==='approval'&&performance.now()<end)await delay(20)
  assert.equal(h.tracking.handle('status').state,'unknown')
  assert.equal(meterView(h.db,key.scopeId,key.taskId).occupied,1)
})

/** 所有分支从普通工作区收到的同一份原提议开始。只批准写入并等待真实回执，不给第二次操作隐含许可。 */
async function afterWrite(h:Session) {
  const view=await proposal(h)
  assert.equal(desk(h.auth.handle(decide(view.approval()))).entries[0].state,'approved')
  await h.starts.shift()!()
  assert.equal(readFileSync(h.repo.file,'utf8'),after)
  // 用同一面板真实可见的核对号申请测试或预览撤销。未确认时第二项不允许有任何执行。
  function ask(kind:'command'|'undo') {
    return desk(h.auth.handle({op:'propose',kind,stamp:view.approval().stamp,target:view.key,requestId:randomUUID()}))
  }
  return {...view,ask}
}

/** 回读同一次计量，确认停止仅结束这项工作，不启动命令、独立复核或新一轮提议。 */
async function stoppedAfterWrite(h:Session,reversed:boolean) {
  assert.deepEqual(await h.read(),{settled:'stopped'})
  const current=h.tracking.handle('status')
  assert.equal(current.state,'stopped')
  assert.equal(current.reversed,reversed?true:undefined)
  // 正反两份动作都不能直接构成交付。拒绝反向写入时仍须保留正向差异与原备注。
  assert.equal(readFileSync(h.repo.file,'utf8'),reversed?prior:after)
  assert.equal(h.starts.length,0)
  const view=queueView(h.db)
  assert.deepEqual([view.occupied,view.groups[0].budget.used],[0,1])
  assert.deepEqual(view.groups[0].rows.map(r=>r.attempts),[1,0])
  assert.ok(view.events.every(e=>e.label!=='提议通道失联'))
}

for(const allow of [true,false])test('普通工作区稳定等待独立反向申请，'+(allow?'真实撤销':'拒绝撤销')+'只结束原尝试',options,async t=>{
  const h=session(t),{ask,approval,key}=await afterWrite(h)
  const preview=ask('undo')
  await delay(600)
  // 第七候选在 250 毫秒轮询时会把撤销当作非法命令。保留静置检查，不能靠抢点通过。
  assert.equal(approval().entries[1].state,'pending')
  assert.equal(approval().stamp,preview.stamp)
  assert.equal(h.tracking.handle('status').state,'approval')
  const choice=decide(preview,allow)
  assert.equal(desk(h.auth.handle(choice)).entries[1].state,allow?'approved':'denied')
  // 重复原请求只读决定。反向动作必须持有与原写入不同的操作和回执编号。
  desk(h.auth.handle(choice))
  assert.equal(h.starts.length,Number(allow))
  if(allow)await h.starts.shift()!()
  await stoppedAfterWrite(h,allow)
  const [write,undo]=history(h.db,key)
  assert.equal(undo.originalId,write.id)
  assert.notEqual(undo.id,write.id)
  assert.equal(undo.originalReceipt,allow?write.receiptId:undefined)
  assert.equal(!!undo.receiptId,allow)
  if(allow)assert.notEqual(undo.receiptId,write.receiptId)
})

for(const allow of [true,false])test('独立撤销'+(allow?'写回':'被拒')+'后结算前外部编辑，只保留待核实且不重放',options,async t=>{
  const h=session(t),{ask,key}=await afterWrite(h)
  const action=decide(ask('undo'),allow)
  assert.equal(desk(h.auth.handle(action)).entries[1].state,allow?'approved':'denied')
  if(allow)await h.starts.shift()!()
  // 在同一事件循环中更改用户行，保留首行不动。撤销回执或拒绝决定不能替代结算时的整件核验。
  const expected=allow?prior:after
  assert.equal(readFileSync(h.repo.file,'utf8'),expected)
  const edited=expected+'虚构后加备注\n'
  writeFileSync(h.repo.file,edited)
  const end=performance.now()+3000
  while(h.tracking.handle('status').state==='approval'&&performance.now()<end)await delay(20)
  // 实际撤销与明确拒绝均只记发生的事实，外部修改后不宣布停止成功、不释放占用、不交复核。
  assert.equal(h.tracking.handle('status').state,'unknown')
  assert.equal(meterView(h.db,key.scopeId,key.taskId).occupied,1)
  assert.equal(readFileSync(h.repo.file,'utf8'),edited)
  const rows=history(h.db,key)
  assert.deepEqual(rows.map(item=>item.state),['succeeded',allow?'succeeded':'denied'])
  assert.equal(!!rows[1].receiptId,allow)
  assert.equal(h.starts.length,0)
  assert.deepEqual(h.sent,[])
})

for(const followUp of ['undo','command'] as const)test('拒测后另发待批 '+followUp+'，旧请求不能批准或重复创建',options,async t=>{
  const h=session(t),{ask,key,approval}=await afterWrite(h)
  const first=ask('command')
  assert.equal(first.allowFollowUp,true)
  const reject={...decide(first,false,'不使用本次命令。'),followUp}
  const next=desk(h.auth.handle(reject))
  // 新号只有待批状态，早先的拒绝记录不得抹掉。改意、双击和旧印记都不能产生第三个后续请求。
  assert.deepEqual(next.entries.map(row=>[row.kind,row.state]),[['write','succeeded'],['command','denied'],[followUp,'pending']])
  assert.equal(next.entries[1].reason,reject.reason)
  assert.equal(next.entries[1].decidedAt,next.entries[2].createdAt)
  assert.notEqual(next.entries[1].approvalId,next.entries[2].approvalId)
  assert.equal(next.entries[2].originalId,next.entries[0].approvalId)
  assert.equal(desk(h.auth.handle(reject)).stamp,next.stamp)
  assert.equal(h.auth.handle({...reject,followUp:followUp==='undo'?'command':'undo'}).error,'REQUEST_CONFLICT')
  assert.equal(h.auth.handle(decide(first,true)).error,'REVISION_CONFLICT')
  // 等待超过两次轮询再对新号作一次独立决定，命令只运行一次，反向分支不启动命令。
  await delay(600)
  assert.equal(h.starts.length,0)
  assert.equal(approval().stamp,next.stamp)
  assert.equal(desk(h.auth.handle(decide(next))).entries[2].state,'approved')
  await h.starts.shift()!()
  const rows=history(h.db,key)
  assert.equal(rows.length,3)
  assert.equal(rows[1].consumedAt,undefined)
  assert.equal(rows[2].originalReceipt,rows[0].receiptId)
  if(followUp==='undo')await stoppedAfterWrite(h,true)
  else {
    assert.deepEqual(await h.read(),{settled:'done'})
    assert.equal(rows[2].result?.exitCode,0)
    assert.equal(readFileSync(h.repo.file,'utf8'),after)
    assert.equal(queueView(h.db).groups[0].rows[1].attempts,0)
  }
})

test('写入、撤销或允许命令时不能夹带拒测后的新申请',options,async t=>{
  const h=session(t),{approval,key}=await proposal(h)
  const first=approval()
  for(const allow of [false,true]){
    assert.ok(h.auth.handle({...decide(first,allow),followUp:'undo'}).error)
    assert.equal(approval().stamp,first.stamp)
  }
  // 改动意图不消耗本次合法决定。原批准后另提的命令也不能在同意时再夹带撤销。
  desk(h.auth.handle(decide(first)))
  await h.starts.shift()!()
  const next=desk(h.auth.handle({op:'propose',target:key,kind:'command',stamp:approval().stamp,requestId:randomUUID()}))
  assert.ok(h.auth.handle({...decide(next,true),followUp:'undo'}).error)
  assert.equal(approval().stamp,next.stamp)
  const undo=desk(h.auth.handle({...decide(next,false),followUp:'undo'}))
  assert.ok(h.auth.handle({...decide(undo,false),followUp:'command'}).error)
  assert.equal(approval().stamp,undo.stamp)
  assert.equal(h.starts.length,0)
  desk(h.auth.handle(decide(undo,false)))
  await stoppedAfterWrite(h,false)
})

/** 额外样例仍只允许一次表头写入。核准命令之前只查印记、用途和引用，不让测试端绕过执行器发回结果。 */
async function sampleRequest(h:Session) {
  const {target,key,approval}=await proposal(h,true)
  const {db,auth,starts}=h
  assert.equal(db.prepare("SELECT json_extract(review,'$.snapshot.form.acceptance') a FROM plan_versions").get()?.a,originalOrderAcceptance)
  assert.ok(!String(db.prepare('SELECT body FROM queue_items WHERE step=?').get(key.stepId)?.body).includes('空房'))
  // 样例不应改变原写入的合法范围，也不应在写入完成时自动申请或启动命令。
  assert.equal(desk(auth.handle(decide(approval()))).entries[0].state,'approved')
  await starts.shift()!()
  assert.equal(readFileSync(h.repo.file,'utf8'),after)
  assert.equal(approval().entries.length,1)
  const prompt=desk(auth.handle({op:'propose',kind:'command',requestId:randomUUID(),target:key,stamp:approval().stamp}))
  // 逐项复查程序和批准对象，不以新增文案代替真实命令选择。
  assert.deepEqual(prompt.entries[1].args,checker(true).args)
  assert.notDeepEqual(prompt.entries[1].args,checker().args)
  assert.match(prompt.entries[1].impact,/虚构空房间号样例/)
  assert.equal(starts.length,0)
  return {target,key,approval,prompt}
}

test('原列序错位由实际进程判定，失败暂停独立复核，写入和一次计量保留',options,async t=>{
  const h=session(t),{key,prompt,approval}=await sampleRequest(h)
  const {auth,starts,db}=h
  assert.equal(desk(auth.handle(decide(prompt))).entries[1].state,'approved')
  await starts.shift()!()
  // 服务端轮询前后均不得再给一次命令或撤销，不能把失败掩盖成完成。
  assert.deepEqual(approval().available,[])
  assert.deepEqual(await h.read(),{settled:'failed'})
  assert.equal(h.tracking.handle('begin').state,'failed')
  assert.deepEqual(approval().available,[])
  const [write,command]=history(db,key)
  assert.ok(write.receiptId&&command.receiptId&&command.originalReceipt===write.receiptId)
  assert.equal(command.result?.exitCode,1)
  assert.equal(command.result?.output,misplaced)
  assert.equal(command.result?.version,write.result?.version)
  // 同一受限子进程使用本轮构造的对齐列序对照。正例只在测试内存，不提交给项目、回填历史或复用审批。
  const control:LocalResult={...command.result!,started:false,exitCode:undefined,output:''}
  const line='姓名,房间,电话'
  const result=await runCheck(command.spec,line,checker(true).identity,control,line)
  assert.equal(control.exitCode,0)
  assert.ok(control.started&&result.includes('房间为空'))
  assert.throws(()=>sampleOutcome(write.spec.patch,{...command.result!,exitCode:0}),/OUTCOME_UNKNOWN/)
  assert.throws(()=>sampleOutcome(write.spec.patch,{...command.result!,output:result}),/OUTCOME_UNKNOWN/)
  // 对照命令不应落入原工作区。明确失败依旧计入已用次数，仅释放名额，依赖项没有任何尝试。
  const view=queueView(db)
  assert.equal(view.occupied,0)
  assert.equal(view.groups[0].budget.used,1)
  assert.deepEqual(view.groups[0].rows.map(r=>[r.status,r.attempts]),[['失败',1],['已暂停',0]])
  assert.equal(view.events.filter(e=>e.label==='开发测试未通过').length,1)
  assert.ok(view.events.every(e=>!e.label.includes('模拟')))
  assert.equal(h.db.prepare('SELECT count(*) n FROM review_versions').get()?.n,0)
  assert.equal(readFileSync(h.repo.file,'utf8'),after)
  assert.deepEqual(h.sent,[])
})

test('真实失败后新增无目录任职，原卡重核差异才改分工，旧许可和旧尝试不能给新版使用',options,async t=>{
  const h=session(t),{key,prompt}=await sampleRequest(h)
  const {auth,starts,db}=h,{scopeId,taskId}=key
  const allowed=decide(prompt)
  desk(auth.handle(allowed))
  await starts.shift()!()
  assert.deepEqual(await h.read(),{settled:'failed'})
  // 新任职授予项目跟进能力，不授予任何目录，更不能借用前任已执行的写入或命令。
  const send=windowFor(db,scopeId)
  const {revision}=send({op:'visit',targetId:scopeId}).view!.scope
  const view=send({op:'appoint',scopeId,revision,botName:'小桐',engine:'Codex',skills:['项目跟进']}).view!
  const added=view.posts.find(p=>p.name==='小桐')!
  const {submit,edit}=plans(send,scopeId)
  const draft=edit(submit({kind:'inspect',entry:'project',scopeId,taskId}).model!,{kind:'rebase'}).model!
  const {form}=draft
  Object.assign(form.steps[0],{postId:added.id,resourceIds:[],input:'仅核对虚构空房时电话的位置，不操作文件。'})
  // 重新核对分工只产生预览，旧步骤和本地差异留在旧版，不得隐式启用无目录步骤。
  const checked=edit(draft,{kind:'review',form}).model!
  assert.equal(queueView(db).groups[0].version,1)
  assert.equal(edit(checked,{kind:'confirm',reviewId:checked.reviewId!}).version,2)
  const group=queueView(db).groups[0]
  assert.equal(group.taskId,taskId)
  assert.equal(group.budget.used,1)
  // queue_live 只投影有效任务，不能把两笔归档项也算成待执行。原件中应恰有两版四项，不可丢掉旧尝试。
  assert.deepEqual(group.rows.map(row=>[row.executor,row.attempts]),[['小桐',0],['阿宁',0]])
  assert.equal(db.prepare('SELECT count(*) n FROM queue_items WHERE taskId=?').get(taskId)?.n,4)
  assert.equal(db.prepare('SELECT count(*) n FROM org_work WHERE active=0').get()?.n,2)
  assert.ok(auth.handle({...allowed,requestId:randomUUID()}).error)
  assert.equal(starts.length,0)
  assert.equal(history(db,key).length,2)
  assert.equal(readFileSync(h.repo.file,'utf8'),after)
})

for(const reason of ['拒测','撤权','断开','原件漂移'])test('附加样例不可把'+reason+'作为测试失败',options,async t=>{
  const h=session(t),{key,prompt}=await sampleRequest(h)
  const {db,auth,starts}=h
  const next=desk(auth.handle(decide(prompt,reason!=='拒测')))
  if(reason==='拒测'){
    assert.equal(next.entries[1].state,'denied')
    assert.deepEqual(await h.read(),{settled:'stopped'})
  }else {
    // 原件和在任权限在异步领取前变化，已授权不表示已启动。断开也不能用批准响应替代真实回执。
    if(reason==='断开')h.socket.destroy()
    if(reason==='原件漂移')writeFileSync(h.repo.file,after+'虚构改动\n')
    if(reason==='撤权')db.prepare('UPDATE org_work SET active=0 WHERE id=?').run(key.stepId)
    if(reason!=='断开')await starts.shift()!()
    const end=performance.now()+2500
    while(h.tracking.handle('status').state==='approval'&&performance.now()<end)await delay(20)
    assert.equal(h.tracking.handle('status').state,'unknown')
    assert.equal(meterView(db,key.scopeId,key.taskId).occupied,1)
  }
  // 原写入保留一份结果，后续动作没有有效命令回执，开发也不能被声称通过或测试失败。
  assert.equal(history(db,key)[1].receiptId,undefined)
  assert.equal(db.prepare("SELECT count(*) n FROM queue_attempts WHERE state IN ('failed','done')").get()?.n,0)
  assert.deepEqual(h.sent,[])
})

test('原提议两次待批共用等待提示，不能覆盖别处提示或附加给其它尝试',options,async t=>{
  const h=session(t)
  const {approval}=await proposal(h)
  const desk=approval(),reply={requestId:randomUUID(),desk}
  const shown=h.tracking.explainDeadline(reply)
  // 只改显示，不得把印记、原过期时间或可用操作换成另一批事实。
  assert.equal(shown.desk?.notice,'收到提议后，写入和测试共用 100 秒。单项申请的有效期不会延长等待，超时后请回原任务核实。')
  assert.deepEqual({...shown.desk,notice:''},desk)
  assert.equal(desk.notice,'')
  // 重开、错尝试或进入终态时应原样返回。保留已有提示，错误结果不会被补成权限回执。
  for(const other of [{...desk,attemptId:randomUUID()},{...desk,notice:'待核实'}]){
    const sample={...reply,desk:other}
    assert.equal(h.tracking.explainDeadline(sample),sample)
  }
  const stopped=h.auth.handle(decide(desk,false))
  assert.equal(h.tracking.explainDeadline(stopped),stopped)
  assert.deepEqual(await h.read(),{settled:'stopped'})
  assert.equal(h.tracking.explainDeadline(reply),reply)
})

test('工作区只由原服务结算明确拒绝，外层无 verify 命令',options,async t=>{
  const h=session(t)
  const {approval}=await proposal(h)
  assert.equal(desk(h.auth.handle(decide(approval(),false))).entries[0].state,'denied')
  assert.deepEqual(await h.read(),{settled:'stopped'})
  assert.equal(h.tracking.handle('status').state,'stopped')
  assert.equal(h.starts.length,0)
})

for(const interruption of ['断开','越序'])test('工作区审批期间'+interruption+'不得替本人决定或再领一次',options,async t=>{
  const h=session(t)
  const {target,approval}=await proposal(h)
  // 旧审批页在通道消失时仍可能开着。失联前先保存本次有效核对号，之后只用于核实旧决定遭拒。
  const original=approval(),before=h.changes.length
  assert.equal(original.entries[0].state,'pending')
  if(interruption==='断开')h.socket.destroy()
  else h.write({verify:true})
  // 等待真实尝试已被原服务登记失联，不能仅用通道关闭状态当作核实结果。
  const state=()=>h.db.prepare('SELECT state FROM queue_attempts').get()?.state
  const end=performance.now()+2500
  while(state()!=='unknown'&&performance.now()<end)await delay(30)
  assert.equal(state(),'unknown')
  assert.equal(h.tracking.handle('begin').state,'unknown')
  // 数据库触发器先撤许可，再通知同项目重读。其它项目不能收到申请提示，过期的旧核对号不能再被答复。
  assert.deepEqual(h.changes.slice(before),[{scope:target.scopeId,count:0,committed:true}])
  assert.equal(approval().entries[0].state,'expired')
  const previous={requestId:randomUUID(),desk:original}
  assert.equal(h.tracking.explainDeadline(previous),previous)
  assert.equal(h.auth.handle(decide(original,true)).error,'REVISION_CONFLICT')
  // 原生已启动，确认前的断管不退款。外层即使沿旧 bench 发送 verify，也不会领取写入和测试。
  assert.equal(meterView(h.db,target.scopeId,target.taskId).used,1)
  assert.equal(h.db.prepare('SELECT count(*) n FROM auth_decisions').get()?.n,0)
  assert.equal(h.db.prepare('SELECT count(*) n FROM queue_attempts').get()?.n,1)
  assert.deepEqual(h.sent,[])
  assert.equal(h.starts.length,0)
})

/** 只经原操作页核准两次执行，确认两份回执后提交两条退回意见。控制端尚未应答，供本例独立修改当批证据。 */
async function providingExample(h:Session) {
  const {target,key,approval}=await proposal(h)
  const {auth,reviews,starts}=h
  assert.equal(desk(auth.handle(decide(approval()))).entries[0].state,'approved')
  await starts.shift()!()
  // 一笔已写入不能计作两笔审批。等过一次真实服务查询，确认不会自行补申请或发出完成。
  await delay(300)
  assert.deepEqual(h.sent,[])
  assert.equal(approval().entries[0].state,'succeeded')
  const prompt=desk(auth.handle({op:'propose',kind:'command',requestId:randomUUID(),target:key,stamp:approval().stamp}))
  assert.equal(desk(auth.handle(decide(prompt))).entries[1].state,'approved')
  await starts.shift()!()
  assert.deepEqual(await h.read(),{settled:'done'})
  // 本人退回后才可独占提供本批用例。测试用内存控制端代替无调试启动器，没有发出真实模型请求。
  const read=async()=>checked(await reviews.handle({op:'read',requestId:randomUUID(),target}))
  const act=async(op:'prepare'|'return'|'resolve'|'test'|'submit'|'accept',value='')=>
    checked(await reviews.handle(command(await read(),op,value)))
  await act('prepare')
  const back=await act('return',projectReturn)
  const providing=reviews.handle({...command(back,'prepare'),provideExample:true,compareColumns:true})
  assert.deepEqual(await h.read(),{example:true})
  writeFileSync(h.repo.extra,exportExample,{flag:'wx'})
  return {target,act,providing}
}

for(const damage of ['原件','退回'])test('工作区独占提供补样期间'+damage+'变化，不生成二版且不重发',options,async t=>{
  const h=session(t)
  const {target,providing}=await providingExample(h)
  if(damage==='原件')writeFileSync(h.repo.other,'姓名,电话,房间\n')
  else h.db.prepare("UPDATE review_events SET digest='bad' WHERE op='return'").run()
  // 仅当批样本文件已由外层写出，不能以收到肯定回包或文件存在代替原退回单据与双仓当前现场。
  h.write({provided:true})
  assert.equal((await providing).error,damage==='原件'?'SOURCE_CHANGED':'OUTCOME_UNKNOWN')
  assert.equal(h.db.prepare('SELECT count(*) n FROM review_versions').get()?.n,1)
  assert.equal(meterView(h.db,target.scopeId,target.taskId).used,1)
  assert.deepEqual(h.sent,[])
})

test('工作区无调试双仓分步交付，服务独立核实写测后才允许本人补样和复核',options,async t=>{
  const h=session(t)
  const {target,act,providing}=await providingExample(h)
  h.write({provided:true})
  assert.deepEqual(checked(await providing).available,['resolve'])
  await act('resolve','01')
  const tested=await act('test')
  // 独立回执须经新的尝试和本次核权。仅以合成意见验证管道，不将离线结果计为两次挑战或一次真实复核。
  const request=command(tested,'handoff')
  assert.ok(request.op==='handoff')
  const receiving=h.handoff({...request,manualReview:true})
  const {review}=await h.read()
  const {attemptId}=review as {attemptId:string}
  h.write({check:attemptId,sequence:1})
  assert.deepEqual(await h.read(),{eligible:true,sequence:1})
  const links={installation:'1'.repeat(64),session:'2'.repeat(64),turn:'3'.repeat(64)}
  h.write({opinion:{attemptId,status:'candidate',columns:true,empty:true,links}})
  assert.deepEqual(await h.read(),{status:'reviewed'})
  assert.deepEqual(checked(await receiving).available,['resolve'])
  // 只有当前版两项均核对后才提交并验收，独立复核不替本人决定，额度仍是提议、补测与复核各一次。
  await act('resolve','02')
  await act('submit')
  assert.equal((await act('accept')).versions[1].stage,'accepted')
  const usage=meterView(h.db,target.scopeId,target.taskId)
  assert.deepEqual([usage.used,usage.held,usage.occupied],[3,0,0])
  assert.deepEqual(h.sent,[])
})
