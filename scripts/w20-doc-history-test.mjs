import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {deniedEdition,historySlot,localDraft} from './w20-doc-history.mjs'
import {historyDigest,historyProof} from './w20-doc-history-proof.mjs'

const hash=text=>createHash('sha256').update(text,'utf8').digest('hex')
const sources=[1,2,3].map(i=>({id:'虚构来源'+i,name:'资料'+i,location:'第 '+i+' 段',version:hash('版本'+i)}))
const latest={confirmationId:'原任务',document:{version:3,taskId:'本批',deliveryId:'交付',
  digest:hash('当前稿'),sources},review:{accepted:true}}

/** 逐项模拟三件完整引文或空选段的本地保存记录。仅验证纯数据，不开库、不发送请求。 */
function local(kind){
  const other=kind==='engine',revision=other?1:2
  const draft={attemptId:'原答复',revision,goal:'撰写本周上线周报，列出计划和建议及准备进展。',owner:'research',
    message:'虚构答复',criteria:'虚构检查',engine:other?'Antigravity':'Codex',indices:other?[0,1,2]:[],sources:other?sources:[]}
  const summary={engine:draft.engine,criteria:draft.criteria,message:draft.message,
    refs:draft.sources.map(s=>s.name+' · '+s.location),versions:draft.sources.map(s=>s.version.slice(0,10))}
  return {status:{revision,localOnly:kind,draft},args:{kind,attemptId:draft.attemptId,summary}}
}

for(const kind of ['engine','sources'])test('保稿核实当前真实受限原因与原回答 '+kind,()=>{
  const {status,args}=local(kind)
  localDraft(status,args)
  for(const edit of [{localOnly:undefined},{localOnly:kind==='engine'?'sources':'engine'},{work:{}},{offer:{}},{revision:3}])
    assert.throws(()=>localDraft({...status,...edit},args),/DOC_HISTORY_/)
  for(const edit of [{owner:'其他人'},{attemptId:'另一题'},{indices:[2]},{engine:'其他引擎'},{goal:'意外改题'},
    {criteria:'其他条件'},{message:'其他答复'},{sources:kind==='engine'?[]:sources},{revision:4}])
    assert.throws(()=>localDraft({...status,draft:{...status.draft,...edit}},args),/DOC_HISTORY_/)
})

/** 在内存构造单一原任务三版及两条不同证据的意见。业务读数与界面所见的错误原因都必须匹配才可继续。 */
function edition(version,pending){
  const body=version===3?'当前稿':'旧稿'+version
  const document={...latest.document,version,parentVersion:version-1||null,body,digest:hash(body),author:version===2?'user':'research',
    paragraphs:sources.map((s,i)=>({text:s.name,source:i+1}))}
  const items=[{id:1,required:true,paragraph:1,evidenceVersion:3,replyVersion:3,raised:2,reply:'已有证据',needsReview:pending===2},
    {id:2,required:false,paragraph:null,replyVersion:3,raised:2,reply:'仍未核实',needsReview:true}]
  if(pending===1)Object.assign(items[0],{decision:'resolved',decisionVersion:3})
  const reason=version===3?'请先逐条核对意见及本版依据。':'请打开最新版本重新核对。'
  return {live:true,state:'submitted',confirmationId:'原任务',document,history:{latest:3,items,returned:false},
    review:{accepted:false,canAccept:false,reason}}
}

for(const pending of [2,1])test('第三版未决 '+pending+' 项，未解决或错版依据不能混作可提交',()=>{
  const work=edition(3,pending),args={version:3,pending}
  assert.deepEqual(deniedEdition(work,args),{confirmationId:'原任务',version:3,deliveryId:'交付',digest:hash('当前稿')})
  for(const change of [w=>{w.history.items[0].evidenceVersion=2},w=>{w.history.items[0].needsReview=pending===1},
    w=>{w.history.items[1].paragraph=1},w=>{w.history.items[1].replyVersion=2},w=>{w.history.items[1].decision='pending'},
    w=>{w.history.items.pop()},w=>{w.review.accepted=true},w=>{w.review.reason='无权访问'},w=>{w.review.canAccept=true},
    w=>{w.document.body='已改动'},w=>{w.state='unknown'},w=>{w.live=false},w=>{w.lastExport={}}]){
    const wrong=structuredClone(work)
    change(wrong)
    assert.throws(()=>deniedEdition(wrong,args),/DOC_HISTORY_/)
  }
})

for(const version of [1,2])test('历史版 '+version+' 必须为实际旧文且同一交付，伪造旧号或目标错配即停',()=>{
  const work=edition(version),args={version,latest}
  assert.deepEqual(deniedEdition(work,args),{confirmationId:'原任务',version,deliveryId:'交付',digest:hash('旧稿'+version)})
  for(const edit of [{digest:latest.document.digest},{version:3},{author:version===2?'research':'user'},{taskId:'别的任务'},
    {deliveryId:'其他交付'},{sources:sources.toReversed()},{body:'当前稿',digest:latest.document.digest}])
    assert.throws(()=>deniedEdition({...work,document:{...work.document,...edit}},args),/DOC_HISTORY_/)
  assert.throws(()=>deniedEdition(work,{...args,latest:{...latest,confirmationId:'换了任务'}}),/DOC_HISTORY_HISTORY/)
  assert.throws(()=>deniedEdition({...work,review:{...work.review,accepted:true}},args),/DOC_HISTORY_EDITION/)
})

test('只接本批完整草案的实装或本机关联模式，其他路径拒绝在读取旁证前启动',()=>{
  for(const args of [['docdesk','installed'],['docdesk-nogit','installed'],['docdesk-full','stage'],
    ['docdesk-full-local','installed'],['docdesk-full-local','其他']])assert.throws(()=>historySlot(...args),/DOC_HISTORY_MODE/)
})

/** 为单项旁证构造脱敏账目。预演和实装均保留原额、不补未知 Token，不将本地拒绝算成模型请求。 */
function report(local){
  const 来源=local?'原生客户端环回合成答复':'真实第三方 Codex'
  const mode=local?'docdesk-full-local':'docdesk-full'
  const stages=['verify','verify','verify','verify','ask','verify','verify','verify','verify','ask','ask']
  const rows=stages.map((用途,i)=>({用途,请求字节:i+7,响应字节:i+4,耗时毫秒:i,实报Token:i||null,费用:null}))
  const result={操作:'脚本代点',来源,结果:{路径:'完整草案',导出版本:3,验收:1,同库重开:1,三件选取:3,原生保存选址:3,
    [local?'环回':'实传']:rows}}
  const data={候选:7,场景:mode,操作:'脚本代点',来源,计量摘要:historyDigest(rows),
    保稿:['引擎不支持','未选引用'],明确原因:2,原草案回查:2,自动切换引擎:0,保稿新增计量:0,
    三版未决数:[2,1],重开历史版:[1,2],当前目标与正文一致:4,服务拒绝:4,拒绝原因:'REVISION_CONFLICT',
    仅反例阻断保存框:true,临时拒绝已解除:4,反例保存框:0,反例写入:0,反例新增计量:0,正常导出版本:3,
    正常导出选址计数:3,重开选址计数:0}
  return {data,result,mode,rows}
}

for(const localOnly of [false,true])test('旁证不得混批、混用环回和实传，或隐去触发保存框的失败 '+(localOnly?'预检':'安装'),()=>{
  const {data,mode,result,rows}=report(localOnly)
  assert.equal(historyProof(mode,data,result),true)
  // 实传和环回分支都要与外层强制版次一致，不能让旁证自选版本。
  assert.equal(historyProof(mode,{...data,候选:8},result,8),true)
  for(const [候选,version] of [[8,7],[7,8],[9,9],['8','8']])
    assert.throws(()=>historyProof(mode,{...data,候选},result,version),/DOC_HISTORY_PROOF/)
  assert.equal(historyProof(mode,data),true)
  assert.throws(()=>historyProof(mode,data,report(!localOnly).result),/DOC_HISTORY_PROOF/)
  assert.throws(()=>historyProof(mode,{...data,未知字段:true},result),/DOC_HISTORY_PROOF/)
  for(const key of Object.keys(data)){
    const other={...data}
    delete other[key]
    assert.throws(()=>historyProof(mode,other,result),/DOC_HISTORY_PROOF/)
    const value=data[key]
    other[key]=typeof value==='number'?value+1:typeof value==='boolean'?false:'其他'
    assert.throws(()=>historyProof(mode,other,result),/DOC_HISTORY_PROOF/)
  }
  // 任何新增请求、改用途、用量或费用变动都不得以相同审批场景为名套用旁证。
  for(const change of [list=>list.push(rows[10]),list=>{list[0].费用=0},list=>{list[6].用途='ask'},list=>{list[0].实报Token=77},
    list=>{list[3].耗时毫秒++},list=>{list[3].原文='测试'},list=>{list[1].请求字节=0}]){
    const other=report(localOnly)
    change(other.rows)
    assert.throws(()=>historyProof(mode,data,other.result),/DOC_HISTORY_PROOF/)
  }
})
