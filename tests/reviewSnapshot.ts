import assert from 'node:assert/strict'
import {appendFileSync,linkSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {executeLocal,prepareLocal} from '../desktop/authLocal'
import {directory} from '../desktop/projectIndex'
import {reviewSnapshot,verifySnapshot} from '../desktop/reviewSnapshot'
import {options,reviewRepo} from './reviewRepo'

const template='导出模板.csv',agreement='字段约定.csv',example='空房间号用例.csv'
const initial='姓名,电话,房间\n',contract='姓名,房间,电话\n',existing='用户备注,保持,原样\n'
const exampleText=contract+'小禾,,示例号码\n',changed={message:'SOURCE_CHANGED'},denied={message:'SCOPE_DENIED'}

/** 仅快照用例通过 AUTH 的固定列交换准备写后原件。共用夹具仍是写入前状态，不假定已有审批或复核。 */
async function fixture(t:TestContext) {
  const repo=reviewRepo(t)
  const target={home:repo.home,...repo.input.front}
  assert.equal(readFileSync(repo.file,'utf8'),initial+existing)
  assert.equal((await executeLocal(target,prepareLocal(target,'write'))).status,'succeeded')
  return repo
}

test('REVIEW-01 两仓只交接已核实的列调整和约定，第二版才读取新增用例，不混入已有工作区改动',options,async t=>{
  const {input,front,service,file,extra,run}=await fixture(t)
  writeFileSync(extra,exampleText,{flag:'wx'})
  writeFileSync(join(front,'.env'),'排除项',{flag:'wx'})
  const indexes=[front,service].map(root=>readFileSync(join(root,'.git','index')))
  const first=await reviewSnapshot(input,1)
  const second=await reviewSnapshot(input,2)
  assert.notEqual(first.stamp,second.stamp)
  assert.deepEqual(first.repos.map(repo=>repo.head),[front,service].map(root=>run(root,'rev-parse','HEAD').trim()))
  // 比对完整交接集合，防止额外正文、模板其他行、临时路径或未知工作区资料出现在可转交对象中。
  assert.deepEqual(first.repos.flatMap(repo=>repo.files.map(row=>[repo.name,row.path,row.kind,row.content])),[
    ['前端',template,'change','@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话'],
    ['服务',agreement,'reference','姓名,房间,电话']])
  const {content,kind,path}=second.repos[0].files[1]
  assert.deepEqual([path,kind,content],[example,'add',exampleText])
  assert.doesNotMatch(JSON.stringify([first,second]),/用户备注|原样|\.env|排除项|商城研发|bandi-review-snapshot/)
  assert.deepEqual(second.repos[1],first.repos[1])
  assert.deepEqual(second.repos[0].files[0],first.repos[0].files[0])
  // 持久化后重新核对时必须锁定原版。任何伪造的文件内容或版本都不能套用仍然相同的总印记。
  const stored=JSON.parse(JSON.stringify(second))
  verifySnapshot(input,stored)
  stored.repos[1].files[0].content='其他约定'
  assert.throws(()=>verifySnapshot(input,stored),changed)
  await assert.rejects(reviewSnapshot(input,2,first),changed)
  assert.equal(readFileSync(file,'utf8'),contract+existing)
  assert.deepEqual([front,service].map(root=>readFileSync(join(root,'.git','index'))),indexes)
})

test('REVIEW-01 未选用例是链接也不影响首版，新增项被忽略或已暂存不按未跟踪文件接收',options,async t=>{
  const {input,front,extra,run}=await fixture(t)
  const hidden=join(front,'.env')
  writeFileSync(hidden,exampleText,{flag:'wx'})
  linkSync(hidden,extra)
  const first=await reviewSnapshot(input,1)
  await assert.rejects(reviewSnapshot(input,2),changed)
  unlinkSync(extra)
  // 仅合成样本的真实忽略规则。固定内容正确不能抵消 Git 身份或跟踪状态错误。
  writeFileSync(extra,exampleText,{flag:'wx'})
  verifySnapshot(input,first)
  const ignore=join(front,'.gitignore')
  writeFileSync(ignore,example+'\n',{flag:'wx'})
  await assert.rejects(reviewSnapshot(input,2),changed)
  unlinkSync(ignore)
  run(front,'add','--',example)
  await assert.rejects(reviewSnapshot(input,2),changed)
})

test('REVIEW-01 同字节新文件单独换版，备注编辑、后端参考漂移和用例变化均阻止旧复核',options,async t=>{
  const {input,file,other,extra}=await fixture(t)
  writeFileSync(extra,exampleText,{flag:'wx'})
  let snapshot=await reviewSnapshot(input,2)
  for (const [index,path] of [file,extra,other].entries()) {
    const bytes=readFileSync(path)
    appendFileSync(path,'本轮后续编辑\n')
    assert.throws(()=>verifySnapshot(input,snapshot),changed)
    await assert.rejects(reviewSnapshot(input,2),changed)
    // 原件同名重建后可重新采集，但不能承接旧测试。逐文件比较以定位唯一受影响的输入。
    renameSync(path,path+'.旧')
    writeFileSync(path,bytes,{flag:'wx'})
    await assert.rejects(reviewSnapshot(input,2,snapshot),changed)
    const fresh=await reviewSnapshot(input,2)
    const prior=snapshot.repos.flatMap(repo=>repo.files)
    const touched=fresh.repos.flatMap(repo=>repo.files).filter((file,i)=>file.version!==prior[i].version)
    assert.deepEqual(touched.map(row=>row.path),[prior[index].path])
    assert.notEqual(fresh.stamp,snapshot.stamp)
    snapshot=fresh
  }
})

test('REVIEW-01 基线提交改变或暂存模板时旧证据失效，后端当前字节正确也不能掩盖错误基线',options,async t=>{
  const {input,service,other,front,run}=await fixture(t)
  const before=await reviewSnapshot(input,1)
  run(service,'commit','--allow-empty','-m','虚构约定版本变化')
  assert.throws(()=>verifySnapshot(input,before),changed)
  const next=await reviewSnapshot(input,1)
  assert.notEqual(before.repos[1].head,next.repos[1].head)
  assert.deepEqual(before.repos[0],next.repos[0])
  // 工作区恢复成合法约定后，提交及暂存版本仍指向错误表头。不能仅凭表面内容作出错误归属判断。
  writeFileSync(other,initial)
  run(service,'add','--',agreement)
  run(service,'commit','-m','虚构错误约定')
  writeFileSync(other,contract)
  await assert.rejects(reviewSnapshot(input,1),changed)
  run(service,'add','--',agreement)
  run(service,'commit','-m','恢复虚构约定')
  run(front,'add','--',template)
  await assert.rejects(reviewSnapshot(input,1),changed)
})

test('REVIEW-01 同名目录和同仓另一工作树不能顶替原绑定，缺少本机工具拒绝推断基线',options,async t=>{
  const {input,front,home,run}=await fixture(t)
  const first=await reviewSnapshot(input,1)
  await assert.rejects(reviewSnapshot({...input,git:''},1),{message:'SOURCE_UNSUPPORTED'})
  const moved=join(home,'移开的前端')
  renameSync(front,moved)
  // 只在本轮测试目录内创建关联树。即使分支起点和工作区字节相同，独立仓授权仍不能转给另一检出。
  run(moved,'worktree','add','-b','copy',front,'HEAD')
  writeFileSync(join(front,template),contract+existing)
  assert.throws(()=>verifySnapshot(input,first),changed)
  const replacement={...input,front:{...input.front,identity:directory(front).identity}}
  await assert.rejects(reviewSnapshot(replacement,1),denied)
})

test('REVIEW-01 异步读取期间撤权或修改另一仓原件时不返回半份快照',options,async t=>{
  const {input,other}=await fixture(t)
  let allowed=true
  const pending=reviewSnapshot({...input,verify:()=>{if (!allowed) throw Error('SCOPE_DENIED')}},1)
  allowed=false
  await assert.rejects(pending,denied)
  // 第一仓交给本机 Git 核对后编辑另一仓，不能让两个不同时点的版本被当作同一次交接。
  const second=reviewSnapshot(input,1)
  appendFileSync(other,'追加记录\n')
  await assert.rejects(second,changed)
})
