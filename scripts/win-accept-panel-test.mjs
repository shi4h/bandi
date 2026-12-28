import assert from 'node:assert/strict'
import child from 'node:child_process'
import {EventEmitter} from 'node:events'
import {syncBuiltinESMExports} from 'node:module'
import {PassThrough} from 'node:stream'
import {test} from 'node:test'
import {observePanel} from './win-accept-panel.mjs'

/** 只在本测试进程里用内存管道代替只读观察器。应答由各例指定，绝不启动真实桌面、PowerShell 或键盘。 */
async function fixture(t,answer){
  const fake=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),exitCode:null})
  const phases=[]
  let stopped=0,panel
  // 沿用安装反例的内置模块替换法。测试结束时只回收自己的内存流，不读取或改变真实系统设置。
  fake.kill=()=>{stopped++;fake.exitCode=0;fake.stdout.end()}
  fake.stdin.on('data',data=>{
    assert.match(data.toString(),/^(before|during|after)\n$/)
    const phase=data.toString().trim()
    phases.push(phase)
    const response=answer(phase,phases.length)
    if(response===null)fake.stdout.end()
    else fake.stdout.write(response+'\n')
  })
  const prior=child.spawn,system=process.env.SystemRoot
  t.after(()=>{
    panel?.dispose()
    assert.equal(stopped,1)
  })
  try{
    // 非 Windows 的离线测试也只使用虚构根。驱动不得向观察器传递引擎、用户认证或输入文本。
    if(!system)process.env.SystemRoot='virtual'
    child.spawn=(command,args,options)=>{
      assert.ok(command.endsWith('powershell.exe')&&args[3].endsWith('win-accept-panel.ps1'))
      assert.deepEqual(args.slice(0,3),['-NoProfile','-NonInteractive','-File'])
      assert.deepEqual(args.slice(4),['101','302'])
      assert.deepEqual(Object.keys(options.env).sort(),
        ['APPDATA','HOME','LOCALAPPDATA','PATH','SystemRoot','TEMP','TMP','USERPROFILE','WINDIR'])
      assert.ok(options.windowsHide)
      return fake
    }
    syncBuiltinESMExports()
    panel=await observePanel({evaluate:async()=>({hwnd:101,pid:302})})
    return {panel,phases}
  }finally{
    child.spawn=prior
    syncBuiltinESMExports()
    if(!system)delete process.env.SystemRoot
  }
}

test('原生观察按序取证，两次上屏和最终隐藏分别有读数，重复清理只退出一次',async t=>{
  const {panel,phases}=await fixture(t,()=>'1')
  await panel.begin()
  await panel.inspect()
  await panel.report()
  await assert.rejects(panel.finish(),/IME_PANEL/)
  await panel.report()
  const result=await panel.finish()
  const [first,last]=result.上屏采样序号
  assert.ok(first>2&&last>first&&last===result.可见采样)
  assert.deepEqual(phases,['before',...Array(last).fill('during'),'after'])
  panel.dispose()
  panel.dispose()
})

test('候选已在场时不进入预编辑测量',async t=>{
  await assert.rejects(fixture(t,()=>'0'),/IME_PANEL/)
})

test('任一在途采样中断后永不靠下一点补证，不能继续认领回报',async t=>{
  const {panel,phases}=await fixture(t,(_,index)=>index===3?'0':'1')
  await panel.begin()
  await assert.rejects(panel.inspect(),/IME_PANEL/)
  await assert.rejects(panel.report(),/IME_PANEL/)
  assert.equal(phases.length,3)
})

test('管道提前结束不能当作没有候选而通过',async t=>{
  const {panel}=await fixture(t,phase=>phase==='after'?null:'1')
  await panel.begin()
  await panel.inspect()
  await panel.report()
  await panel.report()
  await assert.rejects(panel.finish(),/IME_PANEL/)
})
