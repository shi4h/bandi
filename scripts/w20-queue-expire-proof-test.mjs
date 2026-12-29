import assert from 'node:assert/strict'
import {mkdirSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {docExpire} from './w20-doc-expire.mjs'
import {expiryGuard} from './w20-expire-runtime.mjs'
import {queueExpire} from './w20-queue-expire.mjs'
import {queueExpiryProof,queueExpiryShots} from './w20-queue-expire-proof.mjs'
import {testArea} from './win-test-area.mjs'

const mode='queue-expire'
const images=['T08-步骤四证就绪-1280.png','T08-步骤自然到期-1280.png','T08-步骤重新查看-1024.png']

/** 合成四笔有不同耗时和收发量的验证。两个用量未知，仍须逐笔列示且不能发出本题。 */
function sample(){
  const 实传=[null,2,3,null].map((实报Token,i)=>({用途:'verify',耗时毫秒:i,请求字节:77+i,
    响应字节:98+i,实报Token,费用:null}))
  return {操作:'脚本代点',来源:'真实第三方 Codex',结果:{原任务:2,验证:4,本题:0,尝试:0,用量新增:0,
    原位到期:true,旧发送可点:false,服务端已失效:true,重看未勾选:true,原文一致:true,
    初始剩余毫秒:100000,实际等待毫秒:101800,实传,截图:[...images]}}
}

/** 失败必须只有固定短码。整批失败时，包括前面三笔正确的验证在内，都不得提前进入汇总。 */
function reject(data,name=mode){
  let seen=0
  assert.throws(()=>queueExpiryProof(name,data,()=>{seen++}),/^Error: QUEUE_EXPIRE_(PROOF|DURATION)$/)
  assert.equal(seen,0)
}

test('原位观察允许的计时边界、原尺寸和四笔用量逐笔保留',()=>{
  assert.deepEqual(queueExpiryShots,{[mode]:images.map(n=>n.slice(0,-4)).join(' ')})
  for(const [remaining,elapsed] of [[1,1501],[120000,150000],[100000,101800]]){
    const data=sample(),seen=[]
    Object.assign(data.结果,{初始剩余毫秒:remaining,实际等待毫秒:elapsed})
    Object.assign(data.结果.实传[0],{请求字节:65536,响应字节:4194304})
    const before=structuredClone(data)
    queueExpiryProof(mode,data,row=>seen.push(row))
    assert.deepEqual(seen,before.结果.实传)
    assert.deepEqual(data,before)
  }
})

test('缺完整原位时长、旧按钮残留、本题投递或重看恢复勾选不能作为通过凭证',()=>{
  for(const [remaining,elapsed] of [[0,1800],[-1,1800],[120001,122000],[1.5,1800],[100000,101499],
    [100000,130001],[100000,101800.5],[100000,'101800'],[100000,null]]){
    const data=sample()
    Object.assign(data.结果,{初始剩余毫秒:remaining,实际等待毫秒:elapsed})
    reject(data)
  }
  // 不能只靠旧按钮消失推断服务失效，重看必须仍为原文、未勾选且不增加尝试。
  for(const edit of [{旧发送可点:true},{原位到期:false},{服务端已失效:false},{重看未勾选:false},
    {原文一致:false},{本题:1},{尝试:1},{用量新增:1},{原任务:1},{验证:5},{原位到期:1}]){
    const data=sample()
    Object.assign(data.结果,edit)
    reject(data)
  }
})

test('拒绝多余字段、错场景、附带原文、错档和缺图，不从清单接受任意文件名',()=>{
  const data=sample()
  for(const other of ['doc-expire','queue-blocked','qgate'])reject(data,other)
  for(const edit of [{来源:'原生客户端环回合成答复'},{操作:'本人输入'},{原文:'虚构文字'}])reject({...data,...edit})
  for(const key of Object.keys(data.结果)){
    const copy=sample()
    delete copy.结果[key]
    reject(copy)
  }
  // 所有图名均由脚本指定。调序、重复图和外层携带一份未列图都不属于本次三个观察点。
  for(const 截图 of [images.slice(1),[...images].reverse(),[images[0],images[0],images[2]],
    [...images,'多余-1280.png'],['../虚构.png',...images.slice(1)]]){
    reject({...data,结果:{...data.结果,截图}})
  }
  reject({...data,结果:{...data.结果,题号:'虚构'}})
})

test('末笔超额、未知量补零、费用补零、漏笔或重复补发均在四笔汇总前拒绝',()=>{
  for(const edit of [{请求字节:65537},{响应字节:4194305},{请求字节:0},{响应字节:0},{请求字节:1.5},
    {响应字节:'42'},{实报Token:0},{实报Token:-1},{实报Token:undefined},{实报Token:false},
    {实报Token:Number.MAX_SAFE_INTEGER+1},{耗时毫秒:-1},{耗时毫秒:true},{费用:0},{费用:undefined},
    {用途:'ask'},{题号:'虚构'}]){
    const data=sample()
    Object.assign(data.结果.实传[3],edit)
    reject(data)
  }
  // 空行与缺行都不能借数组长度通过，也不要在异常里显示该行任何值。
  const data=sample(),rows=data.结果.实传
  for(const 实传 of [rows.slice(1),[...rows,rows[0]],[...rows.slice(0,3),null]])
    reject({...data,结果:{...data.结果,实传}})
  assert.throws(()=>queueExpiryProof(mode,data,null),/QUEUE_EXPIRE_PROOF/)
})

/** 新临时根只放空截图目录。用禁止启动的函数辨别是否越过校验，原进程环境仅保留引用，绝不枚举其中的值。 */
function harness(t,scenario){
  const {root}=testArea(t,'win-report')
  const batch=join(root,'bandi-w20-test_001'),output=join(batch,'shots')
  mkdirSync(output,{recursive:true})
  const fields=['home','python','cli','node','repo','binary']
  const paths=Object.fromEntries(fields.map(key=>[key,join(root,'虚构 路径',key)]))
  const input={...paths,scratch:join(root,'bandi-questions-test_002')}
  const run=scenario===mode?queueExpire:docExpire
  let calls=0
  /** 仅在本用例进程注入虚构路径字符串。返回检查函数的结果，异常也要归还原环境引用。 */
  async function isolated(runtime,check){
    const previous=process.env
    try{
      process.env={TEMP:batch,TMP:batch,TMPDIR:batch,BANDI_WIN_ACCEPTANCE:'installed',
        BANDI_W20_CANDIDATE:'1',BANDI_CODEX_RUNTIME:runtime}
      return await check({mode:scenario,stage:'installed',output,runtime})
    }finally{process.env=previous}
  }
  /** 用本例参数调用真实入口，任何越过校验的调用都在打开应用前立即中止。 */
  function attempt(runtime,options={}){
    const launch=()=>{calls++;throw Error('禁止启动替身')}
    return isolated(runtime,params=>run({...params,...options,launch}))
  }
  return {batch,output,input,attempt,isolated,calls:()=>calls,offline:{...Object.fromEntries(fields.map(key=>[key,'offline'])),
    scratch:input.scratch}}
}

const scenarios=[[mode,'QUEUE_EXPIRE_'],['doc-expire','DOC_EXPIRE_']]
for(const [scenario,prefix] of scenarios)test(scenario+' 只接受普通实装运行时，拒绝非空离线和环回',async t=>{
  const {batch,input,attempt,calls,offline}=harness(t,scenario)
  const local=home=>({...input,home:join(batch,home)})
  const codes=[]
  for(const value of [offline,local('bandi-w20-loop-test_002'),local('bandi-drift-test_002'),
    local('BANDI-W20-LOOP-TEST_002'),{...input,cli:'offline'},{...input,python:null},{...input,额外:'虚构'},
    {...input,scratch:join(batch,'bandi-w20-t05-test_002')},{}])
    codes.push(await attempt(JSON.stringify(value)).catch(error=>error.message))
  assert.deepEqual(codes,Array(9).fill(prefix+'RUNTIME'))
  // 解析失败只返回固定短码，不可将无效 JSON 中的文字传给失败摘要。
  await assert.rejects(attempt('错误的虚构内容'),{message:prefix+'RUNTIME'})
  const runtime=JSON.stringify(input)
  await assert.rejects(attempt(runtime,{runtime:JSON.stringify(local('其他'))}),{message:prefix+'RUNTIME'})
  assert.equal(calls(),0)
  await assert.rejects(attempt(runtime),/禁止启动替身/)
  assert.equal(calls(),1)
})

for(const [scenario,prefix] of scenarios)test(scenario+' 拒绝预检、其他场景、已有证明或旧工作区',async t=>{
  const {batch,input,attempt,calls}=harness(t,scenario),runtime=JSON.stringify(input)
  const otherMode=scenario===mode?'doc-expire':mode
  for(const options of [{stage:'stage'},{mode:otherMode},{output:batch}])
    await assert.rejects(attempt(runtime,options),{message:prefix+(options.output?'ROOT':'MODE')})
  // 每个反例独享新建根，旧标志只写入本测试的占位文件，禁止碰触实际工作区。
  for(const file of ['queue-expire-proof.json','doc-expire-proof.json','workspace-w20.json','.w20-created','shots']){
    const other=harness(t,scenario)
    writeFileSync(file==='shots'?join(other.output,'虚构.png'):join(other.batch,file),'虚构',{flag:'wx'})
    await assert.rejects(other.attempt(JSON.stringify(other.input)),{message:prefix+'USED'})
    assert.equal(other.calls(),0)
  }
  assert.equal(calls(),0)
})

for(const [scenario,prefix] of scenarios)test(scenario+' 启动后允许本轮生成标记，重建同名原根或截图目录则拒绝',async t=>{
  for(const part of ['batch','output']){
    const scope=harness(t,scenario)
    await scope.isolated(JSON.stringify(scope.input),params=>{
      const guard=expiryGuard(scenario,params)
      mkdirSync(join(scope.batch,'.w20-created'))
      writeFileSync(join(scope.output,'虚构.png'),'虚构',{flag:'wx'})
      guard()
      // 只改名本次新建的测试子目录，并保留原件，确保同名替身不是原来的目录身份。
      const folder=scope[part]
      renameSync(folder,folder+'-原件')
      mkdirSync(scope.output,{recursive:true})
      assert.throws(guard,{message:prefix+'IDENTITY'})
    })
  }
})
