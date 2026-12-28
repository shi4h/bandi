import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lstatSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {ManualTerminals,type TerminalBinding} from '../desktop/manualTerminal'
import {directory} from '../desktop/projectIndex'
import {terminalCommand,type TerminalEvent,type TerminalView} from '../shared/manualTerminal'

const windows={skip:process.platform!=='win32'}

/** 在本轮空白根中创建同名虚构目录，按正常项目索引取得身份，不访问任何旧库或现有项目。 */
function sample(root:string,name:string,scopeId:string=randomUUID()):TerminalBinding{
  const path=join(root,name,'前端')
  mkdirSync(join(path,'child'),{recursive:true})
  return {scopeId,resourceId:randomUUID(),path,identity:directory(path).identity}
}

/** 每例独占临时目录和终端管理器。确认本批原生进程结束且根仍为原对象后才移除该临时树。 */
function fixture(t:TestContext){
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-tty-'))
  const identity=directory(root).identity,profile=join(root,'profile')
  mkdirSync(profile)
  const events:TerminalEvent[]=[]
  const manager=new ManualTerminals({profile,emit:event=>events.push(event)})
  t.after(async()=>{
    assert.equal(await manager.shutdown(),true)
    assert.ok(dirname(root)===parent&&lstatSync(root).isDirectory()&&directory(root).identity===identity)
    rmSync(root,{recursive:true,maxRetries:3})
  })
  return {manager,events,root,a:sample(root,'甲')}
}

/** 窗口只能提交项目和资源编号，初始路径来自另一路主进程绑定。 */
function open({scopeId,resourceId}:TerminalBinding){
  return {kind:'open',scopeId,resourceId,cols:200,rows:25} as const
}

/** 导出用户动作能提供的三个标识，排除路径、退出状态和参数注入。 */
function target({scopeId,resourceId,sessionId}:TerminalView){
  return {scopeId,resourceId,sessionId}
}

/** 等待本轮原生输出或退出回执，超时明确失败，不以固定时长推断进程状态。 */
async function until(ready:()=>boolean){
  const end=Date.now()+7500
  while(!ready()){
    if(Date.now()>=end)assert.fail('本轮手动终端未在限定时间内给出预期回执')
    await delay(20)
  }
}

test('终端桥仅接受明确的用户动作，拒绝路径、环境、命令行和非法尺寸',()=>{
  const req={kind:'open',scopeId:randomUUID(),resourceId:randomUUID(),cols:80,rows:24}
  assert.ok(terminalCommand.safeParse(req).success)
  for(const extra of [{args:[]},{env:{}},{path:'sample'},{cwd:'sample'},{cols:0},{rows:251},{rows:1.5}]){
    assert.ok(!terminalCommand.safeParse({...req,...extra}).success)
  }
  // 输入必须发往已知会话，过大正文不能借一次 IPC 无限传输。
  const input={kind:'input',scopeId:req.scopeId,resourceId:req.resourceId,sessionId:randomUUID()}
  for(const data of ['','x'.repeat(65537)])assert.ok(!terminalCommand.safeParse({...input,data}).success)
})

test('同名根替换、未提供主进程绑定与跨项目绑定均无法启动终端',windows,t=>{
  const {manager,a,root}=fixture(t)
  const b=sample(root,'乙')
  assert.throws(()=>manager.handle(open(a)),/SCOPE_DENIED/)
  assert.throws(()=>manager.handle(open(a),b),/SCOPE_DENIED/)
  // 只移动本例生成的空白测试目录，重建同名路径不能冒用原先验证过的身份。
  renameSync(a.path,join(root,'old'))
  mkdirSync(a.path)
  assert.throws(()=>manager.handle(open(a),a),/SOURCE_CHANGED/)
  assert.equal(manager.count(),0)
})

test('原生终端使用绑定根和独立环境，收起保留目录与输出，正常退出后旧输入不能转移',windows,async t=>{
  const {manager,a,events}=fixture(t)
  // 人工标记只在本测试进程短暂存在；若伪终端错误继承，echo 将输出该标记。绝不枚举宿主环境。
  const key='BANDI_TTY_'+randomUUID().replaceAll('-','')
  process.env[key]='synthetic-parent-only'
  let view:TerminalView
  try{view=manager.handle(open(a),a).session!}
  finally{delete process.env[key]}
  const id=target(view)
  assert.equal(view.status,'running')
  assert.ok(view.initialPath===a.path)
  const attach=()=>manager.handle({kind:'attach',...id},a)
  const write=(data:string)=>manager.handle({kind:'input',...id,data},a)
  await until(()=>attach().output!.includes(a.path+'>'))
  // 仅发送虚构目录内的内建安全命令。转义符在命令执行后才消失，不能把回显误当成运行结果。
  write('cd\recho %'+key+'%\recho own^ready\r')
  await until(()=>attach().output!.includes('ownready'))
  assert.ok(attach().output!.includes(a.path))
  assert.ok(!attach().output!.includes('synthetic-parent-only'))
  const response=manager.handle({kind:'resize',...id,cols:155,rows:19},a)
  assert.deepEqual([response.session?.cols,response.session?.rows],[155,19])
  // 用户收起期间不订阅增量，手动切换子目录后重新打开仍为原进程，起始根显示不随 cd 漂移。
  write('cd child\rcd\recho new^ready\r')
  await until(()=>attach().output!.includes('newready'))
  const again=manager.handle(open(a),a)
  assert.ok(again.session?.sessionId===id.sessionId&&again.session.initialPath===a.path)
  assert.ok(again.output!.includes(join(a.path,'child')))
  assert.equal(again.sequence,events.at(-1)?.sequence)
  assert.equal(manager.count(),1)
  // 只依据实际退出事件结束。结束的历史会话可核对，不可再输入或调整。
  write('exit 7\r')
  await until(()=>manager.count()===0)
  assert.equal(attach().session?.status,'ended')
  assert.equal(attach().session?.exitCode,7)
  assert.throws(()=>write('echo old\r'),/REVISION_CONFLICT/)
  assert.ok(events.every((event,i)=>event.sequence===i+1))
  const next=manager.handle(open(a),a)
  assert.notEqual(next.session!.sessionId,id.sessionId)
  assert.throws(()=>write('echo old\r'),/SCOPE_DENIED/)
})

test('同名资源的原生进程独立，跨项目与跨目录操作拒绝，撤权先封闭后等待退出',windows,async t=>{
  const {manager,a,root,events}=fixture(t)
  const b=sample(root,'乙',a.scopeId),other=sample(root,'丙')
  const first=target(manager.handle(open(a),a).session!)
  const second=target(manager.handle(open(b),b).session!)
  // 两个同名资源都在运行。另一项目无法看到元信息，错配资源和会话也不能结束或写入。
  assert.equal(manager.handle({kind:'list',scopeId:a.scopeId}).sessions?.length,2)
  assert.equal(manager.handle({kind:'list',scopeId:other.scopeId}).sessions?.length,0)
  assert.throws(()=>manager.handle({kind:'end',...first,scopeId:other.scopeId}),/SCOPE_DENIED/)
  assert.throws(()=>manager.handle({kind:'input',...first,resourceId:b.resourceId,data:'echo no\r'},b),/SCOPE_DENIED/)
  // 等到本轮窗口已有输出才开始撤权，确保旧缓存和接下来的异步退出事件均不会再提供给窗口。
  manager.handle({kind:'input',...first,data:'echo before^revoke\r'},a)
  await until(()=>manager.handle({kind:'attach',...first},a).output!.includes('beforerevoke'))
  const prior=events.length
  manager.revoke(a.scopeId,a.resourceId)
  assert.throws(()=>manager.handle({kind:'attach',...first},a),/SCOPE_DENIED/)
  assert.equal(manager.handle({kind:'list',scopeId:a.scopeId}).sessions?.length,1)
  await until(()=>manager.count()===1)
  assert.ok(events.slice(prior).every(event=>event.session.sessionId!==first.sessionId))
  // 只结束剩下的本轮终端，无路径授权也能停止原进程；终止请求本身不能当作退出证据。
  assert.equal(manager.handle({kind:'end',...second}).session?.status,'stopping')
  await until(()=>manager.count()===0)
  assert.equal(events.at(-1)?.session.status,'ended')
})

test('手动终端有界回放保留最新输出，换绑后的输入不能重新定向到新根',windows,async t=>{
  const {manager,a,events,root}=fixture(t)
  const id=target(manager.handle(open(a),a).session!)
  const write=(data:string)=>manager.handle({kind:'input',...id,data},a)
  const attach=()=>manager.handle({kind:'attach',...id},a)
  // 只用内建 echo 生成足够长的虚构输出，不能读取任何文件或依赖外部程序。
  write('echo start^marker\r')
  await until(()=>attach().output!.includes('startmarker'))
  const lines=('echo '+'x'.repeat(130)+'\r').repeat(50)
  for(let i=0;i<11;i++)write(lines)
  write('echo end^marker\r')
  await until(()=>attach().output!.includes('endmarker'))
  const latest=attach()
  // 序号仍对齐最新增量，恢复时既不重发旧命令，也不谎称保留了全部历史。
  assert.equal(latest.truncated,true)
  assert.ok(latest.output!.length<=65536&&!latest.output!.includes('startmarker'))
  assert.equal(latest.sequence,events.at(-1)?.sequence)
  // 保留资源标识但用另一个真实的虚构根替换绑定。用户之前键入的命令不得执行，原回放也不可再读取。
  const replacement={...sample(root,'替换',a.scopeId),resourceId:a.resourceId}
  assert.throws(()=>manager.handle({kind:'input',...id,data:'echo no\r'},replacement),/SOURCE_CHANGED/)
  assert.throws(attach,/SCOPE_DENIED/)
  assert.equal(manager.handle({kind:'list',scopeId:a.scopeId}).sessions?.length,0)
  assert.throws(()=>manager.handle(open(replacement),replacement),/REVISION_CONFLICT/)
})
