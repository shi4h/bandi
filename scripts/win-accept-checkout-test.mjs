import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {checkout} from './win-accept-checkout.mjs'

// 只构造参数形状，不创建工作台、样本目录、管道、窗口或库，不将反例当作 Git 实测。
const config={home:'offline',python:'offline',cli:'offline',node:'offline',repo:'offline',binary:'offline',
  scratch:join(tmpdir(),'bandi-questions-abcd2345')}

test('缺项、真实入口、额外配置或错误用途都要在打开管道前阻断',async()=>{
  const listen=()=>assert.fail('不得打开管道')
  for(const key of Object.keys(config)) {
    for(const value of [undefined,'其他入口']) {
      const runtime=JSON.stringify({...config,[key]:value})
      await assert.rejects(checkout({runtime,listen}),/仅限本批离线参数/)
    }
  }
  // 额外字段不得被悄悄忽略，解析错误也不能把原始运行参数带入失败信息。
  for(const runtime of [null,'{未公开字段',JSON.stringify({...config,extra:true})])
    await assert.rejects(checkout({runtime,listen}),/^Error: 检出验收仅限本批离线参数$/)
})

test('只以当批双仓参数启动一次，启动失败时关闭原管道且不重试',async()=>{
  const runtime=JSON.stringify(config),project='a'.repeat(48)+'.'+'b'.repeat(48)
  let launches=0,closed=0
  const listen=()=>({project,close(){closed++}})
  const launch=options=>{
    assert.deepEqual(options,{mode:'bench',channel:project,runtime})
    launches++
    throw Error('离线启动阻断')
  }
  await assert.rejects(checkout({runtime,listen,launch}),/离线启动阻断/)
  assert.equal(launches,1)
  assert.equal(closed,1)
})

test('不符的握手或额外指令不能进入文件操作，不回传任务也不在异常里输出握手',async()=>{
  for(const message of [{hello:'其他握手'},{hello:'本轮握手',begin:true}]) {
    let ended=false,closed=false,written=false
    const host={read:()=>message,write:()=>{written=true}}
    const listen=()=>({connected:host,nonce:'本轮握手',close(){closed=true}})
    // 仅以对象身份观察解绑顺序。无真实窗口，若尝试操作页面、文件或批准，预期断言将失败。
    const page={}
    const app={windows:()=>ended?[]:[page],on(){},off(){ended=true}}
    const launch=()=>({app,page})
    await assert.rejects(checkout({launch,listen,runtime:JSON.stringify(config)}),
      error=>error.code==='ERR_ASSERTION'&&!error.message.includes('握手'))
    assert.ok(ended&&closed&&!written)
  }
})
