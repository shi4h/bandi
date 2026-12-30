import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {candidateDeliveryEvidence,captureDeliveryBaseline,collectDeliveryEvidence,reconcileDelivery,remainingDeliveryDiff} from '../desktop/deliveryEvidence'
import {prepareDelivery} from '../desktop/deliveryPreparation'
import {directory} from '../desktop/projectIndex'

/** 用 t（TestContext）托管本例唯一临时目录，返回绝对路径 string。 */
function workspace(t:TestContext) {
  const path=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-evidence-'))
  t.after(()=>rmSync(path,{recursive:true,force:true}))
  return path
}

/** 仅在测试生成的 dir（string）内执行 args（string[] 固定参数），返回保留换行的 Git 输出 string。 */
function git(dir:string,...args:string[]) {
  return execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd:dir,encoding:'utf8',
    env:{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0',
      GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'test@example.invalid'}})
}

/** 在 dir（隔离目录 string）创建独立样本仓，返回提交、取补丁、索引核查和写入样本入口。 */
function repository(dir:string) {
  mkdirSync(dir,{recursive:true})
  const run=(...args:string[])=>git(dir,...args)
  const write=(text:string,file='login.ts')=>writeFileSync(join(dir,file),text)
  /** 将 file（单一相对文件名 string）写入虚构仓库，所有样本使用相同标题，返回完整提交号。 */
  function commit(file='login.ts') {
    run('add',file)
    run('commit','-q','-m','核验登录','--',file)
    return run('rev-parse','HEAD').trim()
  }
  /** 获取带 prefix（可选相对目录 string）的任务补丁 string。 */
  function diff(prefix='') {
    return run('diff','--full-index','--src-prefix=a/'+prefix,'--dst-prefix=b/'+prefix,'--','login.ts')
  }
  /** 返回原索引内容及修改时间，用于验证对账没有触发索引刷新。 */
  function index() {
    const file=join(dir,'.git','index')
    return {stamp:statSync(file,{bigint:true}).mtimeNs,bytes:readFileSync(file)}
  }
  run('init','-q','--template=','-b','dev')
  write('base\n')
  const initial=commit()
  return {dir,initial,run,write,commit,diff,index,root:directory(dir)}
}

/** 用 t（TestContext）生成双仓，按一次宿主写入采集前后证据，返回可在重启后独立读取的样本。 */
async function paired(t:TestContext) {
  const root=directory(workspace(t))
  const client=repository(join(root.path,'client')),server=repository(join(root.path,'server'))
  const before=await captureDeliveryBaseline(root)
  assert.equal(before.repositories.length,2,before.reason)
  client.write('客户端登录\n')
  server.write('服务端验证码\n')
  const diff=client.diff('client/')+server.diff('server/')
  const evidence=await collectDeliveryEvidence(root,before,diff)
  assert.equal(evidence.repositories.length,2,evidence.reason)
  return {root,client,server,diff,evidence:JSON.parse(JSON.stringify(evidence)) as typeof evidence}
}

test('双仓对账 · 外部先交付一仓，重载只续余仓，再次编辑单列，跟踪引用不能证明推送',async t=>{
  const {root,client,server,diff,evidence}=await paired(t)
  const pending=await reconcileDelivery(root,evidence)
  assert.equal(pending.state,'pending',pending.reason)
  const first=client.commit()
  client.run('update-ref','refs/remotes/origin/dev',first)
  client.write('后续改动\n')
  server.write('其他任务\n','other.ts')
  server.run('add','other.ts')
  const indexes=[client.index(),server.index()]
  const partial=await reconcileDelivery(root,evidence)
  assert.equal(partial.state,'partial',partial.reason)
  assert.equal(partial.repositories[0].commit,first)
  assert.equal(partial.repositories[0].dirty,true)
  assert.deepEqual(partial.remaining,['server'])
  const rest=remainingDeliveryDiff(diff,partial.remaining)
  assert.equal(rest,server.diff('server/'))
  const patches=await prepareDelivery(root,rest,'dev')
  assert.deepEqual(patches.map(patch=>patch.repository),['server'])
  const next=await candidateDeliveryEvidence(root,patches)
  assert.equal(next.repositories.length,1,next.reason)
  assert.deepEqual([client.index(),server.index()],indexes)
  const second=server.commit()
  const merged={...evidence,repositories:[evidence.repositories[0],...next.repositories]}
  for(let i=0;i<2;i++) {
    const audit=await reconcileDelivery(root,merged)
    assert.equal(audit.state,'verified',audit.reason)
    assert.deepEqual(audit.repositories.map(row=>row.commit),[first,second])
    assert.deepEqual(audit.remaining,[])
    assert.equal(audit.push,'unknown')
    assert.ok(audit.checkedAt>0)
  }
  assert.equal(server.run('diff','--cached','--name-only'),'other.ts\n')
})

test('同名提交与 HEAD 移动不能代替路径和对象，历史中保留真实匹配提交号',async t=>{
  const repo=repository(workspace(t))
  const before=await captureDeliveryBaseline(repo.root)
  repo.write('预期内容\n')
  const evidence=await collectDeliveryEvidence(repo.root,before,repo.run('diff'))
  assert.equal(evidence.reason,undefined)
  repo.write('无关改动\n','x.ts')
  repo.commit('x.ts')
  const other=await reconcileDelivery(repo.root,evidence)
  assert.equal(other.state,'pending',other.reason)
  assert.equal(other.repositories[0].commit,undefined)
  const actual=repo.commit()
  repo.write('下一项任务\n','x.ts')
  repo.commit('x.ts')
  const found=await reconcileDelivery(repo.root,evidence)
  assert.equal(found.state,'verified',found.reason)
  assert.equal(found.repositories[0].commit,actual)
  assert.equal(found.repositories[0].dirty,false)
  // 用隔离库的新孤立根模拟外部重写，即便当前树完全一样也失去原基线。
  const orphan=repo.run('commit-tree',repo.run('write-tree').trim(),'-m','核验登录').trim()
  repo.run('update-ref','HEAD',orphan)
  const rewritten=await reconcileDelivery(repo.root,evidence)
  assert.equal(rewritten.state,'unknown')
  assert.deepEqual(rewritten.remaining,[])
})

test('双仓对账 · 另一个分支、同路径不同对象或回滚不可自动部分重试',async t=>{
  const {root,client,server,evidence,diff}=await paired(t)
  client.commit()
  server.run('switch','-qc','different')
  server.commit()
  const wrong=await reconcileDelivery(root,evidence)
  assert.equal(wrong.state,'partial')
  assert.ok(wrong.reason)
  assert.deepEqual(wrong.remaining,[])
  server.run('switch','-q','dev')
  server.write('同名但错误的改动\n')
  server.commit()
  const unrelated=await reconcileDelivery(root,evidence)
  assert.equal(unrelated.state,'partial')
  assert.deepEqual(unrelated.remaining,[])
  assert.equal(unrelated.repositories[1].commit,undefined)
  client.write('base\n')
  client.commit()
  assert.equal((await reconcileDelivery(root,evidence)).state,'unknown')
  for(const names of [[],['missing'],['client','client'],['server','missing'],['.','server']])
    assert.equal(remainingDeliveryDiff(diff,names),'')
})

test('已存在的其他任务修改、伪造补丁与跨项目旧记录不能认领',async t=>{
  const repo=repository(workspace(t))
  const clean=await captureDeliveryBaseline(repo.root)
  repo.write('外部任务\n')
  const dirty=await captureDeliveryBaseline(repo.root)
  assert.equal(dirty.repositories[0].dirty.length,1)
  const diff=repo.diff()
  for(const evidence of [await collectDeliveryEvidence(repo.root,dirty,diff),
    await collectDeliveryEvidence(repo.root,clean,diff.replace('外部任务','恶意替换')),
    await collectDeliveryEvidence(repo.root,clean,diff.replaceAll('login.ts','../login.ts'))])assert.ok(evidence.reason)
  const other=repository(workspace(t))
  const evidence=await collectDeliveryEvidence(repo.root,clean,diff)
  other.write('外部任务\n')
  other.commit()
  assert.equal((await reconcileDelivery(other.root,evidence)).state,'unknown')
  repo.write('其他内容','addition.ts')
  repo.run('add','.')
  repo.run('commit','-qm','夹带了无关文件')
  assert.equal((await reconcileDelivery(repo.root,evidence)).state,'unknown')
})

test('工作树只核对原主仓双向登记的检出，隔离整合和复验不串用主仓',async t=>{
  const dir=workspace(t),repo=repository(join(dir,'main'))
  const tree=join(dir,'tree')
  repo.run('worktree','add','-q','-b','feature',tree)
  const root=directory(tree)
  const before=await captureDeliveryBaseline(root,repo.root)
  assert.equal(before.reason,undefined)
  writeFileSync(join(tree,'login.ts'),'独立修改\n')
  const diff=git(tree,'diff','--full-index')
  const evidence=await collectDeliveryEvidence(root,before,diff,repo.root)
  assert.equal(evidence.reason,undefined)
  const patches=await prepareDelivery(root,diff,'feature',undefined,repo.root)
  const candidate=await candidateDeliveryEvidence(root,patches,repo.root)
  assert.equal(candidate.reason,undefined)
  git(tree,'add','login.ts')
  git(tree,'commit','-qm','独立仓库')
  const expected=git(tree,'rev-parse','HEAD').trim()
  for(const stored of [evidence,candidate]) {
    const audit=await reconcileDelivery(root,stored,repo.root)
    assert.equal(audit.repositories[0].commit,expected,audit.reason)
    assert.equal((await reconcileDelivery(root,stored)).state,'unknown')
    assert.equal((await reconcileDelivery(repo.root,stored)).state,'unknown')
  }
  assert.equal(repo.run('rev-parse','HEAD').trim(),repo.initial)
})

test('普通目录与缺少基线的旧回合均返回证据缺口',async t=>{
  const dir=workspace(t),root=directory(dir)
  const before=await captureDeliveryBaseline(root)
  assert.match(before.reason!,/Git/)
  for(const evidence of [undefined,await collectDeliveryEvidence(root,before,'')]) {
    const audit=await reconcileDelivery(root,evidence)
    assert.equal(audit.state,'unknown')
    assert.ok(audit.reason)
    assert.deepEqual(audit.remaining,[])
  }
})

test('隔离后的交付核验以实际候选为准，暂存区既有内容不能混入，补丁正文被换则拒绝',async t=>{
  const repo=repository(workspace(t))
  repo.write('base\n1\n2\n3\n4\n5\n')
  repo.commit()
  repo.write('原有修改\nbase\n1\n2\n3\n4\n5\n')
  repo.run('add','login.ts')
  repo.write('原有修改\nbase\n1\n2\n3\n4\n5\n任务修改\n')
  const before=repo.index()
  const [candidate]=await prepareDelivery(repo.root,repo.diff(),'dev')
  assert.doesNotMatch(candidate.diff,/原有修改/)
  const invalid={...candidate,diff:candidate.diff.replace('任务修改','其他修改')}
  assert.ok((await candidateDeliveryEvidence(repo.root,[invalid])).reason)
  const evidence=await candidateDeliveryEvidence(repo.root,[candidate])
  assert.equal(evidence.reason,undefined)
  assert.equal((await reconcileDelivery(repo.root,evidence)).state,'pending')
  assert.deepEqual(repo.index(),before)
  // 在临时仓库模拟外部工具仅提交隔离的候选，留下原有改动。
  repo.write('base\n1\n2\n3\n4\n5\n任务修改\n')
  const actual=repo.commit()
  repo.write('原有修改\nbase\n1\n2\n3\n4\n5\n任务修改\n')
  const result=await reconcileDelivery(repo.root,evidence)
  assert.equal(result.repositories[0].commit,actual,result.reason)
  assert.ok(result.repositories[0].dirty)
})

test('新增普通文件核实缺失基线和完整新增内容',async t=>{
  const repo=repository(workspace(t))
  const before=await captureDeliveryBaseline(repo.root)
  repo.write('新增校验\n','verify.ts')
  repo.run('add','verify.ts')
  const diff=repo.run('diff','--cached','--full-index')
  const original=await collectDeliveryEvidence(repo.root,before,diff)
  const candidate=await candidateDeliveryEvidence(repo.root,await prepareDelivery(repo.root,diff,'dev'))
  const id=repo.commit('verify.ts')
  for(const evidence of [original,candidate]) {
    assert.equal(evidence.reason,undefined)
    const audit=await reconcileDelivery(repo.root,evidence)
    assert.equal(audit.repositories[0].commit,id,audit.reason)
  }
})
