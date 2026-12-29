import assert from 'node:assert/strict'
import test from 'node:test'
import {boundaryProof,during,run} from './w20-history-boundary.mjs'

/** 仿同一控制器只传三帧。错误注入只替换应答，不能靠改变驱动的预期使假回执通过。 */
function fixture(){
  const writes=[],calls=[]
  const frame={boundary:'roots-boundary',slot:'abcdef',ids:Array.from({length:11},(_,index)=>String(index+1))}
  const replies=[{boundary:'armed'},{boundary:'released',leases:6,breaks:0,positive:12,conflicts:8}]
  const control={write:value=>writes.push(value),read:async()=>replies.shift()}
  const select=async()=>{calls.push('一次手选');return {场景:'T01'}}
  return {writes,calls,frame,replies,check:action=>during(control,frame,action??select)}
}

/** 只合成边界子集。真实归档还须单独按根场景核实交付和图片，不能以本对象代替。 */
function data(){
  return {场景:'T01',原件一致:true,外部历史:{来源:'本批隔离实窗',模拟来源:['Mira','Orca','CLI'],
    启动已有文件:3,手选前随机记录:3,原件一致:6,隔离搜索路径无Orca入口:true,手选后项目:2,本地问答记录:0,
    实窗读取次数:null,实窗枚举次数:null,应用层观察:{主进程阳性:7,服务阳性:7,已选目录枚举阳性:true,
      已选文件打开阳性:true,外部读取尝试:0,外部枚举尝试:0,外部其他访问:0,两进程签收:true}},
    系统边界:{阶段:'手选项目期间',文件租约:6,只读打开正控:12,观察期租约中断:0,独占目录:4,
      列目录共享冲突正控:8,已解除:true,系统读取次数:null,系统枚举次数:null,覆盖启动阶段:false,覆盖元数据:false}}
}

test('验收只接受独立安装版，握手前未取得全部租约就不点选',async()=>{
  await assert.rejects(run({stage:'stage'}),/HISTORY_INSTALLED/)
  for(const reply of [null,{boundary:'released'},{boundary:'armed',missing:1}]){
    const f=fixture()
    f.replies[0]=reply
    await assert.rejects(f.check(),/HISTORY_UNARMED/)
    assert.deepEqual(f.calls,[])
  }
})

test('手选一次并先解除再返回，原业务失败仍触发释放通知',async()=>{
  const first=fixture()
  assert.deepEqual(await first.check(),{场景:'T01'})
  assert.deepEqual(first.writes,[first.frame,{boundary:'finished'}])
  assert.equal(first.calls.length,1)
  const failed=fixture()
  await assert.rejects(failed.check(async()=>{throw Error('FIXTURE')}),/FIXTURE/)
  assert.deepEqual(failed.writes,[failed.frame,{boundary:'finished'}])
})

test('发现租约冲突、缺正控、错帧或异常值不能靠界面业务成功替代',async()=>{
  for(const other of [{breaks:1},{positive:11},{leased:true},{leases:5},{conflicts:7},{conflicts:false},{boundary:'armed'}]){
    const f=fixture()
    Object.assign(f.replies[1],other)
    await assert.rejects(f.check(),/HISTORY_RELEASE/)
    assert.equal(f.calls.length,1)
  }
})

test('原始组、额外敏感字段、冒报全系统零访问与未确认的进程回执均不能通过',()=>{
  const group='roots-boundary',sample=data()
  const {系统边界,...original}=sample
  assert.deepEqual(boundaryProof(group,sample),original)
  assert.throws(()=>boundaryProof('roots',sample))
  // 原始组有六份同名虚构资料，仍缺本组的独立限制和租约，不能通过归档。
  assert.throws(()=>boundaryProof(group,original))
  for(const changed of [{系统读取次数:0},{系统枚举次数:0},{覆盖启动阶段:true},{覆盖元数据:true},{已解除:false},
    {阶段:'实装全程'},{记录号:'伪造'},{文件租约:0},{观察期租约中断:1},{列目录共享冲突正控:7}]){
    assert.throws(()=>boundaryProof(group,{...original,系统边界:{...系统边界,...changed}}))
  }
  // 进程签收缺失、改为零读取等情况不能由系统层租约补齐。
  const wrong=data()
  wrong.外部历史.应用层观察.两进程签收=false
  assert.throws(()=>boundaryProof(group,wrong))
})
