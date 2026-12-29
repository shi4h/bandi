import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {copyFileSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {build} from 'esbuild'

const cwd=realpathSync.native(mkdtempSync(join(tmpdir(),'bandi-scene-rpc-')))
let projectTurn
after(()=>rmSync(cwd,{recursive:true,force:true}))
before(async()=>{
  // 适配器固定以 app-server 为首参数。让 Node 在隔离目录读取同名脚本，全程不查找本机客户端。
  copyFileSync(new URL('mock-codex.cjs',import.meta.url),join(cwd,'app-server'))
  const outfile=join(cwd,'adapter.cjs')
  await build({entryPoints:['desktop/providers/projectAgent.ts'],bundle:true,platform:'node',target:'node20',outfile})
  projectTurn=createRequire(import.meta.url)(outfile).projectTurn
})

for(const [scenario,title,answer,history] of [
  ['single','只有最终消息能给出结论','[FAIL] 验证失败','[PASS] 预检通过'],
  ['missing','仅有过程消息时保留原文且结论为空','','[PASS] 预检通过'],
  ['duplicate','两个最终消息均留作历史','','[PASS] 预检通过\n\n[FAIL] 验证失败\n\n[PASS] 第二份结论']
]) {
  test('模拟 Codex RPC · '+title,async()=>{
    const frames=[]
    await projectTurn({cwd,client:{engine:'Codex',file:process.execPath,env:{PATH:'',SCENE:scenario}},
      permission:'read',mcp:false,prompt:'检查入口',signal:AbortSignal.timeout(8000),valid:()=>true,
      sessionReady:id=>assert.equal(id,'thread'),text:(body,previous='')=>frames.push([body,previous.trimEnd()])})
    assert.deepEqual(frames[0],['[PASS] 预检通过',''])
    assert.deepEqual(frames.at(-1),[answer,history])
  })
}
