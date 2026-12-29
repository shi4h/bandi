import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {lstatSync,mkdtempSync,readdirSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import electron from 'electron'
import {build} from 'esbuild'
import {commandTrace} from './auth-proof.mjs'
import {cut} from './w20-cut.mjs'
import {checkerExited} from './w20-delivery-recovery.mjs'
import {witness} from './w20-delivery-witness.mjs'

// 实际执行原审批服务、写入和固定检查器。组织、提议及用户点击为纯本地夹具，绝不装载客户端。
const fixture=`
import {harness} from './tests/authHarness'
import {initializeAuth,recoverAuth} from './desktop/authRecords'
import {Records} from './desktop/records'
import {atomic} from './desktop/queueRecords'
import {recoverQueue} from './desktop/queueSchedule'
import {join} from 'node:path'

/** 只在当前临时目录创建全新审批样本，父测试核验后统一回收，断开时不依赖异常进程执行清理。 */
async function run(){
  const h=harness({after(){}})
  await h.execute()
  await h.execute(h.propose('command'))
  h.db.close()
}

/** 只重开同一夹具。按原启动顺序核实未领取或已领取尝试，返回状态和已有回执数量。 */
function inspect(){
  const records=new Records(join(process.argv[2],process.argv[4],'专用库'),{initialize:initializeAuth,approval:true})
  const db=records.db
  const facts=()=>db.prepare('SELECT state,consumedAt IS NOT NULL claimed,proved FROM auth_evidence ORDER BY seq').all()
  const before=facts()
  atomic(db,()=>recoverAuth(db))
  recoverQueue(db)
  const after=facts()
  db.close()
  process.stdout.write(JSON.stringify({before,after}))
}
if(process.argv[3]==='inspect')inspect()
else run().catch(()=>process.exit(75))
`

/** 在内存构建原有审批夹具和本轮探针。安装目录、个人运行时、外部接收方与窗口均不参与。 */
async function bundle(){
  // esbuild 的 define 不接受下标表达式。沿用实际构建的 trialRole 标识，仅在本机夹具入口读取本组角色。
  const options={stdin:{contents:fixture,resolveDir:process.cwd(),loader:'ts'},platform:'node',target:'node24',
    format:'cjs',bundle:true,write:false,plugins:[witness()],define:{__WIN_ROLE__:'trialRole'},
    banner:{js:'const trialRole=process.argv[3]'}}
  const result=await build(options)
  return result.outputFiles[0].contents
}

/** 运行纯 Node 模式的同款解释器。只向子进程传本例新根、操作名及本机测试代码，异常不输出路径与原始日志。 */
function execute(script,root,...args) {
  const env={TEMP:root,TMP:root,PATH:'',ELECTRON_RUN_AS_NODE:'1'}
  return spawnSync(electron,['--input-type=commonjs','-',root,...args],{input:script,encoding:'utf8',windowsHide:true,
    timeout:15000,env,cwd:root})
}

/** 校验一次断点角色、真实进程退出码和原账本。仅回收刚由本例创建且物理身份始终一致的临时根。 */
async function prove(script,{role,exit,trace,expected,reopened}){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-cut-test-'))
  const id=lstatSync(root,{bigint:true})
  try{
    const original=execute(script,root,role)
    assert.equal(original.status,exit,role+' 未在指定位置结束')
    assert.deepEqual(commandTrace({profile:root}),trace)
    if(role==='cut2')assert.equal(await checkerExited(root),true)
    // 仅本批唯一新库允许重开。没有中断的对照组必须真实成功，不得错误触发在途断点。
    const dirs=readdirSync(root).filter(name=>/^bandi-approval-[a-z0-9]{6}$/i.test(name))
    assert.equal(dirs.length,1)
    assert.ok(lstatSync(join(root,dirs[0])).isDirectory())
    const check=execute(script,root,'inspect',dirs[0])
    assert.equal(check.status,0)
    const {before,after}=JSON.parse(check.stdout)
    const write={state:'succeeded',claimed:1,proved:1}
    const command={state:expected,claimed:Number(role!=='cut1'),proved:Number(exit===0)}
    assert.deepEqual(before,[write,command])
    assert.deepEqual(after,[write,{...command,state:reopened}])
    // 重启不允许补做同一命令；不得只看账本而漏掉没有入账的执行。
    assert.deepEqual(commandTrace({profile:root}),trace)
  }finally{
    const now=lstatSync(root,{bigint:true})
    assert.ok(now.isDirectory()&&realpathSync.native(root)===root&&now.dev===id.dev&&now.ino===id.ino)
    rmSync(root,{recursive:true,maxRetries:3})
  }
}

test('三处断点分别发生在批准后、检查器执行中和成功未落账，普通工作台正常收据不受影响',async t=>{
  const script=await bundle()
  for(const point of [
    {role:'cut1',exit:71,trace:['写入','批准未领取'],expected:'approved',reopened:'expired'},
    {role:'cut2',exit:73,trace:['写入','启动'],expected:'running',reopened:'unknown'},
    {role:'cut3',exit:72,trace:['写入','启动','正常退出'],expected:'running',reopened:'unknown'},
    {role:'bench',exit:0,trace:['写入','启动','正常退出'],expected:'succeeded',reopened:'succeeded'}
  ])await t.test(point.role,()=>prove(script,point))
})

test('新断点不接受合成模式、非实装或带真实客户端的窗口运行时',async t=>{
  const listen=t.mock.fn(()=>{throw Error('不应取用管道')})
  const runtime='{}'
  await assert.rejects(cut({mode:'w20-recovery',runtime,listen}),assert.AssertionError)
  await assert.rejects(cut({mode:'w20-cut-during',runtime,listen}),assert.AssertionError)
  assert.equal(listen.mock.callCount(),0)
})
