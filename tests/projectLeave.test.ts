import assert from 'node:assert/strict'
import {test} from 'node:test'
import type {AuthAnswer} from '../shared/auth'
import {projectLeave} from '../src/projectLeave'

test('同项目主动重选和延迟卸载只撤下原页面一次，新绑定有独立退出权',async()=>{
  let reply:(()=>void)|undefined
  const order:string[]=[]
  // 模拟请求在途时旧组件被撤下。只有收到首笔退出回执，才允许发出本人选择的新项目请求。
  const close=projectLeave('甲',async cmd=>{
    assert.equal(cmd.scopeId,'甲')
    order.push(cmd.op)
    return new Promise<AuthAnswer>(resolve=>{reply=()=>resolve({requestId:cmd.requestId})})
  })
  const pending=close()
  const next=pending.then(()=>order.push('进入甲'))
  assert.equal(close(),pending)
  assert.deepEqual(order,['leave'])
  reply!()
  await next
  // 新身份签发后，旧清理再次到达不再产生 IPC。新视图退出则必须另发，不受旧请求的缓存影响。
  await close()
  assert.deepEqual(order,['leave','进入甲'])
  const after=projectLeave('甲',async cmd=>{order.push(cmd.op);return {requestId:cmd.requestId}})
  await after()
  assert.deepEqual(order,['leave','进入甲','leave'])
})

test('失联、错号及异常内容均不能作为已退出的依据，旧页面再次清理不补发',async()=>{
  for(const kind of ['失联','错号','异常','多余内容']){
    let count=0
    const close=projectLeave('乙',async({requestId})=>{
      count++
      if(kind==='失联')throw Error('OFFLINE')
      if(kind==='错号')return {requestId:'其他请求'}
      if(kind==='多余内容')return {requestId,desk:{} as NonNullable<AuthAnswer['desk']>}
      return {requestId,error:'OUTCOME_UNKNOWN'}
    })
    // 失败后只能人工返回重新核对，不能让迟到的组件清理覆盖旧错误。
    await assert.rejects(close())
    await assert.rejects(close())
    assert.equal(count,1)
  }
})

test('原项目已经失权时不重复撤销，不获得任何业务回执',async()=>{
  const leave=projectLeave('甲',async({requestId})=>({requestId,error:'SCOPE_DENIED'}))
  assert.equal(await leave(),undefined)
})
