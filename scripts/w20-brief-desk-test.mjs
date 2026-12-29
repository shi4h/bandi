import assert from 'node:assert/strict'
import test from 'node:test'
import {fixture as environment} from './w20-archive-fixtures.mjs'
import {groups,validate} from './w20-archive.mjs'
import {origins} from './w20-evidence-map.mjs'
import {briefDesk,checkReads} from './w20-brief-desk.mjs'
import {dates,inspectQueue} from './w20-brief-desk-setup.mjs'
import {fullFacts} from './w20-brief-desk-compare.mjs'
import {briefDeskProof,briefDeskShots} from './w20-brief-desk-proof.mjs'

const mode='brief-desk'
const pictures=['T14-专属首任-1440','T14-公共首任-1440','T15-仅选期限-1280','T15-代表与最近截止-1440',
  'T15-手动调整-1024','T15-撤权后原行撤下-1024','T15-公共任职空缺-1280']

/** 只在内存给出独立的预期形状，不打开任何工作区、不产出运行记录，不把这份假设当实窗结果。 */
function fixture(){
  return {操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:{
    原生角色:'desk',有Git:true,双仓绑定:0,项目:3,首任:['专属','公共'],已确认任务:3,
    按次查询:[[1,1,0],[2,2,0],[3,3,0],[4,4,0],[5,5,0]],取消影响无查询:true,未选字段隐藏:true,
    仅期限顺序:['乙','甲'],全字段顺序:['甲','乙'],甲代表任务:1,甲最近截止任务:2,待决定数:[2,1],
    等待方:['等我','等我'],时长:['未知','未知'],影响:['阻塞上线（用户指定）','影响未设置'],
    手调顺序:['乙','甲'],恢复顺序:['甲','乙'],手调无调度:true,撤权后甲隐藏:true,乙空缺:'未知',
    并发名额:1,额度:0,尝试:0,预留:0,已用:0,外发:0,截图:pictures.map(name=>name+'.png')}}
}

test('拒绝将本机代点升格为真人、实传或其他工作区，也拒绝新增和删减字段',()=>{
  const valid=fixture()
  assert.equal(briefDeskProof(mode,valid),true)
  assert.equal(briefDeskShots[mode],pictures.join(' '))
  assert.throws(()=>briefDeskProof('brief',valid))
  for(const key of ['操作','来源','主窗新增','项目编号']){
    assert.throws(()=>briefDeskProof(mode,{...valid,[key]:'真人'}))
  }
  // 每项证明都必须提供，零副作用按数字严格核对，不能只找截图或靠布尔真值过关。
  for(const key of Object.keys(valid.结果)){
    const changed=fixture()
    delete changed.结果[key]
    assert.throws(()=>briefDeskProof(mode,changed))
    changed.结果[key]=null
    assert.throws(()=>briefDeskProof(mode,changed))
  }
})

test('虚构数量、借用代表项、把未知写成零、错图和额外投递均不能归档',()=>{
  const valid=fixture(),files=valid.结果.截图
  for(const patch of [{首任:['公共','专属']},{已确认任务:2},{甲代表任务:2},{甲最近截止任务:1},
    {撤权后甲隐藏:false},{原生角色:'brief'},{乙空缺:'0 项待决定'},{时长:['已等 1 分钟','未知']},
    {额度:1},{预留:1},{已用:1},{尝试:1},{外发:1},{双仓绑定:1},{手调无调度:false},{未选字段隐藏:false},
    {截图:files.slice(1)},{截图:files.toReversed()},{截图:[...files,'额外.png']},{路径:'不应收录'}]){
    assert.throws(()=>briefDeskProof(mode,{...valid,结果:{...valid.结果,...patch}}))
  }
})

test('计量必须按轮同时增加，取消、撤权、手调和未选项目不能增加读数',()=>{
  const seen=[]
  checkReads(seen,[0,0,0],false)
  for(let n=1;n<=5;n++){
    for(const bad of [[n,n-1,0],[n-1,n,0],[n,n,1],[n,n,0,0],[n+1,n+1,0]])
      assert.throws(()=>checkReads(seen,bad,true))
    assert.throws(()=>checkReads(seen,[n,n,0],false))
    checkReads(seen,[n,n,0],true)
    checkReads(seen,[n,n,0],false)
  }
  assert.throws(()=>checkReads(seen,[6,6,0],true))
  assert.deepEqual(seen,fixture().结果.按次查询)
})

/** 仅模拟队列公开的结构化投影。任务号和任职名限测试内存，首任一人兼任、三个独立排队身份。 */
function stage(){
  const plans=[['甲书展','小林',1],['甲书展','小林',2],['乙灯会','资料 Bot',1]].map(([scope,owner,number],i)=>({
    scope,owner,number,goal:'虚构标牌'+i,id:'测试项'+i,due:dates(17-i).display}))
  const tasks=plans.map(({id,scope,goal,owner},i)=>({
    scope,goal,scopeId:scope+'范围',taskId:id,itemId:'条目'+i,lead:owner,delivery:owner,sameOwner:true,version:1,
    executor:owner,engine:'Codex',attempts:0,status:'等待额度',budget:{limit:0,used:0,held:0,revision:0}}))
  return {plans,view:{capacity:1,occupied:0,simulated:false,tasks}}
}

test('三项独立排队，撤销乙只能暂停乙，不允许将原签名改成空缺或冒充新任',()=>{
  const {plans,view}=stage()
  assert.deepEqual(inspectQueue(view,plans),['甲书展范围','乙灯会范围'])
  assert.throws(()=>inspectQueue(view,plans,true))
  for(const patch of [{simulated:true},{capacity:2},{occupied:1},{tasks:view.tasks.slice(0,2)}])
    assert.throws(()=>inspectQueue({...view,...patch},plans))
  // 错误改派、同名另项、条目重复、隐藏预算修订和其他项目受牵连都必须阻断。
  const last=view.tasks[2]
  Object.assign(last,{lead:'待指定',sameOwner:false,status:'已暂停'})
  inspectQueue(view,plans,true)
  assert.throws(()=>inspectQueue(view,plans))
  for(const patch of [{delivery:'待指定'},{version:2},{status:'等待额度'},{taskId:plans[0].id},{scopeId:view.tasks[0].scopeId},
    {itemId:view.tasks[0].itemId},{attempts:1},{budget:{...last.budget,revision:1}},{budget:{...last.budget,held:1}}]){
    const changed=structuredClone(view)
    Object.assign(changed.tasks[2],patch)
    assert.throws(()=>inspectQueue(changed,plans,true))
  }
  view.tasks[1].status='已暂停'
  assert.throws(()=>inspectQueue(view,plans,true))
})

test('日历卡与简报分列，错误混用甲两单期限、等待时长和未经确认的影响均拒绝',()=>{
  const {plans}=stage(),[first,next,b]=plans
  assert.match(dates(17).original,/^2031-05-17 09:30:00 UTC[+-]\d\d:\d\d$/)
  const lines=['2 项待决定（等待额度 2） · 项目最近截止时间 '+next.due,
    '代表事项 · 任务 #1 v1　等待额度 · 等我 · 阻塞上线（用户指定） · 截止时间 '+first.due+' · 等待时长未知',
    '建议依据　等我优先 · 按已确认影响 · 截止从早到晚']
  assert.equal(fullFacts(lines,plans,0).task,1)
  fullFacts(['1 项待决定（等待额度 1）','代表事项 · 任务 #1 v1　等待额度 · 等我 · 影响未设置 · 最近截止时间 '+b.due+
    ' · 等待时长未知','建议依据　等我优先 · 截止从早到晚'],plans,1)
  // 授权字段必须逐字来自开窗时的原依据，不能误读为当前运行时长或依赖机器人建议。
  for(const [from,to] of [[next.due,first.due],[first.due,next.due],['任务 #1','任务 #2'],['等我','等外部'],
    ['等待时长未知','刚开始等待'],['用户指定','Bot 建议，未确认'],['等待额度 2','等待额度 1']])
    assert.throws(()=>fullFacts(lines.map(line=>line.replace(from,to)),plans,0))
})

test('非本批模式或无效阶段在调用启动入口之前即拒绝',async()=>{
  let launched=false
  const launch=()=>{launched=true}
  for(const [name,stage] of [['brief','stage'],[mode,'其他']])
    await assert.rejects(briefDesk({mode:name,stage,launch,output:''}))
  assert.equal(launched,false)
})

for(const edition of ['r7','r8'])test(edition+' 普通简报归档只收本轮单窗七图与零外发，来源和代表项目必须重核',t=>{
  const {result}=environment(t,edition),old=environment(t,'r6').result
  const row={...result,场景:mode,原件:{...result.原件,starts:1},实际外发模式:false,结果:fixture()}
  const {profiles,starts,...proof}=result.原件
  assert.deepEqual(JSON.parse(validate(row,proof)),row)
  assert.deepEqual(groups('',row,true),[{folder:'shots',names:row.结果.结果.截图}])
  // 同一产品号也不能借用旧包、本机模拟或双引擎样本，未调用不表示客户端上报零 Token。
  const absent={有量:0,未知:0,实报:null}
  assert.deepEqual(origins(row),{操作:'脚本代点',来源:'本机功能',方式:'本机功能',Codex:absent,Antigravity:absent})
  const {profiles:oldCount,starts:oldStart,...prior}=old.原件
  assert.throws(()=>validate({...row,原件:{...old.原件,starts:1}},prior),/第七候选/)
  assert.throws(()=>validate({...row,原件:{...row.原件,starts:2}},proof))
  // 两个层次均需拦截，避免独立生成阅读页时把缺失结果当作原件。
  for(const altered of [{实际外发模式:true},{结果:{...row.结果,操作:'本人输入'}},
      {结果:{...row.结果,结果:{...row.结果.结果,甲最近截止任务:1}}},
      {结果:{...row.结果,结果:{...row.结果.结果,外发:1}}}]){
    assert.throws(()=>validate({...row,...altered},proof))
    assert.throws(()=>origins({...row,...altered}))
  }
})
