import assert from 'node:assert/strict'
import {test} from 'node:test'
import {EventEmitter} from 'node:events'
import {installedEvidence,isInstalledSession,validateRegistration} from './win-installed.mjs'
import {watchMainWindow} from './win-window.mjs'
import {trialWindow} from './win-input.mjs'
import {countedGrant} from './win-trial-sessions.mjs'

/** 测试仅使用脱敏原件与内存合成状态。不得查询本机登记或以测试的名义安装 / 启动程序。 */
function sample() {
  const {report,manifest}=installedEvidence()
  const registration={product:'Bandi W19 Trial',version:'0.1.0',msiSha256:report.校验.msiSha256,
    productState:5,featureState:3,perUser:true,components:104}
  return {report,manifest,registration}
}

test('实装入口只允许本轮固定实窗原件及对应的当前用户本地功能',()=>{
  const {report,manifest,registration}=sample()
  assert.equal(report.校验.verified,104)
  assert.equal(manifest.files.length,104)
  assert.equal(report.清单摘要,'c66b785e8195ba143e81284cfee582843357fe0905787b2a7bcdcca7651ca5d9')
  assert.equal(validateRegistration(registration,report),true)
})

test('旧产品、未安装、缺组件、非本地功能、机器级及夹带字段均拒绝且不回显原文',()=>{
  const {report,registration}=sample()
  for(const change of [{product:'Bandi W19 Preview'},{version:'0.2.0'},{msiSha256:'0'.repeat(64)},
    // 两件产品版本号和文件数相同，旧版完整摘要也必须拒绝。
    {msiSha256:'a73ebe41a41a983457fa21484d6031a3309861ea2208d8d0024c64b4d4ef6c76'},
    {productState:-1},{productState:1},{featureState:1},{perUser:false},{perUser:1},{components:103},
    {components:'104'},{path:'C:/虚构路径'}]) {
    assert.throws(()=>validateRegistration({...registration,...change},report),{message:'当前用户实窗登记与原包不符'})
  }
})

test('在记录和状态中同时换成其他测试包，仍不能取得本轮实装许可',()=>{
  const {report,registration}=sample()
  const msiSha256='0'.repeat(64)
  report.校验.msiSha256=msiSha256
  assert.throws(()=>validateRegistration({...registration,msiSha256},report),/登记与原包不符/)
})

test('同批第二次启动前须重新检查原件，拒绝后既不签发也不计数',()=>{
  const counts={starts:0},events=[]
  // 用两个内存签发器模拟同库重开和下一场景另起新库，共用同一产品的计数器。
  const issue=()=>{events.push('签发');return '本轮许可'}
  const confirm=()=>{events.push('复核');throw Error('安装发生变化')}
  assert.equal(countedGrant(issue,counts,confirm),'本轮许可')
  assert.throws(()=>countedGrant(issue,counts,confirm),/安装发生变化/)
  assert.throws(()=>countedGrant(()=>assert.fail('不能启动新场景'),counts,confirm),/安装发生变化/)
  assert.deepEqual(events,['签发','复核','复核'])
  assert.equal(counts.starts,1)
  // 复核成功而原库拒签也不能增加成功次数。目录副本仍按自己的签发逻辑处理。
  assert.throws(()=>countedGrant(()=>{throw Error('原库变化')},counts,()=>true),/原库变化/)
  assert.equal(counts.starts,1)
  assert.equal(countedGrant(issue,counts),'本轮许可')
  assert.equal(counts.starts,2)
})

test('副本不能靠同名标记或参数冒充实装原件，单窗校验仍拒绝旧预载',async()=>{
  // 只在内存替身上执行页面断言。即使传入相同的版本和安装摘要，也不能放宽单窗约束。
  const api=()=>true
  const current={recoveryTrial:true,queueTrial:true,fileTrial:true,organization:api,onQueueChange:api,
    manualTerminal:api,onManualTerminal:api,checkout:api,onInboxChange:api}
  const page={installed:true,msiSha256:sample().registration.msiSha256,
    /** 把待核实的能力表绑定到本次断言，不启动真实渲染进程或读取桌面资料。 */
    async evaluate(check,value) {
      const previous=globalThis.window
      try {globalThis.window=this.api;return check(value)}
      finally {if(previous===undefined)delete globalThis.window;else globalThis.window=previous}
    }}
  page.api=current
  assert.equal(isInstalledSession(Object.freeze({...page})),false)
  await trialWindow(page)
  for(const extra of [{orgSecondary:false},{openOrgWindow:undefined},{openOrgWindow:api},{orgSecondary:false,openOrgWindow:api},
    {actionApproval:api},{organization:true},{onQueueChange:true}]){
    page.api={...current,...extra}
    await assert.rejects(trialWindow(page,true),/主窗的演练权限不符/)
  }
})

test('只认原主窗，瞬开即关及同一时间只有一扇的换窗仍须拒绝',()=>{
  const app=new EventEmitter(),page={},other={}
  app.windows=()=>[page]
  const monitor=watchMainWindow({app,page})
  assert.equal(monitor.check(),0)
  // 只验证最后一次窗口数会漏掉此处模拟的瞬时窗口，单窗入口也不能为自己声明豁免。
  app.emit('window',other)
  assert.throws(()=>monitor.check(),/额外窗口/)
  // 把额外页面作为参数传回也不得消除已经观察到的开窗事件。
  assert.throws(()=>monitor.check(other),/额外窗口/)
  monitor.end()
  assert.equal(app.listenerCount('window'),0)
  app.windows=()=>[other]
  assert.throws(()=>watchMainWindow({app,page}),/主窗/)
})
