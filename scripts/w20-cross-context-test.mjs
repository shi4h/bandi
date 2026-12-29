import assert from 'node:assert/strict'
import test from 'node:test'
import {crossContext,validRuntime} from './w20-cross-context.mjs'
import {crossTarget,crossModes,crossProof} from './w20-cross-context-proof.mjs'
import {hits,samples} from './w20-cross-context-local.mjs'

/** 独立构造计时和计量，只有首段正文缺失时才用完整答复的口径。用例只在内存，不打开库或产生任何真实报告。 */
function sample(count=10,deltas=2){
  const 实传=Array.from({length:5},(_,i)=>({用途:i<4?'verify':'ask',耗时毫秒:20+i,请求字节:900+i,
    响应字节:200+i,实报Token:i?110+i:null,费用:null}))
  const 对照={count,guardMs:20,firstDeltaMs:deltas?30:null,answerMs:100,ruleChars:58,questionChars:43,
    excerptChars:31,packetBytes:437,packetChars:193,queueMs:5,firstReplyMs:deltas?35:105,acceptedMs:4,
    visibleMs:130,deltas,firstHttpByteMs:null,等待口径:'服务受理至写入宿主',首响口径:deltas?'服务受理至首段正文':'服务受理至完整答复',
    历史:count,四证:true,关键约束:true,选段:2,普通题调用:1,重读:true}
  const 跨项目={同一公共身份:true,无目录项目:2,独立任职草稿:2,同名资料标题:true,任职规则:0,目录授权:0,
    投递前回查:2,本机阶段调用:0,主会话空稿:true,外部标记命中:0,重载后回查:2,重载后计量新增:0}
  return {操作:'脚本代点',来源:'真实第三方 Codex',主窗新增:0,对照,实传,跨项目}
}

/** 反例必须整份拒绝，不允许只计前四次验证就把半份报告纳入汇总。 */
function reject(report,mode='h-cross-10'){
  const measured=[]
  assert.throws(()=>crossProof(mode,report,row=>measured.push(row)),/^Error: CROSS_CONTEXT_PROOF$/)
  assert.deepEqual(measured,[])
}

test('三档分别走已有历史角色，短响应与完整答复区分，保留真实数值和未知用量',()=>{
  assert.deepEqual(crossModes,['h-cross-10','h-cross-100','h-cross-1000'])
  for(const count of [10,100,1000])for(const deltas of [0,2,128]){
    const mode='h-cross-'+count,data=sample(count,deltas),before=structuredClone(data),seen=[]
    assert.deepEqual(crossTarget(mode),{count,role:'h'+count})
    assert.equal(crossProof(mode,data,row=>seen.push(row)),true)
    assert.deepEqual(seen,before.实传)
    assert.deepEqual(data,before)
  }
})

test('不得使用旧历史批、预演、改档数据或未知字段替代本次独立实装',()=>{
  const original=sample()
  for(const mode of ['h10','h-cross-1','h-cross-100','h-cross-1000','stage-h-cross-10',null])reject(original,mode)
  const {跨项目,...older}=original
  reject(older)
  for(const patch of [{来源:'本机业务核对'},{主窗新增:1},{操作:'本人'},{预检档位:10},{截图:[]},{正文:'不应出现'}])
    reject({...original,...patch})
  // 每处声明都要有业务依据，任一位置遗漏、替换、扩权或发生额外调用即不能归档。
  for(const [key,value] of Object.entries(跨项目)){
    const minus=structuredClone(original)
    delete minus.跨项目[key]
    reject(minus)
    reject({...original,跨项目:{...跨项目,[key]:value===true?false:value+1}})
  }
  reject({...original,跨项目:{...跨项目,项目名:'不应出现'}})
})

test('投影各段、首响、历史数、真实增量和未知费用都按完整清单校验',()=>{
  const valid=sample()
  const changes=[{questionChars:44},{ruleChars:57},{excerptChars:32},{packetChars:192},{packetBytes:438},{deltas:129},
    {deltas:-1},{deltas:0},{firstDeltaMs:null},{firstDeltaMs:19},{firstDeltaMs:101},{guardMs:101},{firstHttpByteMs:0},
    {firstReplyMs:2},{answerMs:1.5},{acceptedMs:131},{queueMs:-1},{历史:100},{count:100},{重读:false},{四证:false},
    {选段:1},{关键约束:false},{普通题调用:2},{首响口径:'服务受理至完整答复'},{非白名单:'禁止记录'}]
  for(const patch of changes)reject({...valid,对照:{...valid.对照,...patch}})
  const noDelta=sample(10,0)
  noDelta.对照.firstDeltaMs=0
  reject(noDelta)
  for(const key of Object.keys(valid.对照)){
    const missing=sample()
    delete missing.对照[key]
    reject(missing)
  }
})

test('缺一答、多一答、错次序、超额传输与私自补零全部阻断',()=>{
  const valid=sample(),rows=valid.实传
  for(const 实传 of [rows.slice(0,-1),[...rows,rows[4]],rows.toReversed(),null,Array(5)])
    reject({...valid,实传})
  for(const patch of [{用途:'verify'},{实报Token:0},{实报Token:'未知'},{费用:0},{请求字节:0},{响应字节:-1},
    {请求字节:65537},{响应字节:4194305},{耗时毫秒:null},{耗时毫秒:0.5},{配置:'禁止记录'}]){
    const changed=sample()
    Object.assign(changed.实传[4],patch)
    reject(changed)
  }
})

test('每批只共享资料标题，两个项目名称、草稿标记均独立，差异仅在大小写或空白时仍检出',()=>{
  const all=[...samples(),...samples()]
  const tags=all.flatMap(item=>[item.project,item.marker])
  assert.equal(new Set(tags).size,8)
  for(const entry of all){
    assert.equal(hits(entry.name+' · '+entry.body,all),2)
    assert.equal(hits(entry.body.toLowerCase().split('').join(' '),all),1)
    assert.equal(hits(entry.body,all.filter(item=>item!==entry)),0)
    assert.ok(entry.body.includes('《灯会清单.md》'))
  }
  assert.equal(hits('灯会清单.md · 第 2 段',all),0)
})

test('仅在正确阶段接受主控提供的运行时形状，绝不访问这些虚构位置',()=>{
  const fields=['home','python','cli','node','repo','binary']
  const root='Z:\\虚构位置\\',scratch=root+'bandi-questions-test_001'
  const offline={...Object.fromEntries(fields.map(k=>[k,'offline'])),scratch}
  const live={...Object.fromEntries(fields.map(k=>[k,root+k])),scratch}
  assert.ok(validRuntime('stage',JSON.stringify(offline)))
  assert.ok(validRuntime('installed',JSON.stringify(live)))
  assert.ok(!validRuntime('installed',JSON.stringify(offline)))
  assert.ok(!validRuntime('stage',JSON.stringify(live)))
  for(const item of [{},{...live,home:root+'bandi-w20-loop-test_001'},{...live,home:root+'BANDI-drift-test_001'},
    {...live,scratch:root+'bandi-questions-other'},{...live,cli:'offline'},{...live,额外:true},null]){
    assert.ok(!validRuntime('installed',JSON.stringify(item)))
    assert.ok(!validRuntime('stage',JSON.stringify(item)))
  }
})

test('错误模式和选项在启动前停止，不把任职、标记或配置回显给主控',async()=>{
  let launched=0
  for(const mode of ['h10','h-cross-10']){
    const options=()=>{throw Error('故障正文不得输出')}
    const launch=()=>{launched++}
    await assert.rejects(crossContext({mode,stage:'stage',options,launch}),/^Error: 历史验收未通过，阶段为独占范围$/)
  }
  assert.equal(launched,0)
})
