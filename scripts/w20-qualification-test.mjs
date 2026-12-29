import assert from 'node:assert/strict'
import test from 'node:test'
import {deadlineSample} from './w20-qualification.mjs'

const limit={remaining:103000,elapsed:102900,ended:300000,expiresAt:300000}

// 原墙钟不准提前，单调钟最多提前 100 毫秒。任一不足必须单列，不得互相抵消。
test('个人核对撤下时按原边界固定两只钟，保留提前的方向与数值',()=>{
  const result=deadlineSample(limit)
  assert.deepEqual(result,{核对时剩余毫秒:103000,自然等待毫秒:102900,墙钟差毫秒:0,单调钟差毫秒:-100,
    墙钟符合:true,单调钟符合:true})
  assert.throws(()=>{result.墙钟符合=false})
  // 后取状态或一只钟向前跳不能把另一只钟未到改判为到期。
  const early=deadlineSample({...limit,ended:299999,elapsed:110000})
  assert.deepEqual([early.墙钟符合,early.单调钟符合,early.墙钟差毫秒],[false,true,-1])
  const short=deadlineSample({...limit,ended:300500,elapsed:102899})
  assert.deepEqual([short.墙钟符合,short.单调钟符合,short.单调钟差毫秒],[true,false,-101])
})

// 诊断附件无权承载原题、凭据或绝对时间。非法时钟也不能按零或上次读数补齐。
test('撤下旁证拒绝扩展、部分时点和越界时长，输出不携带原始时刻',()=>{
  for(const extra of [{题号:1},{elapsed:NaN},{ended:null},{expiresAt:0},{remaining:0},{elapsed:-1},{remaining:120001}]){
    assert.throws(()=>deadlineSample({...limit,...extra}))
  }
  const {ended,...partial}=limit
  assert.throws(()=>deadlineSample(partial))
  assert.ok(!JSON.stringify(deadlineSample(limit)).includes(String(ended)))
})
