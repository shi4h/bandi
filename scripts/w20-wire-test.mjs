import assert from 'node:assert/strict'
import {test} from 'node:test'
import {onWire} from './w20-wire.mjs'

/** 只合成两个回合的时点和数字计量，按收件倒序安排。此处不启用任何宿主或客户端。 */
function sample(){
  const charges=Array.from({length:8},()=>({用途:'verify'}))
  charges.push({用途:'ask',请求字节:405,响应字节:721,耗时毫秒:1000},{用途:'ask',请求字节:404,响应字节:722,耗时毫秒:2060})
  const ticks=[[160,1500,2200,404,722],[250,1100,1220,405,721]]
  return {recorded:800,times:[[100,1300],[110,2300]],charges,
    rows:ticks.map(row=>row.map((value,i)=>BigInt(i<3?value*1e6:value)))}
}

test('原生写完与末块到达同属两份计量，收件先后不影响判定',()=>{
  assert.deepEqual(onWire(sample()),{HTTP在途:true,登记时两题均未见首块:true,
    双路相对计时:[[640,700,1400,404,722],[550,300,420,405,721]]})
})

test('边界、首块到达、同毫秒以及半路结束分别保留',()=>{
  const input=sample()
  for(const [at,active,waiting] of [[250,false,false],[282,false,false],[283,true,true],[1150,true,false],[1220,false,false]]){
    const result=onWire({...input,recorded:at})
    assert.deepEqual([result.HTTP在途,result.登记时两题均未见首块],[active,waiting])
  }
})

test('错账、错回合、伪造时间和缺少一笔不能归档',()=>{
  for(const change of [
    s=>{s.rows[1][3]=404n},s=>{s.times[1][1]=1400},s=>{s.rows.pop()},s=>{s.rows[0][1]=5n},
    s=>{s.charges.pop()},s=>{s.charges[9].用途='verify'},s=>{s.charges[8].耗时毫秒=100}
  ]){
    const input=sample()
    change(input)
    assert.throws(()=>onWire(input))
  }
})
