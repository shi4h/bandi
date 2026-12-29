import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {linkSync,mkdirSync,readFileSync,renameSync,statSync,writeFileSync} from 'node:fs'
import {testArea} from './win-test-area.mjs'
import {approved} from './win-accept-archive.mjs'
import {prior,after} from './auth-proof.mjs'
import {reviewDrift} from './w20-review-drift.mjs'
import {driftChannel} from './w20-review-drift-channel.mjs'
import {driftFiles} from './w20-review-drift-files.mjs'
import {reviewDriftProof} from './w20-review-drift-proof.mjs'

test('安装前和缺控制器不会创建工作区',async()=>{
  let starts=0
  const launch=()=>starts++
  await assert.rejects(reviewDrift({launch,control:{},stage:'stage'}),/DRIFT_MODE/)
  await assert.rejects(reviewDrift({launch,stage:'installed'}),/DRIFT_MODE/)
  assert.equal(starts,0)
})

/** 单次合成业务帧仅供检查协议边界，没有实际网络、客户端、用户资料或回执。 */
async function trial(active=true){
  const queue=[],steps=[],writes=[],developer=randomUUID(),attemptId=randomUUID()
  const control={read:async()=>queue.shift(),write:message=>writes.push(message)}
  const channel=driftChannel(control,stage=>steps.push(stage))
  const question='W17-1234567890abcdef',links={session:'a'.repeat(64),turn:'b'.repeat(64),installation:'c'.repeat(64)}
  /** 每次仅给既有观察器提供下一个收件，不会为重试补造第二个候选。 */
  async function pass(...rows){
    queue.push(...rows)
    return channel.read()
  }
  await pass({case:question})
  channel.write({reserved:developer})
  const claim={case:question,attemptId:developer,links:{thread:'d'.repeat(64),turn:'e'.repeat(64),installation:'f'.repeat(64)}}
  await pass(claim)
  channel.write({permitted:true})
  // 先完成独立开发候选及进度。首个真实业务正文观察必须与配置挑战区分。
  await pass({case:question,attemptId:developer,progress:{seq:1,bytes:56}})
  await pass({...claim,answer:{case:question}})
  const input={scopeId:randomUUID(),taskId:randomUUID(),planVersion:1,version:2,developerId:randomUUID(),
    reviewerId:randomUUID(),test:{attemptId:randomUUID()},sourceStamp:'二版',testStamp:'测试'}
  channel.write({manualReview:{attemptId,input}})
  await pass({check:attemptId,sequence:1})
  channel.write({eligible:true,sequence:1})
  if(active){
    await pass({reviewFrame:attemptId,links},{check:attemptId,sequence:2})
    channel.write({eligible:true,sequence:2})
  }
  const candidate={opinion:{attemptId,status:'candidate',columns:true,empty:true,links}}
  return {pass,steps,writes,channel,candidate,terminal:{frames:1,bytes:56,settled:'done',review:'unknown'}}
}

test('原肯定意见只过一次，原样交还且必须有准确未知终态',async()=>{
  const {pass,steps,writes,channel,candidate,terminal}=await trial()
  assert.deepEqual(steps,['proposal','active'])
  assert.throws(()=>channel.terminal(terminal),/DRIFT_TERMINAL/)
  const original=structuredClone(candidate)
  const forwarded=await pass(candidate)
  assert.equal(forwarded,candidate)
  assert.deepEqual(forwarded,original)
  assert.deepEqual(steps,['proposal','active','candidate'])
  // 核权仍走原通道，旁路观察不返回许可。相似进度、错误终态或同帧补发均不放行。
  assert.equal(writes.filter(row=>row.eligible).length,2)
  for(const change of [{bytes:55},{frames:2},{review:'denied'},{review:'reviewed'},{settled:'unknown'},{extra:true}])
    assert.throws(()=>channel.terminal({...terminal,...change}),/DRIFT_TERMINAL/)
  assert.equal(channel.terminal(terminal).review.attemptId,candidate.opinion.attemptId)
  await assert.rejects(pass(candidate),/DRIFT_ALREADY_SENT/)
})

test('未认证原帧照交，否定、错号、额外字段或缺首帧均不得改动',async()=>{
  const bare=await trial(false)
  const auth={opinion:{attemptId:bare.candidate.opinion.attemptId,status:'authentication_required'}}
  assert.equal(await bare.pass(auth),auth)
  assert.deepEqual(bare.steps,['proposal'])
  await assert.rejects(bare.pass(bare.candidate))
  for(const change of [{attemptId:randomUUID()},{links:{}},{approval:true}]){
    const f=await trial()
    await assert.rejects(f.pass({opinion:{...f.candidate.opinion,...change}}))
    assert.equal(f.steps.includes('candidate'),false)
  }
  const f=await trial()
  f.candidate.opinion.empty=false
  assert.equal(await f.pass(f.candidate),f.candidate)
  assert.throws(()=>f.channel.terminal(f.terminal),/DRIFT_TERMINAL/)
  assert.equal(f.steps.includes('candidate'),false)
})

/** 使用本例独占新根、虚构双仓文本和空占位文件。只在本例内造换件、硬链接及误改反例。 */
function folder(t){
  const {root}=testArea(t,'org'),profile=join(root,'profile'),home=join(root,'商城研发')
  const front=join(home,'前端'),service=join(home,'服务'),database=join(profile,'bandi-p3-review.sqlite')
  for(const dir of [profile,home,front,service])mkdirSync(dir)
  const template=join(front,'导出模板.csv'),agreement=join(service,'字段约定.csv')
  writeFileSync(database,'占位',{flag:'wx'})
  writeFileSync(template,prior,{flag:'wx'})
  writeFileSync(agreement,'姓名,房间,电话\n',{flag:'wx'})
  const files=driftFiles({root,profile,database,paths:{template,agreement}})
  // 只模拟断点之前已经形成的本版原件，写测与提供用例的真实权限仍由实装驱动独立验证。
  writeFileSync(template,after)
  writeFileSync(join(front,'空房间号用例.csv'),'姓名,房间,电话\n小禾,,示例号码\n',{flag:'wx'})
  return {root,files,template,agreement}
}

test('仅等长一次写入原后端句柄，前端原有备注及物理身份不变',t=>{
  const {files,template,agreement}=folder(t)
  const first=statSync(agreement,{bigint:true})
  files.active()
  files.edit()
  files.check()
  assert.throws(()=>files.edit())
  const last=statSync(agreement,{bigint:true})
  assert.deepEqual([last.dev,last.ino,last.size],[first.dev,first.ino,first.size])
  assert.equal(readFileSync(agreement,'utf8'),'姓名,电话,房间\n')
  assert.equal(readFileSync(template,'utf8'),after)
})

for(const fault of ['首帧前','原件换名','增硬链接','前端变化','等长异文'])
  test('不确定即拒绝改动并保留现场 · '+fault,t=>{
    const {root,files,template,agreement}=folder(t)
    if(fault!=='首帧前')files.active()
    const link=join(root,'另一件.csv')
    if(fault==='增硬链接')linkSync(agreement,link)
    if(fault==='前端变化')writeFileSync(template,prior)
    if(fault==='等长异文')writeFileSync(agreement,'电话,房间,姓名\n')
    if(fault==='原件换名'){
      renameSync(agreement,link)
      writeFileSync(agreement,'姓名,房间,电话\n',{flag:'wx'})
    }
    const bytes=readFileSync(agreement)
    assert.throws(()=>files.edit())
    assert.ok(bytes.equals(readFileSync(agreement)))
  })

/** 脱敏归档样本独立声明题号目录内的六个交付时点，旧版通过或提交后改动均不得替代。 */
function sample(){
  const 审批=structuredClone(approved())
  审批.结果.已完成步骤=1
  const 截图=['首版退回意见','新版待补测','本版补测回执','复核未签收','旧依据失效','冷启仍失效'].map(s=>'双仓交付-'+s+'-1280.png')
  const 交付={宽度:1280,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:1,写入:1,命令启动:1,命令正常退出:1,
    用户备注保留:true,服务约定未变:false,用户修改保留:true,虚构用例单独新增:true,
    首版:{阶段:'已退回',测试项:1,原回执一致:true,独立复核:false,已提交:false},
    二版:{阶段:'旧依据失效',测试项:2,意见核对:['01'],复核尝试:1,复核回执:0,已提交:false,已验收:false,核对意见均失效:true},
    计量:{尝试:3,额度:3,已用:2,预留:1,占用:1,模拟事件:0},截图}
  const 变化={开发在途绑定:true,复核正文在途绑定:true,原肯定候选同源:true,首次交付前等长改动:1,正式回包转交:1,
    服务结果:'unknown',本机尝试待核实:1,同库冷启:1,冷启新增尝试:0,冷启新增投递:0,额外窗口:0}
  const 开发计量={状态:200,传输次数:1,请求字节:90,响应字节:144,耗时毫秒:340,实报Token:12,费用:null}
  return {来源:'本机 Codex 与已选第三方及 Antigravity',场景:'T09',操作:'脚本代点',开发计量,
    开发用量:12,进度次数:2,进度字节:112,响应字节:144,复核用量:[4,5,6],复核费用:null,审批,交付,变化}
}

test('实传完整而签收未知，禁止增加接收记录、释放占用、重发、遗留正文或改作真人人工',()=>{
  const report=sample(),check=data=>reviewDriftProof('w20-review-drift',data,meter=>assert.deepEqual(meter,report.开发计量))
  assert.equal(check(report),true)
  for(const change of [{操作:'本人'},{复核费用:0},{进度字节:145},{进度次数:4},{开发用量:13},{复核用量:[1,2]},{正文:'虚构'}])
    assert.throws(()=>check({...report,...change}),/REVIEW_DRIFT_PROOF/)
  for(const field of ['同库冷启','正式回包转交','冷启新增投递','原肯定候选同源','服务结果']){
    const data=sample()
    data.变化[field]=2
    assert.throws(()=>check(data),/REVIEW_DRIFT_PROOF/)
  }
  for(const area of ['计量','二版']){
    const data=sample()
    if(area==='计量')data.交付.计量.预留=0
    else data.交付.二版.复核回执=1
    assert.throws(()=>check(data),/REVIEW_DRIFT_PROOF/)
  }
})
