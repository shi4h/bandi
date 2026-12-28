import assert from 'node:assert/strict'
import {linkSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {drift} from './win-accept-drift.mjs'
import {testArea} from './win-test-area.mjs'

/** 为每例独立创建占位件。替身在窗口启动前终止，不能接触用户配置、实际命名管道或已装程序。 */
function scope(t) {
  const {root}=testArea(t,'screen')
  const home=join(root,'bandi-drift-abcd1234'),scratch=join(root,'bandi-questions-abcd1234')
  const config=join(home,'.codex','config.toml')
  mkdirSync(join(home,'.codex'),{recursive:true})
  mkdirSync(scratch)
  writeFileSync(config,'本轮虚构占位件',{flag:'wx'})
  const seen={listen:0,launch:0,close:0}
  const pipe={project:'本机替身',close:()=>seen.close++}
  const input={scenario:'drift'}
  // 只修改本测试进程的私有启动项。即使检查失败也不把占位目录留给下一例。
  process.env.BANDI_CODEX_RUNTIME=JSON.stringify({home,scratch})
  t.after(()=>{delete process.env.BANDI_CODEX_RUNTIME})
  async function launch(options) {
    seen.launch++
    assert.ok(options.runtime===process.env.BANDI_CODEX_RUNTIME)
    assert.equal(options.mode,'bench')
    assert.equal(options.channel,pipe.project)
    throw Error('NO_WINDOW')
  }
  const run=()=>drift({input,listen:async()=>{seen.listen++;return pipe},launch})
  return {run,input,root,home,config,seen}
}

test('仅专用场景可进入验收，附带其他操作一律不监听',async t=>{
  const item=scope(t)
  item.input.verify=true
  await assert.rejects(item.run,{code:'ERR_ASSERTION'})
  assert.deepEqual(item.seen,{listen:0,launch:0,close:0})
})

test('用户目录和原生工作目录不得复用',async t=>{
  const item=scope(t)
  process.env.BANDI_CODEX_RUNTIME=JSON.stringify({home:item.home,scratch:item.home})
  await assert.rejects(item.run,{code:'ERR_ASSERTION'})
  assert.equal(item.seen.listen,0)
})

test('同一占位件出现额外硬链时不得进入安装入口',async t=>{
  const item=scope(t)
  linkSync(item.config,join(item.root,'虚构副本'))
  await assert.rejects(item.run,{code:'ERR_ASSERTION'})
  assert.equal(item.seen.listen,0)
})

test('目录和用途均通过才允许一次启动，失败立即收回专属连接',async t=>{
  const item=scope(t)
  await assert.rejects(item.run,/^Error: NO_WINDOW$/)
  assert.deepEqual(item.seen,{listen:1,launch:1,close:1})
})
