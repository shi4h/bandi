import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {build} from 'esbuild'
import {evidence,late} from './w20-late.mjs'
import {listenLate} from './w20-late-pipe.mjs'

/** 只在内存加载与候选共用的服务和测试夹具，替代项仅限外部客户端、控制器与应用外壳。 */
async function local(){
  const contents=`
    export {ProviderInstances} from './desktop/providers/registry'
    export {Records} from './desktop/records'
    export {initializeReview} from './desktop/reviewRecords'
    export {isolateProject} from './desktop/queueState'
    export {recoverQueue} from './desktop/queueSchedule'
    export {queueView} from './desktop/queueView'
    export {taskCards} from './desktop/leadTasks'
    export {windowFor} from './tests/authFixture'
    export {winParallel} from './tests/winParallel'
  `
  const code=await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,platform:'node',target:'node24',
    write:false,logLevel:'silent',format:'cjs',external:['electron','node-pty']})
  const mod={exports:{}}
  new Function('module','require',code.outputFiles[0].text)(mod,createRequire(import.meta.url))
  return mod.exports
}

/** 仅使用本次新建的本机复核库。重开前核对物理文件，禁止提供真实传输或复用测试之外的路径。 */
async function fixture(t){
  const tools=await local()
  const parent=realpathSync.native(tmpdir()),profile=mkdtempSync(join(parent,'bandi-late-test-'))
  const database=join(profile,'bandi-p3-review.sqlite'),home=join(profile,'虚构项目')
  const root=lstatSync(profile,{bigint:true}),providers=new tools.ProviderInstances()
  let db,pipe
  /** 只清理本轮的虚构根及管道。拒绝接管路径被替换的测试目录。 */
  t.after(()=>{
    pipe?.close()
    providers.close()
    if(db?.isOpen)db.close()
    const now=lstatSync(profile,{bigint:true})
    assert.ok(now.isDirectory()&&dirname(profile)===parent&&realpathSync.native(profile)===profile&&
      now.dev===root.dev&&now.ino===root.ino&&now.birthtimeNs===root.birthtimeNs)
    rmSync(profile,{recursive:true})
  })
  mkdirSync(home)
  const open=()=>new tools.Records(profile,{delivery:true,initialize:tools.initializeReview}).db
  db=open()
  tools.isolateProject(db,'delivery')
  pipe=await listenLate()
  tools.winParallel({db,providers,home,auth:{changed(){}}},pipe.project,1)
  const view=()=>tools.queueView(db)
  const key=view().groups[0],task=key.taskId,item=key.rows[0].itemId
  const app={isPackaged:true,getPath:()=>profile}
  /** 用本机业务读投影及外部只读证据双重核验。测试只知道自己新库的唯一分工版。 */
  function audit(attempt,state){
    const {groups,simulated,capacity,occupied}=view()
    const [{rows,budget}]=groups
    assert.ok(groups.length===1&&simulated===false&&capacity===1&&occupied===1)
    assert.ok(rows.length===1&&rows[0].attempts===1&&!rows[0].signals.length&&rows[0].itemId===item)
    assert.deepEqual(rows[0].actions,state==='running'?['stop']:[])
    assert.ok(budget.held===0&&budget.limit===1&&budget.used===1)
    assert.equal(tools.taskCards(db)[0].steps[0].status,state==='unknown'?'待核实':'执行中')
    return evidence({app},{profile,database,task,item,attempt,state})
  }
  /** 原窗决定由同一组织命令处理，打断不得直接释放占用或登记完成。 */
  function stop(){
    const {token,itemId}=view().groups[0].rows[0]
    tools.windowFor(db)({op:'queue',command:{kind:'act',action:'stop',token,itemId}})
    assert.equal(view().groups[0].rows[0].status,'停止中')
  }
  /** 仅重开此前已经退出且同一个物理文件的库，未知状态不得重试。 */
  function reopen(){
    const before=lstatSync(database,{bigint:true})
    providers.close()
    db.close()
    const after=lstatSync(database,{bigint:true})
    assert.ok(after.isFile()&&after.nlink===1n&&before.dev===after.dev&&before.ino===after.ino&&
      before.birthtimeNs===after.birthtimeNs&&realpathSync.native(database)===database)
    db=open()
    tools.isolateProject(db,'delivery')
    tools.recoverQueue(db)
  }
  return {audit,stop,pipe,view,reopen,providers,get db(){return db}}
}

/** 缺少外部程序，测试端只供一帧本地合成回报。可在完成后变更题号验证控制器拒绝错归属。 */
function frames(wrong=false){
  const random=()=>randomBytes(32).toString('hex')
  const code='W17-'+randomBytes(8).toString('hex')
  const links={installation:random(),thread:random(),turn:random()}
  const writes=[]
  let stage=0
  return {
    writes,
    write(value){writes.push(value)},
    read(){
      if(stage++===0){
        assert.deepEqual(writes[0],{begin:true,installed:true,mode:'w20-late'})
        return {case:code}
      }
      const proof={case:code,links,attemptId:writes[1].reserved}
      if(stage===2)return proof
      assert.equal(stage,3)
      assert.deepEqual(writes[2],{permitted:true})
      return {...proof,answer:{case:wrong?'另一题':code,test:'columns',columns:['姓名','房间','电话']}}
    }
  }
}

const options={skip:process.platform!=='win32',timeout:18000}
test('原管道完整回包未采纳，原尝试事件和计量重开逐字一致，不再交接',options,async t=>{
  const f=await fixture(t),control=frames()
  let stamp,id
  const deliver=await f.pipe.wait(control,attempt=>{
    id=attempt
    stamp=f.audit(attempt,'running')
  })
  f.stop()
  assert.equal(stamp.event,null)
  assert.deepEqual(f.audit(id,'stopping'),stamp)
  await deliver()
  const initial=f.audit(id,'unknown')
  assert.ok(initial.stamp===stamp.stamp&&initial.event)
  // 只认原服务在同一次事务登记的拒绝原因，不能从 EOF 或其他事件推断。
  const events=f.view().events.filter(e=>e.label==='迟到回报未采纳')
  assert.equal(events.length,1)
  assert.equal(events[0].detail,'已请求打断，原回报不用于完成结算。')
  await assert.rejects(deliver)
  f.reopen()
  assert.deepEqual(f.audit(id,'unknown'),initial)
  assert.deepEqual(f.view().events.filter(e=>e.label==='迟到回报未采纳'),events)
  // 本库仅供测试。重开再次查询不能多登记一条，单独替换拒收文案也必须阻断本组证据。
  assert.deepEqual(f.audit(id,'unknown'),initial)
  f.db.prepare("UPDATE queue_events SET detail='失联' WHERE label='迟到回报未采纳'").run()
  assert.throws(()=>f.audit(id,'unknown'),/WRONG_REASON/)
  assert.equal(control.writes.length,3)
})

test('已打断但原管道提前关闭，只能判待核实，不承认解析或拒收',options,async t=>{
  const f=await fixture(t)
  let id
  const deliver=await f.pipe.wait(frames(),attempt=>{id=attempt})
  f.stop()
  f.providers.close()
  // 真实断管走通用失联处理。状态相同但无法由旧协议的六条事件推断出本次的新事件。
  for(let i=0;i<60&&f.view().groups[0].rows[0].status!=='待核实';i++)await setImmediate()
  await assert.rejects(deliver)
  assert.equal(f.view().groups[0].rows[0].status,'待核实')
  assert.throws(()=>f.audit(id,'unknown'),/WRONG_ORDER/)
  f.reopen()
  assert.throws(()=>f.audit(id,'unknown'),/WRONG_ORDER/)
})

test('未打断的有效合成回报能正常完成，不能当作迟到拒收',options,async t=>{
  const f=await fixture(t)
  const deliver=await f.pipe.wait(frames(),attempt=>f.audit(attempt,'running'))
  await assert.rejects(deliver)
  assert.equal(f.view().groups[0].rows[0].status,'已完成')
  assert.equal(f.view().occupied,0)
})

test('原管道在打断前已关闭不能重连补投，单看待核实不够',options,async t=>{
  const f=await fixture(t)
  const deliver=await f.pipe.wait(frames(),attempt=>f.audit(attempt,'running'))
  f.providers.close()
  for(let i=0;i<60&&f.view().groups[0].rows[0].status!=='待核实';i++)await setImmediate()
  assert.equal(f.view().groups[0].rows[0].status,'待核实')
  await assert.rejects(deliver)
  await assert.rejects(()=>f.pipe.wait(frames(),()=>{}))
})

test('错题不能交给服务形成拒收证据，不可再次握手',options,async t=>{
  const f=await fixture(t)
  await assert.rejects(()=>f.pipe.wait(frames(true),attempt=>f.audit(attempt,'running')))
  assert.equal(f.view().groups[0].rows[0].status,'执行中')
  await assert.rejects(()=>f.pipe.wait(frames(),()=>{}))
})

test('缺安装环境或运行时不得进入原窗',async()=>{
  let launched=0
  await assert.rejects(()=>late({launch:()=>launched++,runtime:'无效'}))
  assert.equal(launched,0)
})
