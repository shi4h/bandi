import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {testArea} from './win-test-area.mjs'
import {run} from './w20-denied.mjs'

/** 只在这个独立测试进程给运行器设置初始空根。所有程序和配置均为临时空占位，任何路径不得启动窗口。 */
function sample(t,mode){
  const {root}=testArea(t,'win-report')
  const output=join(root,'shots'),home=join(root,'bandi-drift-test_001'),scratch=join(root,'bandi-questions-test_001')
  for(const folder of [output,home,scratch,join(home,'.codex')])mkdirSync(folder)
  const cli=join(home,'fixture-cli')
  const bin=join(cli,'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin')
  mkdirSync(bin,{recursive:true})
  const binary=join(bin,'codex.exe')
  for(const file of [binary,join(home,'.codex','config.toml')])writeFileSync(file,'',{flag:'wx'})
  const runtime=JSON.stringify({home,scratch,cli,binary})
  // 测试完成后原目录会被释放。恢复临时位置，避免下一例尝试把已释放的上轮路径作为父目录。
  const {TEMP,TMP,TMPDIR}=process.env
  t.after(()=>{
    for(const [key,value] of Object.entries({TEMP,TMP,TMPDIR})){
      if(value===undefined)delete process.env[key]
      else process.env[key]=value
    }
  })
  // 进程内才使用占位变量，不能写入系统或取用本次测试之外的配置。
  Object.assign(process.env,{TEMP:root,TMP:root,TMPDIR:root,BANDI_CODEX_RUNTIME:runtime,
    BANDI_W20_CANDIDATE:'1',BANDI_WIN_ACCEPTANCE:'stage'})
  const received=[]
  const launch=async value=>{received.push(value);throw Error('到达测试替身')}
  return {params:{mode,runtime,output,launch},received,root}
}

for(const mode of ['qdenied','qversion']){
  test(mode+' 只接本轮运行时和空工作区，拒绝旧登记和陌生场景',async t=>{
    const {root,params,received}=sample(t,mode)
    await assert.rejects(run({...params,mode:'unknown'}))
    await assert.rejects(run({...params,runtime:'{}'}))
    assert.deepEqual(received,[])
    // 原始条件满足后也仅触达本地替身，不启动应用。已有登记时不许重试。
    await assert.rejects(run(params),/到达测试替身/)
    writeFileSync(join(root,'workspace-w20.json'),'{}',{flag:'wx'})
    await assert.rejects(run(params))
    assert.deepEqual(received,[{mode:'desk',runtime:params.runtime}])
  })
}

test('版本组不能借相邻目录的同名程序取得启动许可',async t=>{
  const {root,params,received}=sample(t,'qversion')
  const other=join(root,'codex.exe')
  writeFileSync(other,'',{flag:'wx'})
  const runtime=JSON.stringify({...JSON.parse(params.runtime),binary:other})
  process.env.BANDI_CODEX_RUNTIME=runtime
  await assert.rejects(run({...params,runtime}))
  assert.deepEqual(received,[])
})
