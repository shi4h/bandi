import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {copyFileSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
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
  copyFileSync(new URL('mock-approval.cjs',import.meta.url),join(cwd,'acp'))
  // Gemini 以 --acp 开头，不能让 Node 把客户端参数误认为运行时参数。
  if(process.platform!=='win32')writeFileSync(join(cwd,'gemini'),'#!/bin/sh\nexec "$NODE" "$MOCK" "$@"\n',{mode:0o700})
  const outfile=join(cwd,'adapter.cjs')
  await build({entryPoints:['desktop/providers/projectAgent.ts'],bundle:true,platform:'node',target:'node20',outfile})
  projectTurn=createRequire(import.meta.url)(outfile).projectTurn
})

/** 运行 requests（模拟原生审批数组），permission（string）指定权限；返回宿主可复用范围及客户端实际收到的决定。 */
async function approvals(requests,permission='ask',tools=false) {
  const checks=[]
  let reply=''
  await projectTurn({cwd,client:{engine:'Codex',file:process.execPath,env:{PATH:'',FILE_REQUESTS:JSON.stringify(requests)}},
    permission,mcp:false,prompt:'调整界面',signal:AbortSignal.timeout(8000),valid:()=>true,sessionReady:()=>{},step:()=>{},
    ask:async(request,checkFiles,_command,checkTool)=>{
      const eligible=(tools?checkTool:checkFiles)?.()??false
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

test('模拟 Codex RPC · 任务授权仅适用当前原生工具，不放行已结束、缺失、类型不符或附加权限的申请',async()=>{
  const command='node -e 测试夹具'
  const call={method:'item/commandExecution/requestApproval',item:{type:'commandExecution',command},params:{command}}
  const file={changes:[{path:'login.ts',kind:{type:'update'},diff:'@@'}]}
  const {checks,decisions}=await approvals([call,file,{...call,done:true},{...call,missing:true},{...call,item:{type:'fileChange'}},
    {...call,params:{command,kind:'writeStdin'}},{...call,params:{command,kind:'humanCommand'}},
    {...call,params:{command,environmentId:'other'}},{...call,params:{command,availableDecisions:['acceptForSession','decline']}},
    {...call,params:{command,networkApprovalContext:{}}},{...file,params:{additionalPermissions:{}}},{...file,params:{grantRoot:cwd}}], 'ask',true)
  assert.deepEqual(checks,[true,true,...Array(8).fill(false)])
  assert.deepEqual(decisions,['accept','accept',...Array(10).fill('decline')])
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
    await projectTurn({cwd,client:{engine:'Codex',file:process.execPath,env:{PATH:'',SCENE:scenario}},
      permission:'read',mcp:false,prompt:'检查入口',signal:AbortSignal.timeout(8000),valid:()=>true,
      sessionReady:id=>assert.equal(id,'thread'),text:(body,previous='')=>frames.push([body,previous.trimEnd()])})
    assert.deepEqual(frames[0],['[PASS] 预检通过',''])
    assert.deepEqual(frames.at(-1),[answer,history])
  })
}

test('模拟 Codex RPC · 协作只显示公开交接和成员回执，凭据在截断前遮盖',async()=>{
  const steps=[]
  await projectTurn({cwd,client:{engine:'Codex',file:process.execPath,env:{PATH:'',SCENE:'collaboration'}},
    permission:'read',mcp:false,prompt:'检查入口',signal:AbortSignal.timeout(8000),valid:()=>true,
    sessionReady:()=>{},text:()=>{},step:step=>steps.push(step)})
  const item=steps.find(step=>step.id==='handoff')
  assert.match(item.detail,/检查登录入口/)
  assert.match(item.detail,/已核对登录页/)
  assert.doesNotMatch(item.detail,/非展示字段|示例内容/)
})


/** 回送模拟客户端实际收到的启动策略和本轮参数，不连接用户客户端。 */
async function policyTurn(permission,session,scenario='ok') {
  let reply=''
  await projectTurn({cwd,client:{engine:'Codex',file:process.execPath,env:{PATH:'',POLICY_SCENE:scenario}},
    session,permission,mcp:false,prompt:'测试权限',signal:AbortSignal.timeout(8000),valid:()=>true,sessionReady:()=>{},
    step:()=>{},ask:()=>assert.fail('不应出现审批'),text:body=>{reply=body}})
  return JSON.parse(reply)
}

for(const session of [undefined,'thread'])test('Codex 原生权限 · '+(session?'恢复':'新建')+'线程和回合策略一致',async()=>{
  for(const [mode,policy,sandbox,type,reviewer] of [
    ['ask','on-request','read-only','readOnly','user'],['read','never','read-only','readOnly','user'],
    ['edit','on-request','workspace-write','workspaceWrite','user'],['auto','on-request','workspace-write','workspaceWrite','auto_review'],
    ['full','never','danger-full-access','dangerFullAccess',undefined],['own',undefined,undefined,undefined,undefined]
  ]) {
    const [open,turn]=await policyTurn(mode,session)
    assert.equal(open.threadId,session)
    assert.equal(open.sandbox,sandbox)
    assert.equal(turn.sandboxPolicy?.type,type)
    if(type==='workspaceWrite')assert.deepEqual(turn.sandboxPolicy,{type,writableRoots:[cwd],networkAccess:false})
    for(const params of [open,turn]) {
      assert.equal(params.approvalPolicy,policy)
      assert.equal(params.approvalsReviewer,reviewer)
    }
  }
})

test('Codex 原生权限 · 客户端未应用自动审核时不静默扩大权限',async()=>{
  await assert.rejects(policyTurn('auto',undefined,'wrong'),/未启用自动审核.*项目设置/)
})

/** 在模拟 ACP 进程里检查启动档位和真实回传选项，不运行智能体。 */
async function acpPolicy(engine,permission,permanentOnly=false) {
  const asks=[],gemini=engine==='Gemini'
  const env={PATH:'',NODE:process.execPath,MOCK:join(cwd,'acp'),PERMANENT_ONLY:permanentOnly?'1':''}
  let reply=''
  await projectTurn({cwd,client:{engine,file:gemini?join(cwd,'gemini'):process.execPath,env,version:'1'},
    permission,prompt:'测试',signal:AbortSignal.timeout(8000),valid:()=>true,sessionReady:()=>{},step:()=>{},
    ask:async(_request,_files,_commands,tool)=>{asks.push(!!tool?.());return '拒绝'},text:body=>{reply=body}})
  return {...JSON.parse(reply),asks}
}

for(const permission of ['read','ask','edit','auto','own','full'])test('ACP 工具决定 · '+permission+' 不代答问题或写入永久许可',async()=>{
  const {sandbox,decisions,asks}=await acpPolicy('Antigravity',permission)
  assert.equal(sandbox,!['full','own'].includes(permission))
  assert.deepEqual(decisions,permission==='full'?['once','deny']:['deny','deny'])
  assert.deepEqual(asks,permission==='read'?[]:permission==='full'?[false]:[true,false])
  if(process.platform!=='win32') {
    const gemini=await acpPolicy('Gemini',permission)
    assert.equal(gemini.mode,({read:'plan',auto:'auto_edit',own:null,ask:'default',edit:'default',full:'default'})[permission])
    assert.deepEqual(gemini.decisions,decisions)
    assert.deepEqual(gemini.asks,asks)
  }
})

test('ACP 只给永久选项时，完全访问也不写入永久许可',async()=>{
  const {decisions,asks}=await acpPolicy('Antigravity','full',true)
  assert.deepEqual(decisions,['deny','deny'])
  assert.deepEqual(asks,[])
})
