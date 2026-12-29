import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {lstatSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {Channel} from '../desktop/channel'
import {exitImpact} from '../desktop/exitImpact'
import {OrganizationQuestion} from '../desktop/organizationQuestion'
import {OrganizationService} from '../desktop/organization'
import {revokePost,scopeOf} from '../desktop/orgRecords'
import {LiveCodex} from '../desktop/providers/liveCodex'
import {ProviderInstances} from '../desktop/providers/registry'
import {questionProvider} from '../desktop/providers/questions'
import {Records} from '../desktop/records'
import {initializeReview} from '../desktop/reviewRecords'
import type {OrganizationQuestionAddress} from '../shared/organizationQuestion'
import {memoryPipe} from './w20ContextQuestion'
import {exitPipe,exitQuestion} from './w20ExitPipe'

const meter={op:'meter',status:200,elapsedMs:23,requestBytes:300,responseBytes:400,tokens:null}

/** 每例单独新建与实装相同的空库。只关闭本例创建的连接，回收前确认物理目录未被替换。 */
function workspace(t:TestContext) {
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-exit-scope-'))
  const identity=lstatSync(root,{bigint:true})
  const opened:Records[]=[]
  t.after(()=>{
    for (const record of opened) if(record.db.isOpen) record.db.close()
    const current=lstatSync(root,{bigint:true})
    assert.ok(root===realpathSync.native(root)&&identity.dev===current.dev&&identity.ino===current.ino)
    rmSync(root,{recursive:true})
  })
  return ()=>{
    const record=new Records(root,{initialize:initializeReview,delivery:true})
    opened.push(record)
    return record
  }
}

/** 每一连接重建主窗订阅，不保留之前的四证及回调。原请求带原修订才能查回执。 */
function windowPort(records:Records,providers:ProviderInstances) {
  const api=new Channel(records,questionProvider(providers,records))
  const {scopeId,chatId,revision,permission,skillRevision}=records.locate()
  const address={scopeId,chatId,viewId:randomUUID(),revision}
  /** 用当前订阅修订递交独立操作，仅在查原回执时才由 fields 带回旧请求号及修订。 */
  function send(op:string,fields:object={}) {
    const result=api.handle({op,...address,requestId:randomUUID(),...fields})
    if (result.accepted!==undefined) address.revision=result.accepted
    return result
  }
  /** 将虚构题存为本机草稿后取得真实核对号。投递只引用它，不允许在确认时替换正文。 */
  function prepare(body:string) {
    assert.ok(send('draft.save',{body,engine:''}).accepted)
    const reviewId=send('chat.check',{permission,skillRevision}).review?.delivery?.id
    assert.ok(reviewId)
    return {requestId:randomUUID(),revision:address.revision,reviewId}
  }
  return {send,prepare,close(){api.close();providers.close();records.db.close()}}
}

/** 使用正式受理、四证、注册表和守卫，只有宿主帧为本机合成。终帧故意延后以观察关窗后回报。 */
async function session(t:TestContext) {
  const open=workspace(t),records=open(),h=memoryPipe(),providers=new ProviderInstances()
  let disconnect!:()=>void,finish!:(frame:object)=>void
  const late=new Promise<object>(resolve=>{finish=resolve})
  const permissions:object[]=[]
  // 握手依旧走 LiveCodex 的同一批次。测试仅延迟回答，不能预写已受理的问答或跳过守卫。
  const connect=exitPipe(records,closed=>{
    disconnect=closed
    return {...h.pipe,next:()=>h.frames.length?h.pipe.next():late}
  },entry=>permissions.push(entry))
  const host=new LiveCodex(records,providers,connect,()=>{})
  const ui=windowPort(records,providers)
  const marker='LOST-'+randomBytes(6).toString('hex').toUpperCase()
  // 本地四证对照必须同批准备完成，等待一个事件循环让注册表处理所有合成帧。
  assert.ok(ui.send('view.subscribe').snapshot)
  assert.equal(host.status(true).state,'checking')
  await setImmediate()
  assert.equal(host.status().state,'ready')
  return {h,ui,host,open,records,marker,permissions,connect,disconnect:()=>disconnect(),
    finish:()=>finish({op:'answer',answer:{text:marker+'这条迟到答复不得入账。',citations:[]}})}
}

for (const path of ['停止跟踪','失联','关窗']) test('T12 个人问答已受理后'+path+'，迟到完整答复和原请求不能改写本地片段',async t=>{
  const {h,ui,host,open,records,marker,permissions,connect,disconnect,finish}=await session(t)
  const intent=ui.prepare(exitQuestion(marker))
  h.frames.push(h.guard(),{op:'delta',text:marker},meter)
  const sent=ui.send('chat.send',intent)
  assert.ok(sent.accepted)
  // 投递后明确观察到第一段文本与原受理号，不能把尚未送题就断管算成在途丢失。
  await setImmediate()
  const prior=ui.send('chat.history').history!.items[0]
  assert.ok(prior.state==='running'&&prior.text===marker&&prior.requestId===intent.requestId)
  assert.equal(host.status().state,'busy')
  assert.equal(exitImpact(records).unknown,1)
  assert.equal(permissions.length,1)
  // 许可只发一次。管道丢失后即使收齐合法终帧也不能绕过原回调的归属核验。
  if (path==='停止跟踪') assert.equal(ui.send('chat.stopTracking',{attemptId:prior.attemptId}).history?.items[0].state,'unknown')
  if (path==='失联') {
    disconnect()
    finish()
    await setImmediate()
    assert.equal(ui.send('chat.history').history?.items[0].state,'unknown')
  }
  // 关窗场景在真实终帧前关闭服务。重开另用全新的注册表，没有可沿用的原生客户端和收件订阅。
  ui.close()
  assert.ok(h.state.closed)
  const next=open(),back=windowPort(next,new ProviderInstances())
  try {
    const restored=back.send('view.subscribe',{lookup:intent.requestId})
    assert.equal(restored.accepted,sent.accepted)
    if(path!=='失联')finish()
    await setImmediate()
    // 重开只查同一条受理；重新发送旧标识只能查回执，换标识重用本次核对必须拒绝。
    const repeated=back.send('chat.send',intent)
    assert.equal(repeated.accepted,sent.accepted)
    assert.equal(back.send('chat.send',{...intent,requestId:randomUUID()}).error,'REQUEST_CONFLICT')
    // 不仅比较总数，还比较原尝试、内容、状态与占用，排除回执被新尝试替换后看似恢复。
    const items=back.send('chat.history').history!.items
    assert.deepEqual(items,restored.history!.items)
    assert.ok(items.length===1&&items[0].attemptId===prior.attemptId&&items[0].text===marker&&items[0].state==='unknown')
    assert.equal(exitImpact(next).unknown,1)
    assert.equal(next.locate().pending,1)
    // 受理与外发分账。一次本地领取对应五次合成放行，其中前四次只用于验证。
    assert.deepEqual(next.db.prepare('SELECT id,state,calls FROM attempts').all().map(row=>({...row})),
      [{id:prior.attemptId,state:'unknown',calls:1}])
    assert.throws(()=>connect(()=>{}),/ASK_USED/)
    assert.deepEqual(h.commands.map(frame=>'op' in frame&&frame.op),['verify','allow','allow','allow','allow','ask','allow'])
  } finally {back.close()}
})

test('T12 原核对到期不得再受理，不得清稿或隐式重验',async t=>{
  const {ui,h,host,records,marker}=await session(t)
  const body=exitQuestion(marker),intent=ui.prepare(body)
  // 只在本测试进程模拟本批有效期的闭区间端点，不改系统时钟或产品的两分钟约束。
  t.mock.method(Date,'now',()=>h.binding.verifiedAt+120000)
  assert.equal(host.status().state,'idle')
  assert.ok(ui.send('chat.send',intent).reason)
  assert.equal(records.locate().draft.body,body)
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  assert.equal(h.commands.length,5)
  ui.close()
})

test('T12 专案出站拒绝其他问题，普通题不签发第五次许可',async t=>{
  const {ui,h,permissions,records,marker}=await session(t)
  const intent=ui.prepare(exitQuestion(marker)+'额外的内容')
  const result=ui.send('chat.send',intent)
  // 专案约束在出站前生效，因此本地受理仍在，额外内容没有进入模拟接收端。
  assert.ok(result.accepted)
  await setImmediate()
  assert.equal(permissions.length,0)
  assert.equal(h.commands.length,5)
  assert.equal(exitImpact(records).unknown,1)
  ui.close()
})

/** 组织未决与项目队列独立计数。用服务入口建立任期和草稿，再用内存管道产生真实的本地受理。 */
test('T12 只统计有权查看的任职问答，重开、完成和撤权不会重复记入退出清单',async t=>{
  const open=workspace(t),records=open(),org=new OrganizationService(records.db)
  let view=org.handle({op:'open',requestId:randomUUID()}).view!
  /** 每条本地组织操作经原服务核对任期和版本，不把原任期的草稿借给私聊。 */
  function save(op:string,fields:object) {
    const result=org.handle({op,scopeId:view.scope.id,revision:view.scope.revision,requestId:randomUUID(),...fields})
    assert.ok(result.view&&!result.error)
    view=result.view
  }
  save('project',{name:'虚构纸船',botId:'research',skills:['项目跟进'],engine:'Codex',selection:[]})
  const {termId,postId,leadRevision}=view.terms[0]
  assert.ok(postId)
  // 相同成员的负责人任期和私聊分别完成与失联，只有后者保留未决。
  save('draft',{termId,postId,leadRevision,body:'虚构问答甲',override:''})
  save('draft',{postId,body:'虚构问答乙',override:''})
  const scopeId=view.scope.id
  let pipe=memoryPipe()
  const driver=new OrganizationQuestion(org,records,true,()=>pipe.pipe)
  for(const term of [{termId,leadRevision},{}]) {
    const address:OrganizationQuestionAddress={postId,scopeId,revision:view.scope.revision,...term}
    assert.equal(exitImpact(records).unknown,0)
    assert.equal(driver.handle({op:'verify',address,selected:[]}).state,'checking')
    await setImmediate()
    // 正常结案后应从清单移除；如先解绑，即使迟到相同终帧也仍是原任职的未决记录。
    const state=driver.handle({op:'status',address})
    assert.ok(state.state==='ready')
    pipe.frames.push(pipe.guard(),meter,{op:'answer',answer:{text:'虚构纸船',citations:[]}})
    assert.equal(driver.handle({op:'send',address,ticket:state.ticket,fictional:true}).state,'busy')
    assert.equal(exitImpact(records).unknown,1)
    // 模拟主窗解绑，禁止等待中的许可或完成事件跨到下个任期。
    if (!('termId' in term)) driver.detach()
    await setImmediate()
    assert.equal(exitImpact(records).unknown,'termId' in term?0:1)
    driver.detach()
    pipe=memoryPipe()
  }
  driver.close()
  records.db.close()
  // 同库另建服务后只看清单，核对两次均无新增数据库写入或模型连接。
  const back=open(),reopened=new OrganizationQuestion(new OrganizationService(back.db),back,false,()=>{throw Error('禁止自动重连')})
  const changes=()=>back.db.prepare('SELECT total_changes() n').get()?.n
  const baseline=changes()
  for (let i=0;i<2;i++) assert.equal(exitImpact(back).unknown,1)
  assert.equal(changes(),baseline)
  // 仅撤销新库里的这一次任职，未决原记录仍保留，但新任职的退出页无权看它。
  revokePost(back.db,scopeOf(back.db,scopeId),postId)
  assert.equal(exitImpact(back).unknown,0)
  assert.equal(back.db.prepare('SELECT count(*) n FROM organization_answers WHERE answer IS NULL').get()?.n,1)
  reopened.close()
})
