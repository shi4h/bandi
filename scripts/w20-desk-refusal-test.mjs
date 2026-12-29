import assert from 'node:assert/strict'
import {test} from 'node:test'
import {refusalInstalled,refusalReport,staleRefusal} from './w20-desk-refusal.mjs'
import {refusalProof,refusalShots} from './w20-desk-refusal-proof.mjs'
import {safeJson} from './win-report.mjs'

const modes=['w20-refusal-keep','w20-refusal-undo','w20-refusal-command']

/** 原生进度与窗口终态独立造样，核对各分支的实际命令、回执、保留与图序。测试不触及真实控制器。 */
function fixture(index){
  const mode=modes[index],label=['拒测保留','拒测后撤销','拒测后重提'][index]
  const width=[1440,1280,1024][index],origin={frames:2,bytes:130}
  const views=['写入申请','已写回执','拒绝测试',index?'另批静置':'保留差异','终态']
  const images=views.map(name=>label+'-'+name+'-'+width+'.png')
  const result=index===2?{...origin,settled:'done',review:'unused'}:{...origin,settled:'stopped'}
  const inputs={origin,images,span:1201}
  const frame=refusalReport(mode,inputs,{result})
  const report={操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量:165,进度次数:2,
    进度字节:130,请求字节:5780,响应字节:3500,耗时毫秒:3150,费用:null,额外窗口:0,结果:frame.refusal,截图:images}
  return {mode,inputs,result,report}
}

for(const [index,mode] of modes.entries()){
  test(mode+' 本次真实控制器只收单一分支结算及一次计量',()=>{
    const {inputs,report}=fixture(index),rows=[]
    const r=report.结果
    assert.deepEqual([r.命令,r.撤销,r.已写保留,r.实际回执,r.新号批准],[[0,0,true,1,0],[0,1,false,2,1],[1,0,true,2,1]][index])
    assert.deepEqual([r.原命令拒绝,r.原命令领取,r.原命令回执,r.旧号拒绝冲突],[1,0,0,Number(!!index)])
    assert.deepEqual(refusalShots[mode].split(' ').map(v=>v+'.png'),inputs.images)
    refusalProof(mode,JSON.parse(safeJson(report)),data=>rows.push(data))
    assert.deepEqual(rows,[{耗时毫秒:3150,请求字节:5780,响应字节:3500,实报Token:165,费用:null}])
  })

  test(mode+' 禁止漏项、混组、虚报额外授权、缺失用量和已使用复核',()=>{
    const {inputs,result,report}=fixture(index),rows=[]
    const refuse=value=>assert.throws(()=>refusalProof(mode,value,item=>rows.push(item)),/DESK_REFUSAL_PROOF/)
    for(const field of Object.keys(report.结果)){
      const copy=structuredClone(report)
      delete copy.结果[field]
      refuse(copy)
    }
    // 数据字段、终帧与计量必须在同一时点被核对，不能先入账后发现错项。
    for(const change of [{开发用量:null},{费用:0},{额外窗口:1},{请求:2},{进度字节:3501},{耗时毫秒:120},
      {审批号:'虚构'},{截图:inputs.images.toReversed()}])refuse({...report,...change})
    for(const patch of [{原命令领取:1},{命令:2},{静置毫秒:1199},{静置毫秒:100000},{原拒绝可查:false},
      {原尝试:'待核实'},{补样:1},{复核:1},{补发:1},{关联原写入:false}])refuse({...report,结果:{...report.结果,...patch}})
    for(const change of [{settled:'unknown'},{review:'reviewed'},{frames:3},{许可:'虚构'}])
      assert.throws(()=>refusalReport(mode,inputs,{result:{...result,...change}}))
    refuse(fixture((index+1)%3).report)
    assert.throws(()=>refusalReport(mode,inputs,{lost:true}))
    assert.deepEqual(rows,[])
  })
}

test('补充反例只携带旧拒绝，不得发送允许、后续提议或错误申请号',async()=>{
  const calls=[],target={taskId:'虚构'},first={approvalId:'旧',stamp:'原'},other={approvalId:'新',stamp:'另'}
  // 仅给浏览器函数一份内存拒绝返回。先检查错误新号与旧印记均在发出前阻止，再查原决定未额外附带动作。
  const page={evaluate:async(fn,args)=>{
    const invoke=Function('window','crypto','return ('+fn.toString()+')')(
      {actionApproval:async row=>{calls.push(row);return {requestId:row.requestId,error:'REVISION_CONFLICT'}}},
      {randomUUID:()=>'本次'})
    return invoke(args)
  }}
  for(const patch of [{stamp:first.stamp},{approvalId:first.approvalId}])
    await assert.rejects(staleRefusal(page,target,first,{...other,...patch}))
  await staleRefusal(page,target,first,other)
  assert.deepEqual(calls,[{op:'decide',requestId:'本次',target,approvalId:'旧',stamp:'原',allow:false,reason:''}])
  await assert.rejects(staleRefusal({evaluate:async()=>false},target,first,other))
})

test('未登记实装或错模式不启动工作区',async()=>{
  let called=false
  const launch=()=>{called=true}
  for(const mode of [...modes,'w20-desk-undo','w20-refusal-keep-local',null])
    await assert.rejects(refusalInstalled({mode,launch,stage:'stage'}))
  assert.equal(called,false)
})
