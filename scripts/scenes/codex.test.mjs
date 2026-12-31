import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs,{copyFileSync,mkdtempSync,realpathSync,rmSync,symlinkSync} from 'node:fs'
import {createRequire,syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {build} from 'esbuild'

const cwd=realpathSync.native(mkdtempSync(join(tmpdir(),'bandi-scene-rpc-')))
const entry=join(cwd,'app-server')
let projectTurn
after(()=>rmSync(cwd,{recursive:true,force:true}))
before(async()=>{
  // 适配器固定以 app-server 为首参数。让 Node 在隔离目录读取同名脚本，全程不查找本机客户端。
  copyFileSync(new URL('mock-codex.cjs',import.meta.url),entry)
  const outfile=join(cwd,'adapter.cjs')
  await build({entryPoints:['desktop/providers/projectAgent.ts'],bundle:true,platform:'node',target:'node20',outfile})
  projectTurn=createRequire(import.meta.url)(outfile).projectTurn
})

/** 合成客户端只用当前 Node 和本例的 app-server，沿用本机客户端的启动前身份复验。 */
function client(env) {
  const file=process.execPath
  function identity(path) {
    const info=fs.lstatSync(path,{bigint:true})
    if(!info.isFile()||!info.ino||realpathSync.native(path)!==path)throw Error('CLIENT')
    return [path,info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')
  }
  const program=identity(file),script=identity(entry)
  function current() {
    try {return identity(file)===program&&identity(entry)===script}
    catch {return false}
  }
  return {engine:'Codex',file,version:process.versions.node,env:{PATH:'',...env},current}
}

/** 运行 requests（模拟原生审批数组），permission（string）指定权限；返回宿主可复用范围及客户端实际收到的决定。 */
async function approvals(requests,permission='ask') {
  const checks=[]
  let reply=''
  await projectTurn({cwd,client:client({FILE_REQUESTS:JSON.stringify(requests)}),
    permission,mcp:false,prompt:'调整界面',signal:AbortSignal.timeout(8000),valid:()=>true,sessionReady:()=>{},step:()=>{},
    ask:async(request,checkFiles)=>{
      const eligible=checkFiles?.()??false
      checks.push(eligible)
      return eligible?'允许一次':'拒绝'
    },text:body=>{reply=body}})
  return {checks,decisions:JSON.parse(reply)}
}

test('模拟 Codex RPC · 始终允许逐批复验新增、修改、移动、删除、越界、链接及额外权限',async()=>{
  const update={path:join(cwd,'src','入口.vue'),kind:{type:'update',move_path:null},diff:'@@'}
  const add={path:'src/login.ts',kind:{type:'add'},diff:'+'}
  const requests=[{changes:[update,add]},{changes:[],patch:[add]},
    {changes:[update],patch:[{...update,kind:{type:'delete'}}]},
    {changes:[{...update,kind:{type:'update',move_path:'other.ts'}}]},
    {changes:[update,{...add,path:'../outside'}]},
    {changes:[{...add,path:cwd+'-other/file'}]},
    {changes:[{...add,path:'.env'}]},
    {changes:[{...add,kind:{type:'unknown'}}]},
    {changes:[add],params:{additionalPermissions:{}}},
    {changes:[add],method:'item/commandExecution/requestApproval',params:{command:'echo ok'}},
    {changes:[add],params:{grantRoot:cwd}}]
  if(process.platform!=='win32') {
    symlinkSync(cwd,join(cwd,'linked'))
    requests.push({changes:[{...add,path:'linked/file.ts'}]})
  }
  const {checks,decisions}=await approvals(requests)
  assert.deepEqual(checks,[true,true,...Array(requests.length-3).fill(false)])
  assert.deepEqual(decisions,['accept','accept',...Array(requests.length-2).fill('decline')])
})

test('模拟 Codex RPC · 只读文件申请直接拒绝，不进入许可选择',async()=>{
  const result=await approvals([{changes:[{path:'entry.ts',kind:{type:'add'},diff:'+'}]}],'read')
  assert.deepEqual(result,{checks:[],decisions:['decline']})
})

for(const [scenario,title,answer,history] of [
  ['single','只有最终消息能给出结论','[FAIL] 验证失败','[PASS] 预检通过'],
  ['missing','仅有过程消息时保留原文且结论为空','','[PASS] 预检通过'],
  ['duplicate','两个最终消息均留作历史','','[PASS] 预检通过\n\n[FAIL] 验证失败\n\n[PASS] 第二份结论']
]) {
  test('模拟 Codex RPC · '+title,async()=>{
    const frames=[]
    await projectTurn({cwd,client:client({SCENE:scenario}),
      permission:'read',mcp:false,prompt:'检查入口',signal:AbortSignal.timeout(8000),valid:()=>true,
      sessionReady:id=>assert.equal(id,'thread'),text:(body,previous='')=>frames.push([body,previous.trimEnd()])})
    assert.deepEqual(frames[0],['[PASS] 预检通过',''])
    assert.deepEqual(frames.at(-1),[answer,history])
  })
}

test('模拟 Codex RPC · 协作只显示公开交接和成员回执，凭据在截断前遮盖',async()=>{
  const steps=[]
  await projectTurn({cwd,client:client({SCENE:'collaboration'}),
    permission:'read',mcp:false,prompt:'检查入口',signal:AbortSignal.timeout(8000),valid:()=>true,
    sessionReady:()=>{},text:()=>{},step:step=>steps.push(step)})
  const item=steps.find(step=>step.id==='handoff')
  assert.match(item.detail,/检查登录入口/)
  assert.match(item.detail,/已核对登录页/)
  assert.doesNotMatch(item.detail,/非展示字段|示例内容/)
})

test('模拟 Codex RPC · 检测后程序身份变化，启动前拒绝且不创建子进程',async t=>{
  const stat=fs.lstatSync
  let inspected=0
  // 沿用 authLocal 的同名程序变更夹具，只改变第二次读到的元数据。
  t.mock.method(fs,'lstatSync',(path,options)=>{
    const info=stat(path,options)
    if(path===process.execPath&&options?.bigint&&++inspected===2)info.ctimeNs+=1n
    return info
  })
  const spawn=t.mock.method(childProcess,'spawn',()=>assert.fail('身份变化后不应启动'))
  syncBuiltinESMExports()
  t.after(()=>{
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  await assert.rejects(projectTurn({cwd,client:client({SCENE:'single'}),permission:'read',mcp:false,
    prompt:'检查入口',signal:AbortSignal.timeout(8000),valid:()=>true,sessionReady:()=>{},text:()=>{}}),
    {code:'CLI_START',reason:'spawn'})
  assert.equal(spawn.mock.callCount(),0)
  assert.equal(inspected,2)
})
