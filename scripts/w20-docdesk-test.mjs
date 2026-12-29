import assert from 'node:assert/strict'
import {test} from 'node:test'
import {docSessions} from './w20-docdesk.mjs'

/** 每轮只给驱动一对内存对象。记录控制器收到的选项及关闭顺序，不查路径、不触发选框、进程或模型。 */
function fixture({mode='docdesk-nogit',stage='installed'}={}){
  const events=[]
  const windows=[1,2].map(index=>({
    acceptance:'desktext',git:false,project:undefined,projectDelivery:false,database:'虚构同库',
    child:{exitCode:0,signalCode:null},app:{async close(){events.push(['退出',index])}}
  }))
  let index=0
  /** 只允许两次独立取窗，传来的参数原样保存，供测试核对没有申请项目渠道或复用首轮运行时。 */
  async function launch(options){
    assert.ok(index<windows.length)
    events.push(['启动',options])
    return windows[index++]
  }
  return {windows,events,...docSessions({mode,stage,launch,runtime:'虚构本轮'})}
}

test('快捷无 Git 只许实装或对应目录预演，未声明模式、交叉签发均拒绝',()=>{
  for(const [mode,stage] of [['docdesk-nogit','stage'],['docdesk-nogit-local','installed'],['docdesk-nogit-full','installed'],
    ['docdesk-nogit','other'],['docdesk-nogit-local','other'],[['docdesk-nogit'],'installed'],['constructor','installed']]){
    assert.throws(()=>fixture({mode,stage}))
  }
})

test('无 Git 两次均为普通工作区，首轮完成后才可空运行时冷启，不给项目机会或第三次启动',async()=>{
  for(const local of [false,true]){
    const options=local?{mode:'docdesk-nogit-local',stage:'stage'}:{}
    const run=fixture(options)
    assert.deepEqual([run.key,run.full,run.local,run.noGit],['docdesk-nogit',false,local,true])
    assert.throws(run.proof)
    assert.equal(await run.visit(async ui=>ui),run.windows[0])
    assert.throws(run.proof)
    assert.equal(await run.visit(async ui=>ui),run.windows[1])
    assert.deepEqual(run.proof(),{首启及重开无Git:true,原生角色:'desktext',双仓机会:0})
    await assert.rejects(run.visit(async()=>{}))
    assert.deepEqual(run.events,[['启动',{mode:'desk',runtime:'虚构本轮'}],['退出',1],
      ['启动',{mode:'desk',runtime:'{}'}],['退出',2]])
  }
})

test('首启或重开角色、明确布尔值、项目通道不符时不进入业务，关闭当窗且不得重试',async()=>{
  for(const index of [0,1]){
    for(const change of [{git:true},{git:0},{git:undefined},{acceptance:'desk'},{acceptance:undefined},
      {project:{}},{projectDelivery:true},{projectDelivery:0},{projectDelivery:undefined}]){
      const run=fixture()
      Object.assign(run.windows[index],change)
      if(index)await run.visit(async()=>{})
      let called=false
      await assert.rejects(run.visit(async()=>{called=true}))
      assert.equal(called,false)
      assert.deepEqual(run.events.at(-1),['退出',index+1])
      assert.throws(run.proof)
      await assert.rejects(run.visit(async()=>{}))
    }
  }
})

test('重开禁止换库或沿用未退出的主进程，交付中变权、异常退出也不得出证明',async()=>{
  for(const key of ['app','child','database']){
    const run=fixture()
    await run.visit(async()=>{})
    run.windows[1][key]=key==='database'?'其他库':run.windows[0][key]
    await assert.rejects(run.visit(async()=>{}))
    assert.throws(run.proof)
  }
  // 两种异常都发生在业务开始后，结束时必须重新核实本窗和退出状态。
  for(const change of [ui=>{ui.git=true},ui=>{ui.child.exitCode=1}]){
    const run=fixture()
    await run.visit(async()=>{})
    await assert.rejects(run.visit(change))
    assert.throws(run.proof)
  }
})

test('原快捷与完整报告字段保持不变，不追加无 Git 结论',async()=>{
  for(const mode of ['docdesk','docdesk-full','docdesk-local','docdesk-full-local']){
    const run=fixture({mode,stage:mode.endsWith('-local')?'stage':'installed'})
    for(const ui of run.windows)Object.assign(ui,{git:true,acceptance:'desk'})
    assert.equal(run.full,mode.startsWith('docdesk-full'))
    await run.visit(async()=>{})
    await run.visit(async()=>{})
    assert.deepEqual(run.proof(),{})
  }
})
