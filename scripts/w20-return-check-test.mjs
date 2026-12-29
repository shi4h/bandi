import assert from 'node:assert/strict'
import {test} from 'node:test'
import {returnCheck,visitInstalled,visitTrail} from './w20-return-check.mjs'
import {visitProof,visitShots} from './w20-visit-proof.mjs'

const stages=['总览','同项目','成员','负责人','目录返回','换任','重入']

/** 内存中只构造相等性所需的虚构标识。文件页和原项目是同次查看，另五次显式进入均应单独重核。 */
function trial(){
  return [1,2,3,4,4,5,6].map(i=>({approvalId:'abcd0000-0000-0000-0000-000000000001',stamp:String(i).repeat(64)}))
}

test('只允许目录返回复用同一印记，换任与重入分别重核原申请',()=>{
  const history=trial()
  for(const [i,stage] of stages.entries()){
    const visible=history.slice(0,i+1)
    visitTrail(visible,stage)
    assert.throws(()=>visitTrail(visible,stages[(i+1)%stages.length]))
  }
  assert.throws(()=>visitTrail([],'总览'))
  for(const wrong of [null,{},...['','x','0'.repeat(63)].map(stamp=>({...trial()[0],stamp}))])
    assert.throws(()=>visitTrail([wrong],'总览'))
  assert.throws(()=>visitTrail([...history,history[0]],'重入'))
})

test('拒绝旧印记复活、同名申请代换、目录返回误收权和不完整核对号',()=>{
  for(const [index,row] of trial().entries()){
    const replacement=trial()
    replacement[index].approvalId='abcd0000-0000-0000-0000-000000000002'
    assert.throws(()=>visitTrail(replacement,'重入'))
    // 同一条记录带其他回执也不是真正的原入口。
    for(const bad of [{stamp:row.stamp.substring(1)},{stamp:row.stamp.toUpperCase()+'C'},{额外字段:true}]){
      const mixed=trial()
      Object.assign(mixed[index],bad)
      assert.throws(()=>visitTrail(mixed,'重入'))
    }
    for(let prior=0;prior<index;prior++){
      if(index===4&&prior===3)continue
      const changed=trial()
      changed[index].stamp=changed[prior].stamp
      assert.throws(()=>visitTrail(changed,'重入'))
    }
  }
  const reset=trial()
  reset[4].stamp='a'.repeat(64)
  assert.throws(()=>visitTrail(reset,'重入'))
})

test('真实、缺配置、错用途及外接项目协议不得调用预检启动器',async()=>{
  let starts=0
  const launch=()=>{starts++}
  for(const stage of ['installed','candidate','candidate-stage','other',undefined])
    await assert.rejects(returnCheck({launch,stage}))
  await assert.rejects(returnCheck({launch,stage:'stage',control:{}}))
  for(const stage of ['stage','candidate','candidate-stage','other',undefined])
    await assert.rejects(visitInstalled({launch,stage,control:{read(){},write(){}}}))
  for(const control of [undefined,null,{}, {read(){}}, {write(){}}])
    await assert.rejects(visitInstalled({launch,stage:'installed',control}))
  assert.equal(starts,0)
})

/** 只用内存计数验证归档字段。这里没有任何可执行通道或真实提议，也不读取历史批次。 */
function report(){
  return {操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量:124,进度次数:3,
    请求字节:785,响应字节:2500,耗时毫秒:299,费用:null,额外窗口:0,
    结果:{场景:'T14',原申请:1,核对次数:7,新印记:6,目录返回保持:true,换任交付不变:true,离开拒绝读取:true,
      独立拒绝:1,任务尝试:1,开发结算:'已停止',写入:0,命令:0,复核:0,额外窗口:0},
    截图:['T14-换任待批-1280.png','T14-重入原申请-1280.png']}
}

/** 任一层缺证都要在计量前阻断。不输出异常值，避免归档失败时记录可能混入的身份字段。 */
function refuse(data,mode='w20-visit'){
  const calls=[]
  assert.throws(()=>visitProof(mode,data,row=>calls.push(row)),{message:'实装换任后的原审批或单次提议回执不符'})
  assert.deepEqual(calls,[])
}

test('只计量唯一开发提议，原申请的七次核对与两张实装图均不是新投递',()=>{
  const calls=[]
  assert.deepEqual(visitShots,{'w20-visit':'T14-换任待批-1280 T14-重入原申请-1280'})
  visitProof('w20-visit',report(),row=>calls.push(row))
  assert.deepEqual(calls,[{请求字节:785,响应字节:2500,耗时毫秒:299,实报Token:124,费用:null}])
})

test('预检、重复投递、估算用量、失联、换任改派、误执行和补图一律拒绝',()=>{
  for(const mode of ['stage-w20-preflight-visit','w20-brief-live','w20-preflight-visit',null,'toString'])
    refuse(report(),mode)
  const {截图}=report()
  for(const patch of [{来源:'本机合成提议'},{操作:'本人'},{请求:2},{费用:0},{开发用量:0},{额外窗口:1},
    {截图:截图.slice(1)},{截图:[...截图].reverse()},{截图:[...截图,截图[0]]},{截图:[截图[0],截图[0]]},
    {截图:['../'+截图[0],截图[1]]},{额外字段:true},{进度次数:33,耗时毫秒:10000},{进度次数:0},{耗时毫秒:298},
    {响应字节:2},{响应字节:4194305},{请求字节:65537},{结果:null}])refuse({...report(),...patch})
  // 分别去掉每个字段，再用看似等值的数字或布尔值代替。缺证不能由另一层的相同计数补齐。
  for(const nested of [false,true]){
    const source=nested?report().结果:report()
    for(const [key,value] of Object.entries(source)){
      const bare=report(),target=nested?bare.结果:bare
      delete target[key]
      refuse(bare)
      for(const wrong of [true,false,0,1,'待核实',null]){
        if(value===wrong)continue
        // 单帧、单字节请求和单个 Token 都可能是合法正数，不能把样本中恰好较大的读数当成业务下限。
        if(wrong===1&&['开发用量','请求字节','进度次数'].includes(key))continue
        target[key]=wrong
        refuse(bare)
      }
    }
  }
  for(const body of [null,[],{},false])refuse(body)
})
