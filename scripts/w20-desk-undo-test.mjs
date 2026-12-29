import assert from 'node:assert/strict'
import {test} from 'node:test'
import {undoFacts,undoProof,undoShots} from './w20-desk-undo-proof.mjs'
import {checkLedger} from './w20-desk-undo-state.mjs'
import {safeJson} from './win-report.mjs'

const allow='w20-desk-undo',deny='w20-desk-decline'

/** 离线凭据分别列出两种物理结局和第七候选预览失联。无路径、真实题号、凭据或模型答复。 */
function fixture(mode=allow,fault=false){
  const 分支=mode===allow?'单独撤销':'拒绝撤销'
  const result={场景:'T07',分支,原申请:1,写入:1,写入回执:1,反向申请:1,关联原写入:true,
    静置毫秒:1248,静置面板:'待授权',反向批准:1,反向拒绝:0,反向领取:1,反向回执:1,撤销:1,
    已写保留:false,备注保留:true,原尝试:'已停止',保留占用:0,命令:0,复核:0,补发:0,故障:null}
  // 拒绝只有一份正向回执，不得被故障样本冒充。失联时应无有效决定，原尝试不能释放。
  if(mode===deny||fault)Object.assign(result,{反向批准:0,反向拒绝:Number(!fault),反向领取:0,反向回执:0,撤销:0,已写保留:true})
  if(fault)Object.assign(result,{静置面板:'已失效',故障:'预览即失联',原尝试:'待核实',保留占用:1})
  const 截图=['原申请','写入成功','预览静置','终态'].map(name=>分支+'-'+name+'-1280.png')
  return {操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量:156,
    进度次数:2,进度字节:136,响应字节:2080,请求字节:5678,耗时毫秒:2123,费用:null,额外窗口:0,结果:result,截图}
}

for(const mode of [allow,deny]){
  test(mode+' 只在完整单批内核算一次，留图须逐项对应决定',()=>{
    const report=fixture(mode),rows=[]
    assert.equal(undoShots[mode],report.截图.map(name=>name.slice(0,-4)).join(' '))
    undoProof(mode,JSON.parse(safeJson(report)),row=>rows.push(row))
    assert.deepEqual(rows,[{耗时毫秒:2123,请求字节:5678,响应字节:2080,实报Token:156,费用:null}])
  })
  test(mode+' 预览失联只有独立故障凭据，不能进入正式结果',()=>{
    const data=fixture(mode,true),rows=[]
    assert.deepEqual(undoFacts(mode,data.结果,true),data.结果)
    assert.throws(()=>undoProof(mode,data,row=>rows.push(row)),/DESK_UNDO_PROOF/)
    assert.throws(()=>undoFacts(mode,{...data.结果,反向拒绝:1},true))
    assert.deepEqual(rows,[])
  })
  test(mode+' 拒绝漏项、错误计数、静置不足、用量不明、错图与换组',()=>{
    const report=fixture(mode),rows=[]
    const check=other=>assert.throws(()=>undoProof(mode,other,value=>rows.push(value)),/DESK_UNDO_PROOF/)
    for(const field of Object.keys(report.结果)){
      const copy=structuredClone(report)
      delete copy.结果[field]
      check(copy)
    }
    // 进度、请求与耗时分别核验，不因其余字段吻合接受小于已报进度的末包。
    for(const change of [{请求:2},{额外窗口:1},{费用:0},{开发用量:null},{耗时毫秒:120},{进度次数:0},
      {进度字节:2081},{请求字节:0},{地址:'虚构'},{截图:report.截图.toReversed()}])check({...report,...change})
    for(const change of [{静置毫秒:1199},{静置毫秒:100000},{静置毫秒:1200.5},{已写保留:mode===allow},
      {备注保留:false},{关联原写入:false},{反向回执:Number(mode!==allow)},{命令:1},{复核:1},{补发:1},
      {原尝试:'待核实'},{保留占用:1},{故障:'预览即失联'}])check({...report,结果:{...report.结果,...change}})
    check(fixture(mode===allow?deny:allow))
    assert.deepEqual(rows,[])
  })
}

test('同一个预览只有原申请尚在运行时能决定，失联和拒绝均不允许借用写入回执',()=>{
  const pending={mark:'a'.repeat(64),reverse:'b'.repeat(64),fault:false,choice:null,decision:'pending',
    item:'running',running:'running',work:'running',used:'started',hold:0,attached:true,detached:false,expired:0,
    ended:false,answered:false,final:false,claimed:false,receipt:false,linked:false}
  const lost={...pending,fault:true,item:'unknown',running:'unknown',work:'unknown',hold:1,
    decision:'expired',final:true,expired:1}
  // 成功停止和待核实都会使工作项暂停，能区分两者的是原尝试、结束时间及计量是否结清。
  const denied={...pending,item:'stopped',running:'stopped',work:'paused',used:'ended',hold:1,
    attached:false,detached:true,choice:'deny',ended:true,answered:true,final:true,decision:'denied'}
  const done={...denied,choice:'allow',decision:'succeeded',receipt:true,linked:true,claimed:true}
  for(const row of [pending,lost,denied,done]){
    assert.equal(checkLedger(row,row.decision),row.reverse)
    for(const value of [pending,lost,denied,done])if(value!==row)assert.throws(()=>checkLedger(value,row.decision))
    for(const field of Object.keys(row))assert.throws(()=>checkLedger({...row,[field]:undefined},row.decision))
  }
})
