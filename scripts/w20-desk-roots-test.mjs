import assert from 'node:assert/strict'
import {mkdirSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {testArea} from './win-test-area.mjs'
import {deskRoots} from './w20-desk-roots.mjs'
import {deskRootsProof,deskRootsShots} from './w20-desk-roots-proof.mjs'
import {deskRootsSample} from './w20-desk-roots-fixture.mjs'
import {checkBindings,rootsLedger,selectedRoots} from './w20-desk-roots-ledger.mjs'
import {checkVisible} from './w20-desk-roots-view.mjs'

/** 在内存中按两个独立项目生成绑定。目录名相同的替身不足以复用原登记，后续仍核对实体、版本及原号。 */
function example(expected){
  const projects=[{id:'乙',name:'零目录乙'},{id:'甲',name:'导出服务甲'}]
  const roots=expected.map(({name,stamp},i)=>({id:'原'+i,scope:'甲',alias:name,active:1,stamp,version:String(i+1).repeat(64)}))
  return {projects,roots}
}

test('普通入口拒绝专用选框、预检、任意输出和复用原工作区，均在请求启动前退出',async()=>{
  let calls=0
  const launch=()=>{calls++;throw Error('不得启动')}
  for(const mode of ['desk-roots','roots','desk-order','desk','desk-inbox']){
    for(const stage of ['stage','installed']){
      await assert.rejects(deskRoots({mode,launch,stage,output:'无效虚构目标'}),error=>
        error.message==='DESK_ROOTS_ENTRY'&&!error.stack.includes('无效虚构目标'))
    }
  }
  assert.equal(calls,0)
})

test('本批真实空目录原件冷启核查，换号、换项目、同名替身及越界扩张都拒绝',t=>{
  const {root}=testArea(t,'org')
  for(const name of ['前端','服务'])mkdirSync(join(root,name))
  const expected=selectedRoots(root),first=checkBindings(example(expected),expected)
  assert.deepEqual(checkBindings(example(expected),expected,first),first)
  // 复查时必须还是两个原位置，换版本、错绑或另行添加未选择的工作树均应停下。
  for(const change of [x=>x.projects.reverse(),x=>x.projects[0].id='甲',x=>x.roots[1].scope='乙',
    x=>x.roots[0].id='其他',x=>x.roots[0].stamp=x.roots[1].stamp,x=>x.roots[0].version='3'.repeat(64),
    x=>x.roots[1].alias='复核',x=>x.roots[0].active=0,x=>x.roots.pop(),x=>x.roots.push({...x.roots[1],alias:'小程序'})]){
    const next=example(expected)
    change(next)
    assert.throws(()=>checkBindings(next,expected,first))
  }
  // 只改动本例独占目录，不创建样本外的任何文件。换回相同名字后原标记仍不应匹配。
  renameSync(join(root,'服务'),join(root,'服务原件'))
  mkdirSync(join(root,'服务'))
  assert.throws(()=>checkBindings(first,selectedRoots(root),first))
})

/** 以纯内存替身执行与 Playwright 相同的可序列化函数。仅承认只读事务与本组固定查询，无 SQLite 库、应用或外部原件。 */
function readLocal(block,wrong=false){
  const profile='虚构工作区',database=join(profile,'bandi-p3-review.sqlite')
  let closed=false,opened=false
  class Fixture{
    /** 只验证本例参数，不实际打开任何文件。 */
    constructor(file,options){
      assert.ok(file===database&&options.readOnly===true)
      opened=true
    }
    /** 仅允许开始一次只读快照，不接收迁移或更新命令。 */
    exec(sql){assert.equal(sql,'BEGIN')}
    /** 用固定查询识别本轮拒绝位置，未知 SQL 直接失败，不能回退到通用数据源。 */
    prepare(sql){
      if(sql==='PRAGMA application_id')return {get:()=>({application_id:0x42445233})}
      if(sql==='PRAGMA user_version')return {get:()=>({user_version:1})}
      if(sql.startsWith('SELECT 1 FROM '))return {get:()=>sql==='SELECT 1 FROM '+block+' LIMIT 1'?{}:undefined}
      if(sql.startsWith('SELECT capacity '))return {get:()=>({capacity:Number(block==='名额')})}
      assert.ok(sql.includes('FROM org_scopes')||sql.includes('FROM org_resources'))
      return {all:()=>[]}
    }
    /** 失败也须结束当次读取。 */
    close(){closed=true}
  }
  const process={getBuiltinModule:key=>key==='node:path'?{join}:{DatabaseSync:Fixture}}
  const read=runInNewContext('('+rootsLedger.toString()+')',{process})
  try{return read({app:{isPackaged:true,getPath:()=>wrong?'其他窗口':profile}},{profile,database})}
  finally{assert.ok(opened===!wrong&&closed===opened)}
}

test('空白原窗核准后才允许访问，授权、任务、预留、尝试、问答和名额不能被空计量掩盖',()=>{
  const view=readLocal()
  assert.ok(!view.projects.length&&!view.roots.length)
  assert.throws(()=>readLocal('',true),/DESK_ROOTS_SCOPE/)
  for(const name of ['org_grants','org_rules','auth_actions','review_tasks','lead_tasks','plan_drafts','organization_answers',
    'queue_calls','queue_budgets','queue_attempts','queue_items','attempts','task_runs'])
    assert.throws(()=>readLocal(name),/DESK_ROOTS_ACTIVITY/)
  assert.throws(()=>readLocal('名额'),/DESK_ROOTS_CAPACITY/)
})

test('只允许受遮罩的本批固定根，拒绝第二个绝对位置、题号、账号或配置标识',()=>{
  const root='Z:\\虚构\\bandi-org-ABCDEF'
  checkVisible(root+'\\商城研发\\前端 FILE>echo kept-after',root)
  for(const value of ['Y:\\其他虚构位置','\\\\虚构共享\\项','W17-'+'0'.repeat(16),'api_key','bandi-org-abc123','userId','sessionId'])
    assert.throws(()=>checkVisible(root+' '+value,root))
})

test('五张脱敏图与原证据一一对应，禁止改用其他入口、冒认真人、模拟回报或返工补图',()=>{
  const data={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:deskRootsSample}
  assert.equal(deskRootsProof('desk-roots',data),true)
  assert.deepEqual(deskRootsSample.截图,deskRootsShots['desk-roots'].split(' ').map(s=>s+'.png'))
  assert.throws(()=>deskRootsProof('roots',data))
  for(const edit of [{操作:'本人输入'},{来源:'本机模拟'},{主窗新增:1},{实传:[]}])
    assert.throws(()=>deskRootsProof('desk-roots',{...data,...edit}))
  // 原窗回放、同名来源、终端位置和冷启绑定任一缺失都不得按“目录可见”签收。
  for(const edit of [{原生角色:'roots'},{有Git:false},{双仓绑定:1},{系统选父目录:0},{手选目录:['前端','小程序']},
    {目录授权:1},{任务:1},{操作申请:1},{已用:1},{验证:1},{尝试:1},{外发:1},{预留:1},{原库重开:false},
    {原绑定一致:false},{原件一致:false},{同名来源:1},{重开回查同名来源:1},{跨范围拒绝回放:1},
    {原终端位置不变:false},{手动终端退出码:1},{截图:deskRootsSample.截图.toReversed()},{路径:'虚构路径'}])
    assert.throws(()=>deskRootsProof('desk-roots',{...data,结果:{...deskRootsSample,...edit}}))
})

test('仅第八候选的一库两启和五张固定图能在本轮独占临时归档复算',async t=>{
  const {fixture,image}=await import('./w20-archive-fixtures.mjs')
  const {validate,groups}=await import('./w20-archive.mjs')
  const {result,run,prepare}=fixture(t,'r8'),{profiles,starts,...proof}=result.原件
  const data={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:structuredClone(deskRootsSample)}
  const report={...result,场景:'desk-roots',实际外发模式:false,结果:data}
  assert.deepEqual(JSON.parse(validate(report,proof)),report)
  assert.deepEqual(groups('',report,true),[{folder:'shots',names:data.结果.截图}])
  // 测试全部使用虚构登记和空白图。真实安装摘要、实测目录及用户工作区都不参与。
  for(const change of [{profiles:2},{starts:1},{安装:{产品:'Bandi W20 Candidate 7'}}])
    assert.throws(()=>validate({...report,原件:{...report.原件,...change}},proof))
  assert.throws(()=>validate({...report,实际外发模式:true},proof))
  const folder=join(prepare('test_001',report),'shots')
  mkdirSync(folder)
  for(const [i,width] of [1440,1280,1280,1024,1024].entries())
    writeFileSync(join(folder,data.结果.截图[i]),image(width),{flag:'wx'})
  assert.deepEqual(run(['--save-r8','test_001']),['test_001'])
  assert.throws(()=>run(['--save-r8','test_001']),/已存在/)
  assert.deepEqual(run(['--check-r8']),['test_001'])
})
