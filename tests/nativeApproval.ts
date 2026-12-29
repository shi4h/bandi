import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {directory} from '../desktop/projectIndex'
import type {AgentRun} from '../desktop/providers/projectAgent'
import {NativeApproval} from '../desktop/providers/nativeApproval'
import {releaseGitSample} from './reviewRepo'

const file='item/fileChange/requestApproval',command='item/commandExecution/requestApproval'
const fields={itemId:'本步',turnId:'当轮'}
const changes=[{path:'light.mjs',kind:{type:'update',move_path:null},diff:'@@ -1 +1 @@\n-旧\n+新\n'}]
const item={id:fields.itemId,changes}
const denied={decision:'decline'}

/** 新建本例唯一原件，审批回调只记录完整预览和操作次数，返回离线决定。绝不执行真实命令或访问业务库。 */
function prepare(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),cwd=mkdtempSync(join(parent,'native-decide-'))
  const origin=directory(cwd),path=join(cwd,'light.mjs')
  writeFileSync(path,'旧\n',{flag:'wx'})
  t.after(()=>{
    assert.equal(dirname(cwd),parent)
    assert.equal(directory(cwd).identity,origin.identity)
    releaseGitSample(cwd)
  })
  let calls=0
  const run:Pick<AgentRun,'cwd'|'permission'|'valid'|'ask'>={cwd,permission:'ask',
    valid:()=>true,ask:async()=>{calls++;return '允许一次'}}
  return {run,calls:()=>calls,approval:new NativeApproval(run),path}
}

test('文件审批只领取一次并核对同版完成回执，不能把一次许可用于命令',async t=>{
  const {approval,run,calls}=prepare(t)
  const step=approval.observe(item,false)
  assert.equal(step.title,'修改 light.mjs')
  assert.equal(step.detail,changes[0].diff)
  const decision=approval.decide(file,fields,'当轮')
  // 等待中的双击和响应后的重用必须都不能再调用本人审批。
  assert.deepEqual(await approval.decide(file,fields,'当轮'),denied)
  assert.deepEqual(await decision,{decision:'accept'})
  assert.deepEqual(await approval.decide(command,{...fields,cwd:run.cwd,command:'本地检查'},'当轮'),denied)
  assert.equal(calls(),1)
  assert.throws(()=>approval.verify(),/未核实/)
  assert.equal(approval.observe({...item,status:'completed'},true).state,'done')
  approval.verify()
})

test('发出允许到签收工具结果之间的补丁掉包不能记成功',async t=>{
  const {approval}=prepare(t)
  approval.observe(item,false)
  assert.deepEqual(await approval.decide(file,fields,'当轮'),{decision:'accept'})
  const newer={...item,status:'completed',changes:[{...changes[0],diff:'@@ -1 +1 @@\n-旧\n+其他\n'}]}
  // 仍是同一个工具号，不能把另一份同名文件补丁记成用户看到的变更。
  assert.equal(approval.observe(newer,true).state,'pending')
  assert.throws(()=>approval.verify(),/未核实/)
})

test('受限开发对象丢失原取证器时不得回退为普通文件和命令审批',async t=>{
  const {run,calls}=prepare(t)
  const copy=new NativeApproval({...run,patchOnly:true})
  copy.observe(item,false)
  assert.deepEqual(await copy.decide(file,fields,'当轮'),denied)
  assert.deepEqual(await copy.decide(command,{...fields,itemId:'其他',cwd:run.cwd,command:'本地检查'},'当轮'),denied)
  assert.equal(calls(),0)
})

for(const cause of ['原件','权限','差异','拒绝'])test('等待本人决定时发生'+cause+'变化，不放行旧许可',async t=>{
  const {approval,run,path}=prepare(t)
  approval.observe(item,false)
  run.ask=async request=>{
    assert.equal(request.detail,'修改 light.mjs\n'+changes[0].diff)
    if(cause==='原件')writeFileSync(path,'他\n')
    if(cause==='权限')run.valid=()=>false
    // 接到新版预览后，即使再收到原版也没有旧批准权。
    if(cause==='差异'){
      approval.observe({...item,changes:[{...changes[0],diff:'@@ -1 +1 @@\n-旧\n+异\n'}]},false)
      approval.observe(item,false)
    }
    return cause==='拒绝'?'拒绝':'允许一次'
  }
  assert.deepEqual(await approval.decide(file,fields,'当轮'),denied)
  assert.deepEqual(await approval.decide(file,fields,'当轮'),denied)
})

test('越界、过期回合、缺件、网络和永久授权在本人确认前拒绝',async t=>{
  const {approval,calls,run}=prepare(t)
  assert.deepEqual(await approval.decide(file,fields,'旧轮'),denied)
  assert.deepEqual(await approval.decide(file,fields,'当轮'),denied)
  const base={...fields,itemId:'另一操作',cwd:run.cwd,command:'本地检查'}
  for(const [index,extra] of [{cwd:'其他'},{grantRoot:'根'},{additionalPermissions:{}},{networkApprovalContext:{}},
    {command:''},{command:'输入\u202e伪装'}].entries()){
    assert.deepEqual(await approval.decide(command,{...base,itemId:String(index),...extra},'当轮'),denied)
  }
  assert.equal(calls(),0)
  run.permission='read'
  assert.deepEqual(await approval.decide(command,base,'当轮'),denied)
  assert.equal(calls(),0)
  run.permission='ask'
  assert.deepEqual(await approval.decide(command,base,'当轮'),{decision:'accept'})
  assert.equal(calls(),1)
})
