import assert from 'node:assert/strict'
import {acceptQuestion} from '../desktop/accept'
import {cancelMemory,confirmMemory,listMemories,proposeMemory,revokeMemory} from '../desktop/memory'
import {createInterface} from 'node:readline'
import {beginHistory,finishHistory,historyPage,historySource,recordEvent,type Configuration} from '../desktop/history'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {Records} from '../desktop/records'
import {prepareInput} from '../desktop/input'
import {textInput} from '../desktop/readonly'

type Scope='P'|'A'|'B'
type FileSample={name:string;paragraphs:string[];position:number}

/** 题号、资料代号和未选标记都独立生成，防止上次运行结果满足本次核对。 */
function tag(prefix:string) {
  return prefix+'-'+randomBytes(6).toString('hex').toUpperCase()
}

/** 个人组使用 09 样例的周一第 3 段、周三第 5 段。甲乙组刻意使用同名、不同字段顺序的文件。 */
function sample(scope:Scope) {
  if (scope==='P') {
    const forbidden=[tag('SKIP'),tag('SKIP')]
    const files:FileSample[]=[
      {name:'周一例会.md',position:3,paragraphs:['例会记录',forbidden[0],
        '计划 6 月 18 日上线，周三再核对准备情况。']},
      {name:'周三评审.md',position:5,paragraphs:['评审记录','议题','上线安排',forbidden[1],
        '建议改到 6 月 20 日，等产品负责人确认。']}
    ]
    return {files,expect:['6 月 18 日','6 月 20 日'],forbidden}
  }
  // 代号只出现在获选段落，问题本身不携带答案。
  const code=tag(scope),neighbor=tag('SKIP')
  const fields=scope==='A'?'姓名、电话、房间':'姓名、房间、电话'
  const files:FileSample[]=[{name:'字段说明.md',position:1,paragraphs:[
    '字段顺序为'+fields+'。资料代号为 '+code+'。',neighbor
  ]}]
  return {files,expect:[code],forbidden:[neighbor]}
}

/** 限定紧凑文本回执和本次引用编号，要求回答保留随机题号供本机核验。 */
function question(scope:Scope) {
  const task=scope==='P'
    ?'两份记录对上线日期的说法一致吗？text 必须逐字包含两处日期（保留空格）及“待确认”。'
    :'请按原文列出字段顺序和资料代号，text 必须逐字包含该代号。'
  const shape=scope==='P'?'{"text":"...","citations":[1,2]}':'{"text":"...","citations":[1]}'
  return '题号 '+tag('Q')+'。'+task+'text 必须包含完整题号。仅返回一个紧凑 JSON 对象 '+shape+'，不要代码块或额外字段。'
}

/** 创建测试文件并走本地服务的实际选区校验；未选择的相邻段落只用于反例检查。 */
function select(records:Records,root:string,files:FileSample[]) {
  const paths=files.map(file=>{
    const path=join(root,file.name)
    writeFileSync(path,file.paragraphs.join('\n\n'),{flag:'wx'})
    return path
  })
  const choices=records.sources.pick(paths).map((item,index)=>{
    assert.equal(item.error,undefined)
    return {id:item.id,location:'第 '+files[index].position+' 段'}
  })
  // 仅绑定本库的个人聊天。三组用独立临时库模拟隔离范围，不登记真实项目。
  const address=records.locate()
  records.sources.replace(address,records.sources.prepare(address,choices))
  return address
}

const roots=new Map<Scope,string>()

/** 每组都新建独立库，经正式装配函数取样。expect 和 forbidden 仅用于控制程序，不能加入业务输入。 */
function fixture(scope:Scope) {
  const root=mkdtempSync(join(__dirname,scope+'-'))
  roots.set(scope,root)
  const records=new Records(root)
  try {
    const {files,expect,forbidden}=sample(scope)
    const {scopeId,chatId}=select(records,root,files)
    records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE scope=? AND id=?')
      .run(question(scope),scopeId,chatId)
    // 逐片校验原文和顺序；任何邻段、路径、额外消息或执行尝试都会使本次取样失败。
    const packet=textInput(prepareInput(records,{scopeId,chatId,revision:1}))
    assert.deepEqual(packet.excerpts,files.map((file,index)=>({number:index+1,text:file.paragraphs[file.position-1]})))
    for (const marker of [...forbidden,root]) assert.ok(!JSON.stringify(packet).includes(marker))
    assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
    return {...packet,expect,forbidden}
  } finally {records.db.close()}
}

const samples={P:fixture('P'),A:fixture('A'),B:fixture('B')}
process.stdout.write(JSON.stringify(samples)+'\n')

type Identity={requestId:string;attemptId:string;scopeId:string;chatId:string}
type Binding={configuration:Configuration;runId:string;accountRef:string;verifiedAt:number;checks:Record<'E01'|'E02'|'E03'|'E04',boolean>}
type Command={scope:Scope|'R'}&({op:'seed';size:number}|{op:'afterRevoke'}|{op:'accept';binding:Binding}|{op:'claim';configuration:Configuration}|{op:'complete';answer:{text:string;citations:number[]}}|{op:'inspect'})
const owners=new Map<Scope,Identity>()
let followup:ReturnType<typeof afterRevoke>|undefined
type LocalRow={attemptId:string;requestId:string;question:string;text:string}
let seeded:{scopeId:string;chatId:string;rows:LocalRow[]}|undefined

/** 仅在本次新建的个人库中批量登记无关历史。模拟回执与本题分开，零调用、零资料，不向引擎提供任何标记。 */
function localRows(records:Records,rows:LocalRow[]) {
  const {db}=records
  const {scopeId,chatId,botId,permission,skill,skillRevision}=records.locate()
  const base={scopeId,chatId,botId,permission,skill,skillRevision,revision:0,engine:'Codex' as const,sources:[]}
  const config={profileRef:'本地造数',policyRevision:'无',clientVersion:'无',model:'无'}
  // 只在本地构造完整的已结束快照。复用正式历史登记，批量写入不触发投递或嵌套完成事务。
  const register=db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)")
  const complete=db.prepare("UPDATE attempts SET state='completed' WHERE id=? AND calls=0")
  const snapshot=db.prepare('UPDATE chat_history SET text=?,seq=1 WHERE attemptId=?')
  const event=db.prepare("INSERT INTO chat_events VALUES(?,1,'snapshot','completed',?)")
  db.exec('BEGIN')
  try {
    for (const {attemptId,requestId,question,text} of rows) {
      register.run(attemptId,scopeId,chatId)
      beginHistory(db,{scopeId,chatId,attemptId,requestId},{...base,question},config)
      // 同一事务同时登记正文、事件和终态，任何缺失都不能留下占用原问题的未决尝试。
      assert.equal(snapshot.run(text,attemptId).changes,1)
      event.run(attemptId,text.length)
      assert.equal(complete.run(attemptId).changes,1)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** 逐行匹配本批预生成的唯一编号和正文。不能按零调用或标记前缀笼统排除额外尝试。 */
function unrelated(records:Records,address:{scopeId:string;chatId:string},exclude='') {
  const {scopeId,chatId}=address
  const expected=seeded?.scopeId===scopeId && seeded.chatId===chatId?seeded.rows:[]
  const rows=records.db.prepare(`SELECT a.id attemptId,a.calls,a.state,h.requestId,h.question,h.text,
    h.selection,h.sources,h.seq,h.requiredSeq,e.kind,e.textLength FROM attempts a
    LEFT JOIN chat_history h ON h.attemptId=a.id AND h.scope=a.scope AND h.chat=a.chat
    LEFT JOIN chat_events e ON e.attemptId=a.id AND e.seq=h.seq AND e.state=a.state
    WHERE a.scope=? AND a.chat=? AND a.id<>? ORDER BY h.cursor`).all(scopeId,chatId,exclude)
  // 每行都必须有完整无引用的已完成快照，避免统计时把其他记录当成本地历史。
  assert.equal(rows.length,expected.length)
  for (const [i,row] of rows.entries()) assert.deepEqual({...row},{...expected[i],calls:0,state:'completed',
    selection:'[]',sources:'[]',seq:1,requiredSeq:null,kind:'snapshot',textLength:expected[i].text.length})
  return rows.length
}

/** 每个独立会话在个人题首次领取前只允许一种规模。装配与文件读取均在短事务外，逐字核对规则、题目及有序选区。 */
function seed(records:Records,size:number) {
  assert.ok(!seeded && !owners.has('P') && [10,100,1000].includes(size))
  const {scopeId,chatId}=records.locate()
  const address={scopeId,chatId,revision:1}
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  // 固定本题原始输入，标记只放在无关问答及控制端的排除清单，绝不加入送出的材料。
  const before=JSON.stringify(textInput(prepareInput(records,address)))
  const marker=tag('UNRELATED')
  const rows=Array.from({length:size},(_,i)=>({requestId:randomUUID(),attemptId:randomUUID(),
    question:marker+' 模拟归档问题 '+i,text:marker+' 模拟归档回答 '+i}))
  localRows(records,rows)
  // 先核实全部本地行再比对输入。后续重开连接仍按这份固定清单核对，不能重复造数。
  seeded={scopeId,chatId,rows}
  assert.equal(unrelated(records,address),size)
  const after=JSON.stringify(textInput(prepareInput(records,address)))
  assert.ok(after===before && !after.includes(marker))
  return {size,unchanged:true,marker}
}

/** 只在个人样本的真实回答已入库后运行。以同范围另一聊天逐次核对取消、确认和撤销，不注入记忆正文。 */
function afterRevoke(records:Records,owner:Identity) {
  const {scopeId,botId,chats}=records.locate(owner)
  const address={scopeId,chatId:chats[1].chatId}
  const marker=tag('REVOKED')
  const proposal={attemptId:owner.attemptId,botId,revision:0,kind:'preference' as const,body:marker}
  // 同一个虚构偏好在另一聊天的有效数必须经历 0、1、0，旧确认不得重新生效。
  const counts:number[]=[]
  cancelMemory(records,owner,proposeMemory(records,owner,proposal))
  counts.push(listMemories(records,address,botId).length)
  const saved=confirmMemory(records,owner,proposeMemory(records,owner,proposal))
  counts.push(listMemories(records,address,botId).length)
  revokeMemory(records,address,saved)
  counts.push(listMemories(records,address,botId).length)
  assert.deepEqual(counts,[0,1,0])
  assert.throws(()=>confirmMemory(records,owner,saved),/REVISION_CONFLICT/)
  // 在同一范围的另一聊天创建全新可核实的问题。未选段和撤销标记只供校验。
  const root=roots.get('P')!
  const code=tag('COLOR'),path=join(root,'标牌说明.md'),neighbor=tag('SKIP')
  // 字面反斜杠会把邻段并入选区，真实换段后还需核对选区全文，避免把反例一起发出。
  const selected='标牌是蓝色和橙色，代号 '+code+'。'
  writeFileSync(path,[selected,neighbor].join('\n\n'),{flag:'wx'})
  const [file]=records.sources.pick([path])
  records.sources.replace(address,records.sources.prepare(address,[{id:file.id,location:'第 1 段'}]))
  const question='题号 '+tag('Q')+'。列出两种颜色和代号，text 须包含完整题号和代号。仅返回紧凑 JSON 对象 {"text":"...","citations":[1]}，不要额外字段。'
  records.db.prepare('UPDATE chats SET body=?,revision=1 WHERE scope=? AND id=?').run(question,scopeId,address.chatId)
  const packet=textInput(prepareInput(records,address))
  assert.deepEqual(packet.excerpts,[{number:1,text:selected}])
  assert.ok(!JSON.stringify(packet).includes(marker))
  return {address,counts,fileId:file.id,requestId:randomUUID(),sample:{...packet,expect:[code],forbidden:[marker,neighbor]}}
}

/** 只有同批本机预检和真实题均已核对才能用当次证据调用正式受理函数，验证范围只限本库与本题。 */
function acceptFollowup(records:Records,binding:Binding) {
  assert.ok(followup)
  const {address,requestId,sample}=followup
  const {configuration,runId,accountRef,verifiedAt}=binding
  const state=records.locate(address)
  assert.equal(listMemories(records,address,state.botId).length,0)
  const engine='Codex' as const
  const current={...configuration,accountRef,engine,scopeId:address.scopeId,permissionRevision:String(state.permission),
    toolsRevision:'projection-1',isolatedContext:true,nativeMemory:false,threadReadOnly:true,
    turnReadOnly:true,hostActionsDisabled:true,nativeApprovalEnforced:true}
  // 不跨验证批次补项。缺少任何一项均交给现有准入判断拒绝，不预填永久许可。
  const checks=Object.fromEntries(Object.entries(binding.checks).map(([id,passed])=>
    [id,{runId,result:passed===true?'passed':'unknown',evidenceRef:runId+'/'+id}]))
  const evidence={kind:'observed',runId,verifiedAt,expiresAt:verifiedAt+120000,profile:current,checks}
  const intent={...address,requestId,revision:1,permission:state.permission,skillRevision:state.skillRevision,engine}
  if (!nextOwner) {
    const {expect,forbidden,...expected}=sample
    assert.deepEqual(textInput(prepareInput(records,intent)),expected)
  }
  const receipt=acceptQuestion(records,intent,{scopeId:address.scopeId,engine,current},evidence)
  // 重启后同一意图只命中原回执，不能再领取调用次数。
  if (!receipt.first) {
    assert.equal(receipt.attemptId,nextOwner?.attemptId)
    return {first:false}
  }
  nextOwner={...address,requestId,attemptId:receipt.attemptId}
  const launch=records.db.prepare("UPDATE attempts SET calls=1 WHERE id=? AND state='running' AND calls=0")
  assert.equal(launch.run(receipt.attemptId).changes,1)
  assert.equal(records.locate(address).draft.body,'')
  return {first:true}
}

let nextOwner:Identity|undefined

/** 验证专用尝试只记在当次新库，不能充当正式服务的准入凭据。相同样本重送不再获得外发机会。 */
function claim(records:Records,scope:Scope,configuration:Configuration) {
  if (owners.has(scope)) return {first:false}
  const {scopeId,chatId}=records.locate()
  const input=prepareInput(records,{scopeId,chatId,revision:1})
  const {expect,forbidden,...original}=samples[scope]
  // 临近发送再读来源，核对版本对应的本次输入，拒绝同名替换和旧题。
  assert.deepEqual(textInput(input),original)
  const owner={scopeId,chatId,requestId:randomUUID(),attemptId:randomUUID()}
  const {db}=records
  db.exec('BEGIN')
  try {
    db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',1)").run(owner.attemptId,scopeId,chatId)
    beginHistory(db,owner,input,configuration)
    db.exec('COMMIT')
    owners.set(scope,owner)
    return {first:true}
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** 只按尝试和本地引用编号写入已校验的最终回答。重开核对正文和出处，不向报告传送原文。 */
function complete(records:Records,owner:Identity,answer:{text:string;citations:number[]}) {
  const {text,citations}=answer
  const raw={...owner,output:[{type:'message',state:'completed',text,citations}]}
  assert.ok(finishHistory(records,owner,1,raw))
  // 完成后同一回执和迟到增量不能覆盖正文。另开连接仅核对原始尝试。
  assert.equal(finishHistory(records,owner,1,raw),false)
  assert.equal(recordEvent(records,{...owner,kind:'delta',seq:2,text:'迟到'}),false)
  return {saved:true}
}

/** 在另一连接检查历史与原文件版本、片段位置和调用次数，禁止把普通问题变成任务。 */
function inspect(records:Records,owner:Identity) {
  const {db}=records
  const size=unrelated(records,owner,owner.attemptId)
  const items=historyPage(db,owner).items
  // 历史超过单页时仅末项是本题。全量无关行已经按独立清单核实，不用分页条数推测总数。
  assert.equal(items.length,Math.min(size+1,20))
  const item=items.at(-1)!
  assert.equal(item.attemptId,owner.attemptId)
  assert.equal(item.requestId,owner.requestId)
  assert.equal(item.state,'completed')
  // 从历史回查原位置，不能拿同名文件或其他聊天的副本顶替。
  const files=records.sources.list(owner,true)
  // 正式受理清空草稿引用。核对时显式重选刚才的虚构原件，绝不通过历史恢复文件路径。
  if (nextOwner?.attemptId===owner.attemptId) {
    assert.equal(files.length,0)
    const [original]=records.sources.pick([join(roots.get('P')!,'标牌说明.md')])
    // 重选会分配新标识，使用首次受理前留存的标识和本次实际读取的版本、文件名及位置独立核对。
    assert.ok(followup&&!original.error)
    files.push({id:followup.fileId,name:original.name,version:original.version,location:original.parts[0].location})
  }
  assert.equal(item.sources.length,files.length)
  const locations=item.sources.map((_,i)=>{
    const ref=historySource(db,owner,owner.attemptId,i)
    const current=files.find(f=>f.id===ref.id)
    assert.ok(current&&!current.error&&current.name===ref.name&&current.version===ref.version&&current.location===ref.location)
    return ref.location
  })
  // 单独核对本题的唯一调用，不允许把其他尝试的调用计入本题。
  const count=db.prepare('SELECT count(*) n,sum(calls) calls FROM attempts WHERE scope=? AND chat=? AND id=?')
    .get(owner.scopeId,owner.chatId,owner.attemptId)
  assert.deepEqual({...count},{n:1,calls:1})
  assert.equal(db.prepare('SELECT count(*) n FROM task_drafts').get()?.n,0)
  return {locations,attempts:1,calls:1,drafts:0,answer:item.text,...(size?{unrelated:size}:{})}
}

/** 仅从固定样本映射取得临时目录。每一步均重开连接验证持久性，不允许命令指定路径或查询其他库。 */
function dispatch(cmd:Command) {
  const scope=cmd.scope==='R'?'P':cmd.scope
  const root=roots.get(scope)
  assert.ok(root)
  const records=new Records(root)
  try {
    // R 与 P 使用同库不同聊天，必须核对原命令范围，不能只按目录判断。
    if (cmd.op==='seed') {
      assert.equal(cmd.scope,'P')
      return seed(records,cmd.size)
    }
    if (cmd.op==='claim') return claim(records,scope,cmd.configuration)
    if (cmd.op==='accept') return acceptFollowup(records,cmd.binding)
    const owner=cmd.scope==='R'?nextOwner:owners.get(scope)
    assert.ok(owner)
    if (cmd.op==='afterRevoke') {
      assert.ok(cmd.scope==='P'&&!followup)
      followup=afterRevoke(records,owner)
      return {counts:followup.counts,sample:followup.sample}
    }
    if (cmd.op==='complete') return complete(records,owner,cmd.answer)
    assert.equal(cmd.op,'inspect')
    return inspect(records,owner)
  } finally {records.db.close()}
}

// 仅在独立诊断控制进程启用，不是 Electron 窗口通信入口，失败不输出含正文的断言差异。
if (process.argv[2]==='--session') {
  createInterface({input:process.stdin}).on('line',line=>{
    try {process.stdout.write(JSON.stringify(dispatch(JSON.parse(line)))+'\n')}
    catch {process.stdout.write('{"error":"FIXTURE_FAILED"}\n')}
  })
}
