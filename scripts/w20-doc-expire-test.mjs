import assert from 'node:assert/strict'
import {join} from 'node:path'
import {test} from 'node:test'
import {conclude,docExpire,observe} from './w20-doc-expire.mjs'
import {expiryFailureProof,expiryProof,expiryShots,expiryStages} from './w20-doc-expire-proof.mjs'
import {readDraft} from './w20-doc-expire-read.mjs'

const mode='doc-expire'
const before={enabled:true,label:true,ready:true,idle:false},after={enabled:false,label:false,ready:false,idle:true}
const time={remaining:101234,elapsed:103734,wall:103735}
const shots=['T10-到期前选区-1440.png','T10-到期前待确认-1280.png','T10-自然到期后-1280.png','T10-到期后保稿-1024.png']
const stages=['verify','verify','verify','verify','ask','verify','verify','verify','verify']

/** 固定内存观察，实报 Token 故意保留一条未知值，检查脱敏汇总不会补造用量、改序或多一笔生成。 */
function observation(end=after){
  const ledger=()=>stages.map((用途,i)=>({用途,实报Token:i||null,费用:null,请求字节:i+11,响应字节:i+27,耗时毫秒:i}))
  return {shots,extra:0,facts:observe(before,end,time),ledger}
}

test('只有本轮实装角色才可准备资料，错误阶段不得进入启动器',async()=>{
  let starts=0
  for(const options of [{mode:'docdesk',stage:'installed'},{mode,stage:'stage'},{mode:'doc-expire-local',stage:'stage'}])
    await assert.rejects(docExpire({...options,launch:()=>{starts++}}),/DOC_EXPIRE_MODE/)
  assert.equal(starts,0)
})

test('旧按钮撤下且保稿才归档，九笔计量保持原有顺序和未知用量',()=>{
  assert.deepEqual(expiryShots[mode].split(' ').map(name=>name+'.png'),shots)
  assert.deepEqual(expiryStages,stages)
  const report=conclude(observation(),()=>assert.fail()),counted=[]
  expiryProof(mode,report,row=>counted.push(row))
  assert.deepEqual(counted,observation().ledger())
  assert.throws(()=>expiryFailureProof(mode,report),/DOC_EXPIRE_PROOF/)
  assert.throws(()=>expiryProof('docdesk',report,()=>{}),/DOC_EXPIRE_PROOF/)
})

for(const [label,edit,code] of [['旧按钮及提示仍在',{enabled:true,label:true},'ENABLED'],
  ['仅剩旧按钮',{enabled:true},'ENABLED'],['仅剩已核实提示',{label:true},'LABEL']])
  test(label+'只准保留失败凭证，不能被正式入口计入',()=>{
    const files=[]
    assert.throws(()=>conclude(observation({...after,...edit}),text=>files.push(text)),new RegExp('DOC_EXPIRE_STALE_'+code))
    assert.equal(files.length,1)
    const report=JSON.parse(files[0])
    assert.equal(report.结果.过期后旧按钮可用,edit.enabled??false)
    assert.equal(report.结果.旧提示仍在,edit.label??false)
    assert.deepEqual(report.结果.实传,observation().ledger())
    expiryFailureProof(mode,report)
    assert.throws(()=>expiryProof(mode,report,()=>assert.fail()),/DOC_EXPIRE_PROOF/)
    assert.throws(()=>expiryFailureProof(mode,{...report,额外:'不受理'}),/DOC_EXPIRE_PROOF/)
  })

test('预先失效、仍可验证中或错过真实期限均不得当作原位撤下',()=>{
  for(const edit of [{enabled:false},{ready:false},{label:false},{idle:true}])
    assert.throws(()=>observe({...before,...edit},after,time),/DOC_EXPIRE_BEFORE/)
  for(const edit of [{idle:false},{ready:true},{label:undefined},{enabled:0}])
    assert.throws(()=>observe(before,{...after,...edit},time),/DOC_EXPIRE_NATURAL/)
  // 不能快速拨系统时钟冒充真实等待，也不能靠过早失效、先拍到期图再补等或休眠过久冒领。
  for(const edit of [{elapsed:100,wall:100},{wall:200000},{remaining:0},{remaining:-1},{remaining:120001},
    {remaining:101234.5},{elapsed:132000,wall:132000},{wall:0},{remaining:120000,elapsed:120000,wall:120000}])
    assert.throws(()=>observe(before,after,{...time,...edit}),/DOC_EXPIRE_CLOCK/)
})

test('归档拒绝补发、改用途、计量缺件、无来源和任何多余内容，不向外层回调半份成功用量',()=>{
  const report=conclude(observation(),()=>assert.fail())
  const reject=data=>assert.throws(()=>expiryProof(mode,data,()=>assert.fail()),/DOC_EXPIRE_PROOF/)
  for(const key of Object.keys(report.结果)){
    const 结果={...report.结果}
    delete 结果[key]
    reject({...report,结果})
  }
  for(const extra of [{任务:1},{生成点击:1},{核对后新增计量:1},{截图:shots.slice(1)},{草案版本:2},{其他字段:'原文'},
    {到期前可确认:false},{原窗原面板:false},{资格自然失效:false},{重看仅本地:false},{草案与来源未变:false}])
    reject({...report,结果:{...report.结果,...extra}})
  reject({...report,来源:'环回'})
  reject({...report,操作:'本人'})
  for(const edit of [{用途:'ask'},{请求字节:0},{实报Token:0},{实报Token:undefined},{费用:0},{耗时毫秒:-1},{题面:'虚构'}]){
    const 实传=observation().ledger()
    Object.assign(实传[8],edit)
    reject({...report,结果:{...report.结果,实传}})
  }
  const rows=observation().ledger()
  for(const 实传 of [rows.slice(0,8),[...rows,rows[4]],rows.toReversed().slice(1)])
    reject({...report,结果:{...report.结果,实传}})
})

/** 每轮从零创建只在内存的三处虚构引用，测试同稿、问答归属和执行副作用，无需访问真实文件或已装应用。 */
async function memory(t){
  const {DatabaseSync}=await import('node:sqlite')
  const profile='虚构资料根',database=join(profile,'bandi-p3-review.sqlite')
  const app={isPackaged:true,getPath:()=>profile}
  const refs=['甲 · 第 3 段','乙 · 第 5 段','丙 · 第 6 行'],versions=['a','b','c'].map(s=>s.repeat(10))
  const view={question:'本批虚构题？',answer:'本批虚构答复。',goal:'整理周报',criteria:'列出冲突',refs,versions}
  const fields={attemptId:'a',revision:1,goal:view.goal,criteria:view.criteria,owner:'research',engine:'Codex',indices:[0,1,2]}
  const sources=refs.map((label,i)=>{
    const [name,location]=label.split(' · ')
    return {id:String(i),name,location,version:versions[i][0].repeat(64)}
  })
  let changed=''
  const builtin=process.getBuiltinModule
  /** 替代磁盘打开调用，保留只读参数核验，构造最小表形，绝不使用文件名建立数据库。 */
  class Local{
    constructor(path,flags){
      assert.equal(path,database)
      assert.deepEqual(flags,{readOnly:true,allowExtension:false})
      const db=new DatabaseSync(':memory:')
      db.exec("PRAGMA application_id=0x42445233; PRAGMA user_version=1;"+
        "CREATE TABLE scopes(id,kind); INSERT INTO scopes VALUES(1,'personal');"+
        "CREATE TABLE chats(scope,id,title); INSERT INTO chats VALUES(1,2,'主会话');"+
        "CREATE TABLE attempts(scope,chat,id,state,calls); INSERT INTO attempts VALUES(1,2,'a','completed',1);"+
        "CREATE TABLE task_drafts(scope,chat,attemptId,revision,payload,digest);"+
        "CREATE TABLE chat_history(scope,chat,attemptId,text,sources,permission,skillRevision,question,engine,bot,skill,seq,requiredSeq);"+
        "CREATE VIEW visible_history AS SELECT * FROM chat_history")
      // 每个负例仅改动内存虚构行。任何新增任务、执行、授权或版本都必须被当前只读断言发现。
      for(const table of ['local_tasks','task_runs','task_receipts','task_increases','documents','document_acceptances',
        'document_exports','queue_attempts','queue_calls','auth_actions'])db.exec('CREATE TABLE '+table+'(id)')
      db.prepare("INSERT INTO task_drafts VALUES(1,2,'a',1,?,?)").run(JSON.stringify(fields),'d'.repeat(64))
      db.prepare("INSERT INTO chat_history VALUES(1,2,'a',?,?,1,1,?,'Codex','research','organize',1,NULL)")
        .run(view.answer,JSON.stringify(sources),view.question)
      if(changed)db.exec(changed)
      return db
    }
  }
  t.mock.method(process,'getBuiltinModule',name=>name==='node:sqlite'?{DatabaseSync:Local}:builtin(name))
  return sql=>{
    changed=sql
    return readDraft({app},{profile,database,view})
  }
}

test('同一草案须关联同一回答和三处来源，拒绝撤权、代答、已执行、被取消或修订更换',
  {skip:Number(process.versions.node.split('.')[0])<22},async t=>{
    const inspect=await memory(t),first=inspect()
    assert.equal(first,inspect())
    assert.match(first,/^[a-f0-9]{64}$/)
    for(const edit of ["UPDATE chat_history SET permission=2","UPDATE chat_history SET skillRevision=2",
      "UPDATE chat_history SET sources=replace(sources,'aaaaaaaaaaa','aaaaaaaaaab')"])
      assert.notEqual(inspect(edit),first)
    for(const edit of ["UPDATE task_drafts SET payload=NULL","UPDATE task_drafts SET revision=2","UPDATE attempts SET calls=2",
      "UPDATE attempts SET state='unknown'","UPDATE chat_history SET requiredSeq=1","UPDATE chat_history SET bot='other'",
      "UPDATE chat_history SET sources=replace(sources,'甲','乙')","UPDATE chat_history SET sources='[]'",
      "UPDATE chat_history SET question='另一题'","UPDATE chat_history SET text='另一答复'","UPDATE scopes SET kind='project'",
      "UPDATE chats SET title='其他'","UPDATE task_drafts SET payload=replace(payload,'列出冲突','其他')",
      "INSERT INTO local_tasks VALUES(1)","INSERT INTO task_receipts VALUES(1)","INSERT INTO task_runs VALUES(1)",
      "INSERT INTO documents VALUES(1)","INSERT INTO queue_calls VALUES(1)","INSERT INTO auth_actions VALUES(1)"])
      assert.throws(()=>inspect(edit),/DOC_EXPIRE_/)
  })
