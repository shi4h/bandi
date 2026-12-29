import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,lstatSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {setImmediate,setTimeout as delay} from 'node:timers/promises'
import {build} from 'esbuild'
import {amend,audit,coverage} from './w20-amend-live.mjs'
import {timing} from './w20-wire.mjs'
import {testArea} from './win-test-area.mjs'

/** 构造独立合成时间线，只测离线计算。不向本机计量文件写入任何数据。 */
function meters(a,b){
  return [...Array.from({length:8},()=>({用途:'verify'})),{用途:'ask',耗时毫秒:a},{用途:'ask',耗时毫秒:b}]
}

test('交叉时序只取两笔较短耗时，调换回包顺序不改变覆盖，不能推定 HTTP 在途',()=>{
  const times=[[100,1100],[200,1250]]
  const result=coverage({times,recorded:600},meters(920,850))
  assert.deepEqual(result,{登记时两项执行中:true,中转保守覆盖:true,中转覆盖余量毫秒:168,HTTP在途:null})
  assert.deepEqual(result,coverage({times:times.toReversed(),recorded:600},meters(850,920)))
})

test('本地已启动仍可能错过共同中转，边界为零和负数保留原值',()=>{
  const at=recorded=>coverage({times:[[100,1100],[200,1250]],recorded},meters(920,850))
  for(const [time,margin] of [[432,0],[431,-1],[918,0],[919,-1]]){
    assert.deepEqual(at(time),{登记时两项执行中:true,中转保守覆盖:false,中转覆盖余量毫秒:margin,HTTP在途:null})
  }
  assert.equal(at(200).登记时两项执行中,false)
  assert.equal(at(1100).登记时两项执行中,false)
})

test('拒绝缺项、错序、负值、重复计量、时点缺失与耗时超出本地回合',()=>{
  const pair={times:[[100,1100],[200,1250]],recorded:600}
  const sample=meters(920,850)
  for(const rows of [sample.slice(1),sample.toReversed(),[...sample,...sample],meters(0,400),meters(-1,400),
    meters(100,1090),meters(1040,1040)])assert.throws(()=>coverage(pair,rows))
  assert.throws(()=>coverage({...pair,recorded:NaN},sample))
  assert.throws(()=>coverage({...pair,times:[[1,1],[10,8]]},sample))
})

test('错场景及无真实运行环境在调用窗口前停止',async()=>{
  let count=0
  for(const mode of ['qhold','qamend','qamend-next','qwire','qwire-next'])await assert.rejects(amend({mode,launch:()=>count++}))
  assert.equal(count,0)
})

/** 直接复用与只读任务单测相同的本机服务和虚构管道。只在内存编译，既不引入工作区启动器，也不加载真实配置。 */
async function local(){
  // 普通 PATH 曾优先命中 Node 20，加载服务时报找不到内置 SQLite。沿用仓内 Node 24，不跳过原库反例或另启解释器。
  assert.ok(typeof process.getBuiltinModule?.('node:sqlite')?.DatabaseSync==='function'&&typeof Promise.withResolvers==='function',
    '本机服务测试需用仓库的 Node 24 运行，当前解释器缺少内置 SQLite 或 Promise.withResolvers。')
  const contents=`
    export {enableQueueReading} from './desktop/queueReading'
    export {isolateProject} from './desktop/queueState'
    export {recoverQueue} from './desktop/queueSchedule'
    export {Records} from './desktop/records'
    export {initializeReview} from './desktop/reviewRecords'
    export {OrganizationQuestionStore} from './desktop/organizationQuestionStore'
    export {windowFor,plans} from './tests/authFixture'
    export {memoryPipe} from './tests/w20ContextQuestion'
  `
  const result=await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,platform:'node',target:'node24',
    write:false,logLevel:'silent',format:'cjs',external:['electron','node-pty']})
  const mod={exports:{}}
  new Function('module','require',result.outputFiles[0].text)(mod,createRequire(import.meta.url))
  return mod.exports
}

/** 用实际组织服务确认虚构首版。A2 只有 A1 一个前序，B1 与可选的 C1 都是独立任务。 */
function project({send,plans},name){
  const {id,revision}=send({op:'open'}).view.scope
  const {scope}=send({op:'project',scopeId:id,revision,name:'虚构项目'+name,botName:'成员'+name,
    engine:'Codex',skills:['项目跟进'],selection:[]}).view
  const scopeId=scope.id,{submit,edit}=plans(send,scopeId)
  const model=submit({kind:'new',scopeId,entry:'project',body:'虚构文字核对'+name}).model
  // 普通文字核对不开放签收。明确不带目录，不申请本机操作。
  model.form.acceptance='检查本机虚构文字'
  const first=model.form.steps[0]
  first.input='虚构核对 '+name+'1'
  if(name==='A')model.form.steps.push({...first,key:'after',title:'登录提示核对',input:'虚构核对 A2',dependsOn:[first.key]})
  const review=edit(model,{kind:'review',form:model.form}).model
  const {taskId,version}=edit(review,{kind:'confirm',reviewId:review.reviewId})
  assert.equal(version,1)
  return {scopeId,taskId,model,submit,edit}
}

/** 虚构新库仅开本地命令与内存管道。测试结束前核对本次目录身份，绝不清理其他工作区。 */
function fixture(t,tools,independent){
  const parent=realpathSync.native(tmpdir()),profile=mkdtempSync(join(parent,'bandi-amend-test-'))
  const original=lstatSync(profile,{bigint:true}),database=join(profile,'bandi-p3-review.sqlite')
  const check=()=>{
    const now=lstatSync(profile,{bigint:true})
    assert.ok(dirname(profile)===parent&&realpathSync.native(profile)===profile&&now.isDirectory()&&
      original.dev===now.dev&&original.ino===now.ino&&original.birthtimeNs===now.birthtimeNs)
  }
  let records,port
  t.after(()=>{
    port?.close()
    records?.db.close()
    check()
    rmSync(profile,{recursive:true})
  })
  const pipes=[]
  records=new tools.Records(profile,{delivery:true,initialize:tools.initializeReview})
  const {db}=records
  new tools.OrganizationQuestionStore(records,true)
  tools.isolateProject(db,'delivery')
  // 仅用于断言补充发生在本机两个控制帧之间。没有外部请求，不作为实窗或真实中转耗时证据。
  port=tools.enableQueueReading({db,created:true,notify(){},connect(){
    const host=tools.memoryPipe()
    pipes.push(host)
    return host.pipe
  }})
  let send=tools.windowFor(db)
  const queue=command=>send({op:'queue',command}).queue
  const plans=(independent?['A','B','C']:['A','B']).map(name=>project({send,plans:tools.plans},name))
  queue({kind:'capacity',expected:0,capacity:2})
  for(const [i,{taskId}] of plans.entries())queue({kind:'budget',taskId,version:1,amount:i===0?2:1,revision:0})
  const view=()=>queue({kind:'list'}).view
  const row=i=>view().groups.flatMap(group=>group.rows)[i]
  const read=({itemId,token},decision={action:'status'})=>queue({kind:'reading',itemId,token,decision}).reading
  const steps=plans.flatMap(({model,taskId})=>model.form.steps.map(step=>({question:step.input,taskId})))
  steps.forEach((step,i)=>{step.id=row(i).itemId})
  // 仅替代 Electron 借用应用进程的同步读入口。所有 SQL 及签名核对与实装脚本一致。
  const app={evaluate:(run,data)=>run({app:{isPackaged:true,getPath:()=>profile}},data)}
  const work={ui:{database,profile,app},steps,check,independent}
  /** 只重开本次新建的原库，撤下所有内存票据。若二启企图自动连接，本测试必须失败。 */
  function reopen(){
    check()
    const before=lstatSync(database,{bigint:true})
    port.close()
    records.db.close()
    const now=lstatSync(database,{bigint:true})
    // 即使路径相同也不接受替换过的文件或链接。
    assert.ok(now.isFile()&&now.nlink===1n&&before.dev===now.dev&&before.ino===now.ino&&before.birthtimeNs===now.birthtimeNs)
    records=new tools.Records(profile,{delivery:true,initialize:tools.initializeReview})
    const {db}=records
    tools.isolateProject(db,'delivery')
    tools.recoverQueue(db)
    // 重开不能补建问答或签收表。用失败标记捕获被上层按失联收口的自动连接。
    new tools.OrganizationQuestionStore(records,false)
    port=tools.enableQueueReading({db,created:false,notify(){},connect(){
      pipes.push(null)
      throw Error('重开不得核验或发送')
    }})
    send=tools.windowFor(db)
  }
  return {work,view,plans,row,read,pipes,send,port,reopen}
}

/** 本机回合从原意图、核验到独立凭据。只在两个守卫均通过后由测试将虚构终态交给各自内存管道。 */
async function begin({read,row,pipes},index){
  const entry=row(index),preview=read(entry)
  assert.equal(preview.state,'idle')
  assert.equal(read(entry,{action:'verify',intent:preview.intent,fiction:true}).state,'checking')
  await setImmediate()
  const ready=read(entry),host=pipes.at(-1)
  assert.equal(ready.state,'ready')
  const gate=Promise.withResolvers()
  host.frames.push(host.guard(),gate.promise,{op:'answer',answer:{text:'虚构答复'+index,citations:[]}})
  return {
    start:()=>assert.equal(read(entry,{action:'send',textOnly:true,ticket:ready.ticket}).state,'busy'),
    finish:({elapsedMs=1,requestBytes=20,responseBytes=40}={})=>
      gate.resolve({op:'meter',status:200,elapsedMs,requestBytes,responseBytes,tokens:3})
  }
}

/** 只登记明确的下游或独立项，不升版、不签收。工作状态必须来自本机原计划服务的冻结。 */
function record({plans,work:{independent},send,port}){
  const {taskId,scopeId,submit,edit,model}=plans[independent?2:0]
  // 最后一个建成的是 B 或 C，直接向 A 交补充会被原范围挡住。仿实窗先切到指定项目，只撤销离开页面的未发预览。
  assert.equal(send({op:'visit',targetId:scopeId}).view.scope.id,scopeId)
  port.detach()
  const body='请在本地追加虚构提示的简体中文说明，暂不发送。'
  const change=submit({kind:'append',scopeId,taskId,entry:'project',baseVersion:1,body}).model
  const affected=[model.form.steps[independent?0:1].key]
  edit(change,{kind:'record',body,affected})
}

/** 两种补充共用业务决定。可选的 wire 只提供离线时间边界，不访问客户端、个人配置或应用计量文件。 */
async function exercise(t,independent,wire){
  const h=fixture(t,await local(),independent)
  const {work,row,read,view}=h
  const old=row(independent?3:1)
  assert.equal(read(old).state,independent?'idle':'blocked')
  work.origin=(await audit(work,false)).identities
  // 只对 A1 和 B1 授权，另外的两种目标都不能取得验证或发送资格。
  const b=await begin(h,2),a=await begin(h,0)
  let metered
  // 两个守卫只使用内存命令。即使失败发生在首个核验或时间采样，也须结束已准备的测试管道。
  try{
    b.start()
    a.start()
    await setImmediate()
    assert.equal(view().occupied,2)
    assert.deepEqual([row(0).status,row(2).status],['执行中','执行中'])
    await wire?.begin()
    record(h)
    assert.deepEqual([row(0).status,row(2).status],['执行中','执行中'])
    metered=await wire?.end()
  }finally{
    a.finish(metered?.[1])
    b.finish(metered?.[0])
    await setImmediate()
  }
  assert.equal(view().occupied,0)
  // 在空余名额和任务可用余额下验证原行和新行都被阻断，避免仅因令牌改变或等待依赖而通过。
  const current=row(independent?3:1)
  assert.equal(current.status,'已暂停')
  assert.notEqual(old.token,current.token)
  assert.equal(read(old).state,'blocked')
  assert.equal(read(current).state,'blocked')
  assert.equal(row(1).reading,independent?'preview':undefined)
  assert.equal(h.pipes.length,2)
  assert.equal(read(row(0)).text,'虚构答复0')
  assert.equal(read(row(2)).text,'虚构答复2')
  const result=await audit(work,true)
  const observed=wire?.check(result,metered)
  h.reopen()
  assert.equal(read(row(0)).text,'虚构答复0')
  assert.equal(read(row(2)).text,'虚构答复2')
  assert.equal(read(old).state,'blocked')
  // 不能把重开导致的旧票失效当成任务仍被冻结。必须在空闲且有余额时再次检查最新行。
  assert.equal(read(row(independent?3:1)).state,'blocked')
  assert.equal(row(1).reading,independent?'preview':undefined)
  assert.equal(view().occupied,0)
  assert.equal(h.pipes.length,2)
  const after=await audit(work,true)
  assert.ok(JSON.stringify(result)===JSON.stringify(after))
  if(wire)assert.deepEqual(wire.check(after,metered),observed)
}

for(const independent of [true,false])test('隔离本机双启动后只冻结'+(independent?'独立 C1':'同任务 A2')+'，原版两答可核',
  t=>exercise(t,independent))

/** 仅在当前测试进程中给运行器一份临时根。原实装判断在到达启动替身前仍须核准本批标记，替身不会打开程序。 */
function isolatedTiming(t,mode){
  const {root}=testArea(t,'win-report')
  const batch=join(root,'bandi-w20-test_001'),scratch=join(root,'bandi-w20-t05-test_001'),output=join(batch,'shots')
  for(const dir of [batch,scratch,output])mkdirSync(dir)
  const runtime=JSON.stringify({scratch})
  const sample={TEMP:batch,TMP:batch,TMPDIR:batch,BANDI_WIN_ACCEPTANCE:'installed',
    BANDI_W20_CANDIDATE:'1',BANDI_CODEX_RUNTIME:runtime}
  /** 不读取任何全局凭据。原进程的环境引用仅在此同步构造或调用启动替身期间替换，离开即复原。 */
  async function isolated(action){
    const previous=process.env
    try{
      process.env=sample
      return await action()
    }finally{process.env=previous}
  }
  let launches=0
  const launch=()=>{launches++;throw Error('到达禁止启动的替身')}
  const put=(name,value)=>writeFileSync(join(scratch,name),value,{flag:'wx'})
  return {
    put,
    arm(){
      const info=lstatSync(scratch,{bigint:true})
      put('armed','T05:'+info.dev+':'+info.ino)
    },
    open:()=>isolated(()=>amend({mode,launch,runtime,output})),
    observe:()=>isolated(()=>timing(runtime)),
    count:()=>launches
  }
}

/** 仅在两个内存回合中构造写完、首块和末块时间。两个合成阶段各跨过 32 毫秒边界，绝不用这些数作为实传证据。 */
async function localClock(t,mode){
  const sample=isolatedTiming(t,mode)
  sample.arm()
  const clock=await sample.observe()
  const tick=ms=>BigInt(ms)*1000000n
  let start
  return {
    async begin(){
      start=Date.now()
      for(const i of [0,1])sample.put('sent'+i,tick(start)+' '+(20+i))
      await clock.sent()
      await delay(80)
    },
    async end(){
      await delay(80)
      const end=Date.now()
      // 两路字节不同，收件次序和写完顺序相反。第二组首块提前，但末块仍在登记后。
      return [0,1].map(i=>{
        const first=mode==='qwire-next'&&i===0?start:end
        sample.put('read'+i,[tick(first),tick(end),40+i].join(' '))
        return {requestBytes:20+i,responseBytes:40+i,elapsedMs:end-start}
      })
    },
    check(facts,rows){
      const charges=meters(1,1)
      rows.toReversed().forEach(({requestBytes,responseBytes,elapsedMs},i)=>{
        Object.assign(charges[i+8],{请求字节:requestBytes,响应字节:responseBytes,耗时毫秒:elapsedMs})
      })
      const old=coverage(facts,charges)
      assert.ok(old.登记时两项执行中&&old.HTTP在途===null)
      // 新组用两个独立收发区间，旧组不能从原启动记录推测 HTTP 在途。重开仍要求全部相对时点一致。
      const current=clock.measure(facts,charges)
      assert.equal(current.HTTP在途,true)
      assert.equal(current.登记时两题均未见首块,mode==='qwire')
      assert.deepEqual(current.双路相对计时.map(row=>row.slice(3)),[[20,40],[21,41]])
      return current
    }
  }
}

for(const mode of ['qwire','qwire-next']){
  test(mode+' 离线两次收件跨过补充登记，同一物理库重开仍绑定原任职、回合及计时',async t=>{
    const clock=await localClock(t,mode)
    await exercise(t,mode==='qwire',clock)
  })

  test(mode+' 缺标记不能到达启动替身，缺末块或错账不能以执行中的卡片补证',async t=>{
    const sample=isolatedTiming(t,mode)
    await assert.rejects(sample.open)
    assert.equal(sample.count(),0)
    sample.arm()
    await assert.rejects(sample.open,/到达禁止启动的替身/)
    assert.equal(sample.count(),1)
    const clock=await sample.observe(),origin=1800000000000
    const ns=ms=>BigInt(origin+ms)*1000000n
    for(const i of [0,1])sample.put('sent'+i,ns(100)+' '+(20+i))
    await clock.sent()
    // 一题已结束、另一题仍在途时，原服务两卡可能仍显示执行中。不能据此补写第一题的末块时点。
    const facts={times:[[origin,origin+1400],[origin,origin+1400]],recorded:origin+800}
    const charges=meters(1300,1300)
    for(const i of [0,1])Object.assign(charges[i+8],{请求字节:20+i,响应字节:40+i})
    sample.put('read0',[ns(200),ns(700),40].join(' '))
    assert.throws(()=>clock.measure(facts,charges))
    sample.put('read1',[ns(900),ns(1100),41].join(' '))
    assert.equal(coverage(facts,charges).中转保守覆盖,true)
    assert.equal(clock.measure(facts,charges).HTTP在途,false)
    charges[8].响应字节++
    assert.throws(()=>clock.measure(facts,charges))
  })
}
