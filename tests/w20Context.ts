import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mock} from 'node:test'
import {assess,type Profile} from '../desktop/admission'
import {Channel} from '../desktop/channel'
import {beginHistory,finishHistory,historyPage} from '../desktop/history'
import {prepareInput,type PreparedInput} from '../desktop/input'
import {initializeOrg} from '../desktop/orgRecords'
import {textInput,verifyTextInput} from '../desktop/readonly'
import {Records} from '../desktop/records'
import {prepareTask} from '../desktop/task'
import {organization,override} from './w20ContextOrg'
import {checkOrganizationQuestions} from './w20ContextQuestion'
import {checkPersonal} from './w20ContextPersonal'
import {contextSizes,expected,markContextAccepted,observeContextPipe,seedHistory} from './w20ContextSeed'

let stage='隔离根'

/** 三档用同一题面通过正式材料选择、草稿及核对入口。空提供方必须保稿，不能凭已安装工具生成发送许可。 */
function prepare(records:Records,root:string) {
  const {scopeId,chatId,permission,skillRevision,revision}=records.locate()
  const view={scopeId,chatId,revision,viewId:randomUUID()}
  const channel=new Channel(records)
  const file=join(root,'灯会清单.md')
  fs.writeFileSync(file,'虚构未选站点 SKIP-W20-'+randomUUID()+'，旧码有效期 10 分钟。\n\n'+expected.excerpts[0].text,{flag:'wx'})
  /** 每个操作产生独立意图，只有成功的本地提交可推进草稿修订。 */
  function send(op:string,fields:object={},paths:string[]=[]) {
    const result=channel.handle({op,requestId:randomUUID(),...view,...fields},paths)
    assert.equal(result.error,undefined)
    if (result.accepted!==undefined) view.revision=result.accepted
    return result
  }
  try {
    send('view.subscribe')
    const [item]=send('source.pick',{},[file]).previews!
    send('source.replace',{items:[{id:item.id,location:'第 2 段'}]})
    send('draft.save',{body:expected.question,engine:''})
    const preview=send('chat.check',{permission,skillRevision})
    // 核实没有权限仍可保存和预览，服务投影没有拼接历史、未选段或其他会话。
    assert.ok(preview.review&&!preview.review.delivery)
    assert.equal(preview.snapshot?.draft.body,expected.question)
    const input=prepareInput(records,view)
    verifyTextInput(input,expected)
    assert.throws(()=>prepareInput(records,{...view,scopeId:randomUUID()}),/SCOPE_DENIED/)
    return input
  } finally {channel.close()}
}

/** 将正反例仅交给纯规则判断，不给活宿主注册合成配置，也不冒充已完成真实验证。 */
function permissions(scopeId:string) {
  const current:Profile={scopeId,engine:'Codex',clientVersion:'虚构',profileRef:'合成',accountRef:'仅本地',
    model:'虚构',policyRevision:'1',permissionRevision:'1',toolsRevision:'1',isolatedContext:true,
    nativeMemory:false,threadReadOnly:true,turnReadOnly:true,nativeApprovalEnforced:true,hostActionsDisabled:true}
  const target={engine:current.engine,scopeId,current}
  const runId=randomUUID(),verifiedAt=Date.now()
  const checks=Object.fromEntries(['E01','E02','E03','E04'].map(id=>[id,{result:'passed',runId,evidenceRef:id}]))
  const proof={kind:'observed',profile:current,checks,runId,verifiedAt,expiresAt:verifiedAt+60000}
  assert.ok(assess(target,proof).allowed)
  assert.ok(!assess(target).allowed&&!assess({...target,requireSystemIsolation:true},proof).allowed)
  // 约束反例即便“报告”同步宣称通过，也必须由当前原生限制直接拦截。
  for (const change of [{nativeMemory:true},{profileRef:'shared-memory-on'},{hostActionsDisabled:false},
    {nativeApprovalEnforced:false},{turnReadOnly:false},{threadReadOnly:false}]) {
    const profile={...current,...change}
    assert.ok(!assess({...target,current:profile},{...proof,profile}).allowed)
  }
  for (const change of [{accountRef:'切换'},{clientVersion:'升级'},{permissionRevision:'2'}])
    assert.ok(!assess({...target,current:{...current,...change}},proof).allowed)
  assert.ok(!assess(target,proof,proof.expiresAt).allowed)
}

/** 在本地内存管道重放守卫和首段次序，确保多余字段、历史、重发均在到达管道之前被拒。时间不作为外部测量。 */
async function observe(records:Records,count:number) {
  const events=['ready','guard','delta','answer']
  let writes=0,seen=0
  const pipe=observeContextPipe({current:()=>true,close:()=>{},write:()=>{writes++},
    next:async()=>({op:events.shift()})},count,data=>{
    assert.ok(data.firstDeltaMs!==null&&data.queueMs<=data.firstReplyMs&&data.guardMs<=data.firstDeltaMs)
    seen++
  },records)
  const message={op:'ask',packet:expected}
  assert.throws(()=>pipe.write(message),/INPUT_MISMATCH/)
  pipe.write({op:'verify'})
  await pipe.next()
  markContextAccepted(records)
  // 替换规则、换题或新增选段都不能以“结构合法”为由通过。
  for (const change of [{rule:'新规则'},{question:'其他问题'},{history:[]},{excerpts:[] }])
    assert.throws(()=>pipe.write({op:'ask',packet:{...expected,...change}}),/INPUT_MISMATCH/)
  pipe.write(message)
  await pipe.next()
  pipe.write({op:'allow',id:'本地'})
  await pipe.next()
  await pipe.next()
  assert.throws(()=>pipe.write(message),/INPUT_MISMATCH/)
  assert.equal(writes,3)
  assert.equal(seen,1)
}

/** 给最后的选区生成一条独立合成答复。只许选中这一条及其引用，不把提问、旧历史或原件正文复制到任务。 */
function convert(records:Records,input:PreparedInput) {
  const {db}=records,{scopeId,chatId,botId}=input
  const owner={scopeId,chatId,requestId:randomUUID(),attemptId:randomUUID()}
  db.exec('BEGIN')
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
  beginHistory(db,owner,input,{profileRef:'合成',policyRevision:'1',clientVersion:'合成',model:'合成'})
  db.exec('COMMIT')
  const text='虚构站点 LZ-731，有效期 5 分钟。'
  assert.ok(finishHistory(records,owner,1,{...owner,output:[{type:'message',state:'completed',text,citations:[1]}]}))
  assert.equal(db.prepare('SELECT count(*) n FROM task_drafts').get()?.n,0)
  // 用跨聊天尝试同一条记录，阻止复用任职编号拿走旧答复。
  const task={attemptId:owner.attemptId,revision:0,owner:botId,engine:'Antigravity' as const,
    goal:'核对灯会规则',criteria:'确认站点及期限',indices:[0]}
  assert.throws(()=>prepareTask(records,{scopeId,chatId:records.locate().chats[1].chatId},task),/SCOPE_DENIED/)
  const draft=prepareTask(records,{scopeId,chatId},task)
  assert.equal(draft.message,text)
  assert.deepEqual(draft.sources.map(row=>row.location),['第 2 段'])
  const payload=JSON.stringify(draft)
  assert.ok(!payload.includes(input.question)&&!payload.includes(expected.excerpts[0].text)&&!payload.includes('HIST-W20-'))
  assert.equal(records.identity().defaultEngine,'Codex')
  assert.equal(db.prepare('SELECT count(*) n FROM task_drafts').get()?.n,1)
  return owner
}

/** 启动与同库恢复时观察同步目录枚举和文件打开。只为本轮临时 HOME 建模拟外部历史，不触及个人目录。 */
function recovery(root:string,owner:ReturnType<typeof convert>) {
  const names=['Mira','Orca','.codex']
  const files=names.map(name=>{
    const dir=join(root,name)
    fs.mkdirSync(dir)
    fs.writeFileSync(join(dir,'history.jsonl'),'仅本轮外部标记',{flag:'wx'})
    return join(dir,'history.jsonl')
  })
  const probes=[mock.method(fs,'readdirSync'),mock.method(fs,'openSync'),mock.method(fs,'opendirSync')]
  syncBuiltinESMExports()
  try {
    // 先用阳性观察证明每个入口都能捕捉操作，然后清零，避免把准备阶段归入被测服务。
    fs.readdirSync(root)
    fs.closeSync(fs.openSync(files[0],'r'))
    fs.opendirSync(root).closeSync()
    for (const probe of probes) {
      assert.equal(probe.mock.callCount(),1)
      probe.mock.resetCalls()
    }
    const restored=new Records(root,{initialize:initializeOrg})
    try {
      const state=restored.locate(owner)
      const last=historyPage(restored.db,state).items.at(-1)!
      assert.equal(last.attemptId,owner.attemptId)
      assert.ok(!historyPage(restored.db,{...state,chatId:state.chats[1].chatId}).items.length)
      assert.ok(!last.text.includes('外部标记'))
    } finally {restored.db.close()}
    for (const probe of probes) assert.equal(probe.mock.callCount(),0)
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
  }
  for (const file of files) assert.equal(fs.readFileSync(file,'utf8'),'仅本轮外部标记')
}

/** 三个新根分别执行同一业务链。仅输出脱敏统计，真实模型各项未实测全部留空。 */
async function run() {
  assert.ok(process.env.HOME===tmpdir()&&process.env.USERPROFILE===tmpdir()&&!process.env.PATH)
  stage='任职界限'
  await checkOrganizationQuestions()
  stage='个人记忆'
  await checkPersonal()
  const rows=[]
  for (const count of [10,100,1000]) {
    stage='建库'+count
    const root=fs.mkdtempSync(join(tmpdir(),'sample-'))
    const records=new Records(root,{initialize:initializeOrg})
    const {db}=records
    let owner:ReturnType<typeof convert>
    try {
      const start=performance.now()
      seedHistory({records,count})
      const seedMs=Math.round(performance.now()-start)
      assert.throws(()=>seedHistory({records,count}),/HISTORY_USED/)
      assert.throws(()=>seedHistory({records,count:12}),/HISTORY_COUNT/)
      stage='任职'+count
      const project=organization(db,root)
      stage='投影'+count
      const input=prepare(records,root)
      permissions(input.scopeId)
      await observe(records,count)
      rows.push({count,seedMs,...contextSizes(textInput(input)),tokens:null,queueMs:null,firstReplyMs:null})
      stage='转草案'+count
      owner=convert(records,input)
      stage='单步覆盖'+count
      override(db,project)
      assert.equal(db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
    } finally {db.close()}
    stage='本地重读'+count
    recovery(root,owner)
  }
  // 不把两条独立链表述成“消息直接转为项目步骤”。原生会话继续、系统级文件审计亦不在本轮离线观察内。
  return {历史:rows,来源:'本地合成',外部调用:0,同仓不同工作树:2,任职隔离预览:4,跨任职拒绝:12,任职合成收发案例:10,
    取消确认撤销:[0,1,0],原生守卫前撤销阻断:true,
    单条消息转个人草案:true,独立项目单步覆盖:true,外部历史同步枚举:0,原本地回执重读:true,原生续接:null}
}

run().then(result=>process.stdout.write(JSON.stringify(result)),error=>{
  const point=/context\.cjs:(\d+)/.exec(error.stack??'')?.[1]
  process.stdout.write('失败 '+stage+(point??''))
  process.exitCode=1
})
