import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {deskResult,eighthResult,fixture,image} from './w20-archive-fixtures.mjs'
import {amount,distribution,indexedRow,origins,render,selection} from './w20-evidence-map.mjs'
import {readyPin} from './w20-evidence-map-pin.mjs'

// 期望笔数及图数独立列示，避免实际脚本删去末题、复查图或把两次验证当作同一轮时测试随之变化。
const modes=[
  ['w20-desk-undo','T07',4,1,165],['w20-desk-decline','T07',4,1,165],
  ['w20-refusal-keep','T07',5,1,165],['w20-refusal-undo','T07',5,1,165],['w20-refusal-command','T07',5,1,165],
  ['org-expire','T08',3,8,20],['export-expire','T10',10,11,30],
  ['qchat-one','T03、T06、组合一',4,20,110],['qchat-two','T03、T06、组合一',4,20,110]
]

// 图数固定为各自实际操作，不得用前一窗的预览去填第二次启动的证据。
const localModes=[['desk-order','T06',3],['desk-inbox','T12',3],['desk-roots','T01',5],['desk-split','T03、T04、组合二',4]]

/** 仅从本例独占夹具生成签发输入。普通工作区本机四组和主聊天两档确需重开，其余保持原窗单启。 */
function report(base,mode){
  // 本机业务使用独立回执和空计量，不能借主聊天实传报告补造重开场景。
  if(localModes.some(([key])=>key===mode))
    return {...base,场景:mode,实际外发模式:false,原件:{...base.原件,starts:2},结果:deskResult(mode)}
  return {...base,场景:mode,原件:{...base.原件,starts:mode.startsWith('qchat-')?2:1},结果:eighthResult(mode)}
}

test('旧登记互不借用，第八候选尚用占位时不读实装目录',()=>{
  for(const edition of [4,5,6,7])assert.equal(readyPin(edition),true)
  for(const edition of [0,3,9,'8',null])assert.equal(readyPin(edition),false)
  const {pin}=selection(['--preview-r8'])
  // 构建前后沿用同一项测试，不将占位视为签发，也不要求已签发的原件退回占位。
  if(pin.package==='0'.repeat(64)||pin.manifest==='1'.repeat(64))assert.equal(readyPin(8),false)
  else assert.equal(readyPin(8),true)
})

for(const [mode,,count,calls,tokens] of modes)test(mode+' 原启次数、原图、实传与费用缺一不可',t=>{
  const row=report(fixture(t,'r8').result,mode)
  const known=calls===1?1:Math.floor(calls/2)
  const facts=origins(row)
  assert.deepEqual(facts.Codex,{有量:known,未知:calls-known,实报:tokens})
  assert.equal(facts.来源,mode==='org-expire'?'仅实传验证':'真实传输')
  // 重开、真人、环回及其他同名产品不能从场景名直接推断。
  assert.equal((row.结果.截图??row.结果.结果.截图).length,count)
  assert.throws(()=>origins({...row,实际外发模式:false}))
  for(const edit of [{profiles:2},{starts:3-row.原件.starts},{原件复核:false},{安装:{产品:'Bandi W20 Candidate 7'}}])
    assert.throws(()=>origins({...row,原件:{...row.原件,...edit}}))
  // 每项只改一处，避免一个错误掩盖另一个。不能将费用未知改成免费，也不能将本题失败改写成部分成功。
  const invalid=change=>{
    const copy=structuredClone(row)
    change(copy.结果)
    assert.throws(()=>origins(copy))
  }
  invalid(data=>{data.操作='本人输入'})
  invalid(data=>{data.来源='原生客户端环回合成答复'})
  invalid(data=>{(data.截图??data.结果.截图).reverse()})
  invalid(data=>{data.额外字段='不应保留的虚构附言'})
  if(calls===1){
    // 进度是同一笔开发的过程数据，不能独立记账或追加问答明细。
    for(const edit of [{开发用量:null},{费用:0},{请求:2},{进度字节:0},{实传:[]}])
      invalid(data=>Object.assign(data,edit))
    return
  }
  const ledger=row.结果.结果.实传
  for(const edit of [{费用:0},{实报Token:0},{用途:'ask'}])
    invalid(data=>Object.assign(data.结果.实传[0],edit))
  invalid(data=>data.结果.实传.pop())
  invalid(data=>data.结果.实传.push(ledger[0]))
  // 保留旧按钮、误交本题、写出文件或给普通聊天另建任务均不构成成功凭证。
  const changes=mode==='org-expire'?[{发送点击:1},{本题:1},{换规则后仍勾选:true}]:
    mode==='export-expire'?[{过期后确认可用:true},{自然等待毫秒:299999},{写入:1}]:
      [{普通问题新增任务:1},{普通问题队列记录:1},{重开逐字一致:3}]
  for(const edit of changes)invalid(data=>Object.assign(data.结果,edit))
  for(const entry of ledger)entry.实报Token=null
  assert.equal(amount([origins(row).Codex]),'未知 '+calls+' 笔')
})

/** 以固定宽度空图在临时根建立原件，交给现有主归档器核验，返回独占批号。不接收实际路径。 */
function publish(area,index,mode){
  const id='test_00'+(index+1),row=report(area.result,mode)
  const path=join(area.prepare(id,row),'shots')
  mkdirSync(path)
  for(const name of row.结果.截图??row.结果.结果.截图){
    const width=Number(name.slice(-8,-4))
    writeFileSync(join(path,name),image(width),{flag:'wx'})
  }
  return id
}

test('九组实传归档整批复算只取原始六十四笔，其中一库两启仅限主聊天两组',t=>{
  const area=fixture(t,'r8'),selected={...selection(['--preview-r8']),pin:area.pin}
  const ids=modes.map(([mode],i)=>publish(area,i,mode))
  assert.deepEqual(area.run(['--save-r8',...ids]),ids)
  assert.deepEqual(area.run(['--check-r8']),ids)
  // 读取临时归档索引及原报告，覆盖实际目录生成时的同一投影。错图、换序、错包、异版逐项阻断。
  const rows=ids.map((id,i)=>{
    const folder=join(area.base,'实装',id)
    const index=JSON.parse(readFileSync(join(folder,'核验索引.json'),'utf8'))
    const bytes=readFileSync(join(folder,'result.json'))
    const row=indexedRow(id,index,bytes,selected)
    assert.deepEqual([row.mode,row.category,row.count],modes[i].slice(0,3))
    assert.throws(()=>indexedRow(id,{...index,截图数:index.截图数-1},bytes,selected))
    assert.throws(()=>indexedRow(id,{...index,清单:index.清单.toReversed()},bytes,selected))
    assert.throws(()=>indexedRow(id,index,bytes,{...selected,edition:7}))
    assert.throws(()=>indexedRow(id,index,bytes,{...selected,pin:selection(['--check-r7']).pin}))
    return row
  })
  assert.deepEqual(distribution(rows).操作,{脚本代点:9,脚本及系统代输:0,本人输入:0})
  assert.equal(amount(rows.map(r=>r.Codex)),'34 笔，1095 Token，另有 30 笔未知')
  assert.equal(amount(rows.map(r=>r.Antigravity)),'—')
  // 阅读页只保留可复查的证据定位、来源及计量，不复制中转原文、临时身份或运行数据。
  const page=render(rows,selected).toString('utf8')
  for(const part of ['65-P4-W20第八候选同版验收.md','9 批、9 个新库、11 次启动、44 张脱敏图',
    '34 笔，1095 Token，另有 30 笔未知','均无账单，费用未知','--check-r8','本人输入 0 批',
    '仅实传验证 1 批','真实传输 8 批','evidence/p4-w20-r8/实装/test_009/result.json'])
    assert.ok(page.includes(part),part)
  assert.doesNotMatch(page,/第七候选|请求字节|响应字节|题号|相对时间|进度字节|虚构双仓固定表头/)
  assert.throws(()=>render([...rows,rows[0]],selected))
  assert.throws(()=>render([rows[0],{...rows[1],build:'d'.repeat(64)}],selected))
})

for(const [mode] of localModes)test(mode+' 拒绝伪造本机业务、跨版、换题、漏图、执行或预留',t=>{
  const row=report(fixture(t,'r8').result,mode)
  const facts=origins(row),empty={有量:0,未知:0,实报:null}
  assert.deepEqual(facts,{操作:'脚本代点',来源:'本机功能',方式:'本机功能',Codex:empty,Antigravity:empty})
  // 拒绝原始安装身份不明、非同库重开和伪造另一组的事实，即使同为脚本代点。
  assert.throws(()=>origins({...row,实际外发模式:true}))
  assert.throws(()=>origins({...row,场景:mode==='desk-order'?'desk-inbox':'desk-order'}))
  for(const edit of [{profiles:2},{starts:1},{starts:3},{原件复核:false},{安装:{产品:'Bandi W20 Candidate 7'}}])
    assert.throws(()=>origins({...row,原件:{...row.原件,...edit}}))
  // 即使明细为空，附带实传通道或出现一次尝试，也不能归入本机无调用组。
  const data=row.结果,body=data.结果
  for(const change of [{操作:'本人输入'},{来源:'真实第三方 Codex'},{主窗新增:1},{实传:[]}])
    assert.throws(()=>origins({...row,结果:{...data,...change}}))
  for(const change of [{外发:1},{尝试:1},{已用:1},{预留:1},{实传:[]},{截图:body.截图.slice(1)},{截图:body.截图.toReversed()}])
    assert.throws(()=>origins({...row,结果:{...data,结果:{...body,...change}}}))
  // 不能只看两次启动与零计量。恢复须经过暂停并保持未勾选，下一项须跳过已撤任的第二项。
  const drift={
    'desk-order':[{前题撤回:0},{后题状态:['等待前序','等待调度','等待调度','等待调度']},{确认恢复:0},{重开未勾选验证:false},{任务:1}],
    'desk-inbox':[{第二项撤任:0},{主动下一项:[1,2]},{待派发数:[3,2,3]},{原失效项无目标:false},{草案未改写:false},{派发:1}],
    // 手选不能自动授予目录，重复原文的提示也不能代替同号业务请求的幂等核验。
    'desk-roots':[{目录授权:1},{同名来源:1},{原绑定一致:false},{手动终端退出码:1},{重开回查同名来源:1}],
    'desk-split':[{取消项:1},{同号重放新增:1},{另建点击:1},{重复原文提示:false},{原窗及重开待确认:[2,3]}]
  }[mode]
  for(const change of [{原库重开:false},{验证:1},...drift])
    assert.throws(()=>origins({...row,结果:{...data,结果:{...body,...change}}}))
})

test('四组本机归档各一库两次启动，不向已有实传统计追加未知笔数',t=>{
  const area=fixture(t,'r8'),selected={...selection(['--preview-r8']),pin:area.pin}
  const ids=localModes.map(([mode],i)=>publish(area,i,mode))
  assert.deepEqual(area.run(['--save-r8',...ids]),ids)
  assert.deepEqual(area.run(['--check-r8']),ids)
  // 仅从本次临时归档取十五张图的索引和结果。只改版次、图数或互换批号仍应被拒绝。
  const rows=ids.map((id,i)=>{
    const folder=join(area.base,'实装',id)
    const index=JSON.parse(readFileSync(join(folder,'核验索引.json'),'utf8'))
    const bytes=readFileSync(join(folder,'result.json'))
    const row=indexedRow(id,index,bytes,selected)
    assert.deepEqual([row.mode,row.category,row.profiles,row.starts,row.count],[...localModes[i].slice(0,2),1,2,localModes[i][2]])
    assert.throws(()=>indexedRow(id,index,bytes,{...selected,edition:7}))
    assert.throws(()=>indexedRow(id,{...index,截图数:localModes[i][2]+1},bytes,selected))
    assert.throws(()=>indexedRow(ids[(i+1)%ids.length],index,bytes,selected))
    return row
  })
  // 一次实际提问或验证都没有，来源与计量不应推断为缺费率、用量丢失或真实引擎恢复。
  const page=render(rows,selected).toString('utf8')
  for(const part of ['4 批、4 个新库、8 次启动、15 张脱敏图','脚本代点 4 批','本机功能 4 批','真实传输 0 批',
    '第三方 Codex 已记录 —。Antigravity 已记录 —。','普通工作区同库重开','外发为零'])
    assert.ok(page.includes(part),part)
  const meters=origins(report(area.result,'qchat-one'))
  assert.equal(amount([meters.Codex,...rows.map(row=>row.Codex)]),amount([meters.Codex]))
  assert.doesNotMatch(page,/第七候选|仅做两轮四项验证|第四句通过个人问答|未知 \d+ 笔/)
})
