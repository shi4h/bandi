import assert from 'node:assert/strict'
import cp from 'node:child_process'
import {EventEmitter,once} from 'node:events'
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {PassThrough} from 'node:stream'
import test,{type TestContext} from 'node:test'
import {agentRpc} from '../desktop/providers/agentRpc'
import {startCli} from '../desktop/providers/cliProcess'
import {askCli,sameClientProvider,type Client} from '../desktop/providers/cliSession'
import {textInput} from '../desktop/readonly'

const windows=process.platform==='win32'
const example=textInput({question:'虚构题，彩灯有几盏？',sources:[]})
const abort=()=>new AbortController().signal

/** 为封闭管道构造合成客户端。路径没有实际程序，凭据和端点只有占位符，绝不读取本机登录或历史。 */
function client():Client {
  return {engine:'Codex',file:join(tmpdir(),'虚构客户端.exe'),version:'0.0.1',current:()=>true,
    env:{NO_COLOR:'1',OPENAI_API_KEY:'虚构',OPENAI_BASE_URL:'虚构',HTTP_PROXY:'虚构',NODE_OPTIONS:'虚构',CODEX_HOME:'虚构'}}
}

type Frame={id?:number;method:string;params?:Record<string,unknown>}
type Reply=(frame:Frame,cwd:string)=>object[]|undefined

/** 在 t 的测试边界内拦截本轮 spawn。reply 只处理内存帧，无进程号，不会启动或结束外部程序。 */
function fixture(t:TestContext,reply?:Reply) {
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
  const frames:Frame[]=[]
  let argv:string[]=[],options:cp.SpawnOptions={},closed=0
  const start=t.mock.method(cp,'spawn',(_file:string,args:string[],settings:cp.SpawnOptions)=>{
    argv=args
    options=settings
    return child
  })
  // 一个写入是一行完整请求。先保留脱敏夹具帧，再由测试显式选择回应；未指定回应时模拟悬挂请求。
  child.stdin.on('data',bytes=>{
    const frame=JSON.parse(bytes.toString()) as Frame
    frames.push(frame)
    for(const response of reply?.(frame,String(options.cwd))??[])child.stdout.write(JSON.stringify(response)+'\n')
  })
  child.stdin.on('close',()=>{closed++;child.emit('close')})
  return {frames,child,read:()=>({argv,options,closed,starts:start.mock.callCount()})}
}

const stdioArgs=['app-server','--listen','stdio://']
type Scenario={top?:string|null;thread?:string|null;deny?:boolean;network?:boolean;model?:string}

/** 根据 scenario 给出一轮合成握手。登录、顶层及线程分别可独立缺证，只有题目进入 turn/start 才产生一次模拟答复。 */
function answer(scenario:Scenario={}):Reply {
  return ({id},cwd)=>{
    if(id===1)return [{id,result:{userAgent:'bandi/0.0.1'}}]
    // 客户端自行处理登录。握手拒绝须保持未发，不能尝试换账户或读取账号信息。
    if(id===2&&scenario.deny)return [{id,error:{code:-32000}}]
    // 同名模型可能属于不同提供商。null 用于精确模拟缺字段，不能用默认值回填。
    if(id===2)return [{id,result:{cwd,model:scenario.model??'sample',modelProvider:scenario.top===null?undefined:scenario.top??'openai',
      approvalPolicy:'on-request',sandbox:{type:'readOnly',networkAccess:scenario.network??false},
      thread:{id:'thread',ephemeral:true,modelProvider:scenario.thread===null?undefined:scenario.thread??'openai'}}}]
    if(id!==3)return
    const reply={threadId:'thread',turnId:'turn',item:{id:'message',type:'agentMessage',text:'三盏。'}}
    return [{id,result:{turn:{id:'turn'}}},{method:'item/started',params:reply},{method:'item/completed',params:reply},
      {method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}}]
  }
}

/** 合成题仅用当前测试的内存管道传输，所有样本都要求模型名与返回一致。 */
function ask(signal=abort()) {
  return askCli({client:client(),packet:example,emit:()=>{},signal,canSend:()=>true,model:'sample'})
}

test('本机登录由客户端管理，只读取服务商一致性，拒绝缺失及非文本标识',()=>{
  const safe={modelProvider:'local',get account(){throw Error('无权访问')}}
  assert.ok(sameClientProvider(safe,safe))
  for(const modelProvider of [null,undefined,{},[],'',' ',4])
    assert.equal(sameClientProvider({modelProvider},{modelProvider}),false)
})

test('本机自选服务商可以收题，不声明登录类型也不允许班底代切服务商',async t=>{
  const {frames,read}=fixture(t,answer({top:'local',thread:'local'}))
  assert.deepEqual(await ask(),{text:'三盏。',citations:[]})
  assert.equal(read().starts,1)
  assert.deepEqual(frames.map(f=>f.method),['initialize','initialized','thread/start','turn/start'])
  assert.ok(frames.every(f=>!Object.hasOwn(f.params??{},'modelProvider')))
})

test('个人题核对原生会话、分离临时目录和提供商后只投一次',async t=>{
  const {frames,read}=fixture(t,answer())
  assert.deepEqual(await ask(),{text:'三盏。',citations:[]})
  const {options,argv,starts,closed}=read()
  assert.equal(starts,1)
  assert.equal(closed,1)
  assert.equal(options.shell,false)
  assert.equal(options.windowsHide,true)
  assert.equal(options.detached,!windows)
  assert.equal(existsSync(String(options.cwd)),false)
  // 两端均不查询账户、配置和历史。启动参数不可覆盖客户端选择，发送前只能有协议握手。
  const before=frames.slice(0,-1)
  assert.equal(JSON.stringify(before).includes(example.question),false)
  assert.equal(frames.at(-1)?.method,'turn/start')
  assert.deepEqual(before.map(f=>f.method),['initialize','initialized','thread/start'])
  assert.deepEqual(argv.slice(0,3),stdioArgs)
  assert.ok(!argv.some(arg=>arg==='-c'||arg==='--config'||arg.includes('model_provider')))
  assert.equal(argv.includes('hooks')&&argv.includes('shell_tool')&&argv.includes('memories'),true)
  assert.equal(Object.hasOwn(before[2].params??{},'modelProvider'),false)
  assert.equal(before[2].params?.ephemeral,true)
  assert.equal(before[2].params?.sandbox,'read-only')
  if(!windows)return
  // 来自环境的中转地址、凭据、代理及启动参数均不能透传。
  assert.deepEqual(options.env,{NO_COLOR:'1',TMPDIR:options.cwd,TMP:options.cwd,TEMP:options.cwd})
})

if(windows) {
  for(const [title,scenario,error] of [
    ['客户端要求登录',{deny:true},'CLI_AUTH'],['模型不符',{model:'another'},'CLI_MODEL'],
    ['网络限制不符',{network:true},'CLI_START'],['缺顶层提供商',{top:null},'CLI_PROVIDER'],
    ['空服务商',{top:'',thread:''},'CLI_PROVIDER'],
    ['缺线程提供商',{thread:null},'CLI_PROVIDER'],['顶层换中转',{top:'relay'},'CLI_PROVIDER'],['线程换中转',{thread:'relay'},'CLI_PROVIDER']
  ] as const)test('个人题拒发且不重试，'+title,async t=>{
    const {frames,read}=fixture(t,answer(scenario))
    await assert.rejects(ask(),{message:error})
    assert.equal(read().starts,1)
    assert.equal(read().closed,1)
    assert.equal(frames.at(-1)?.method,'thread/start')
    assert.equal(frames.some(frame=>frame.method==='turn/start'),false)
  })

  test('路径更换、命令包装或非固定脚本前缀不能启动',t=>{
    const {read}=fixture(t)
    const base=client()
    for(const change of [{file:base.file+'.cmd'},{file:base.file+'.bat'},{prefix:['-e']},{prefix:['entry.js']},{current:()=>false}])
      assert.throws(()=>startCli({...base,...change},stdioArgs,tmpdir()),{message:'CLI_START'})
    // 正确的程序也不得被改成自选服务商、远程监听或额外配置的入口。
    for(const args of [['app-server'],['app-server','--listen','invalid'],[...stdioArgs,'-c','model_provider="fake"']])
      assert.throws(()=>startCli(base,args,tmpdir()),{message:'CLI_START'})
    assert.equal(read().starts,0)
  })
}

test('原生 RPC 固定脚本前缀在协议参数前，关闭一次并拒绝未决请求',async t=>{
  const {read}=fixture(t)
  const entry=join(tmpdir(),'固定 脚本.js')
  const rpc=agentRpc({...client(),engine:'Gemini',prefix:[entry]},['--acp'],tmpdir(),async()=>undefined)
  const pending=assert.rejects(rpc.call('initialize',{}),/连接已断开/)
  await Promise.all([rpc.close(),rpc.close(),pending])
  assert.deepEqual(read().argv,[entry,'--acp'])
  assert.equal(read().closed,1)
})

test('个人题取消前不启动，握手中断不再发送或另开进程',async t=>{
  const {frames,read}=fixture(t)
  await assert.rejects(ask(AbortSignal.abort()),{message:'MODEL_FAILED'})
  assert.equal(read().starts,0)
  const control=new AbortController()
  const pending=assert.rejects(ask(control.signal),{message:'CLI_START'})
  control.abort()
  await pending
  assert.deepEqual(frames.map(f=>f.method),['initialize'])
  assert.equal(read().closed,1)
})

test('个人题初始化超时只收尾一次，未送题且不产生下一次请求',async t=>{
  const {frames,read}=fixture(t)
  t.mock.timers.enable({apis:['setTimeout']})
  const pending=assert.rejects(ask(),{message:'CLI_START'})
  // 只推进本测试的计时器，不改变系统时间。原等待未到期时不能主动中断，也不能开第二条通道。
  t.mock.timers.tick(119999)
  assert.equal(read().closed,0)
  t.mock.timers.tick(1)
  await pending
  assert.deepEqual(frames.map(f=>f.method),['initialize'])
  assert.equal(read().starts,1)
  assert.equal(read().closed,1)
})

test('启动时身份核对抛出错误也不回显原文或启动程序',t=>{
  const {read}=fixture(t)
  const bad={...client(),current:()=>{throw Error('模拟路径不可回显')}}
  assert.throws(()=>startCli(bad,stdioArgs,tmpdir()),{message:'CLI_START'})
  assert.equal(read().starts,0)
})

if(windows)test('系统工具不可用时仅走原句柄，不以名称或进程号重试',async t=>{
  const {child}=fixture(t)
  const calls:string[]=[]
  // 夹具没有系统目录，不能调用系统工具。此处只在内存中给本轮句柄记录调用，不向系统发信号。
  Object.assign(child,{pid:42,exitCode:null,signalCode:null,kill:(signal:string)=>calls.push(signal)})
  const start=t.mock.method(cp,'spawnSync',()=>{throw Error('禁止执行任何程序')})
  const owner=startCli(client(),stdioArgs,tmpdir())
  owner.stop()
  owner.stop()
  await owner.exited
  assert.equal(start.mock.callCount(),0)
  assert.deepEqual(calls,['SIGKILL'])
})

// 仅独立 Node 测试进程运行系统收尾用例。Electron 的 execPath 是桌面程序，绝不可把它当 Node 启动。
if(windows&&!process.versions.electron&&basename(process.execPath).toLowerCase()==='node.exe')
test('系统收尾仅终止本题的 Node 子树，另一同名节点保持活动',{timeout:15000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'bandi-cli-sample-'))
  const file=join(root,'虚构进程.cjs')
  const idle='setTimeout(()=>{},9000)'
  // 样本及后代都带独立退出上限，即使断言未通过，也不搜索进程或根据过期编号补杀。
  writeFileSync(file,`const child=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(idle)}],{stdio:'ignore',windowsHide:true})
    child.on('spawn',()=>process.stdout.write(String(child.pid)))
    ${idle}`,{flag:'wx'})
  const env={SystemRoot:process.env.SystemRoot}
  const other=cp.spawn(process.execPath,['-e',idle],{env,windowsHide:true,stdio:'ignore'})
  t.after(()=>{other.kill();rmSync(root,{force:true,recursive:true,maxRetries:3})})
  const owner=startCli({...client(),engine:'Gemini',file:process.execPath,prefix:[file],env},['--acp'],root)
  t.after(()=>owner.stop())
  const [output]=await once(owner.child.stdout,'data')
  const descendant=Number(output)
  assert.ok(Number.isSafeInteger(descendant)&&descendant>0)
  // 信号 0 只查询本轮创建的节点是否仍在运行，不向其发送终止指令。
  assert.equal(process.kill(descendant,0),true)
  owner.stop()
  owner.stop()
  await owner.exited
  assert.throws(()=>process.kill(descendant,0),{code:'ESRCH'})
  assert.equal(process.kill(other.pid!,0),true)
})

if(windows)test('系统回收保持原管道且不阻塞其他任务，只在这次收尾工具终止后上报退出',async t=>{
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),pid:321,exitCode:null,signalCode:null})
  const reaper=new EventEmitter()
  const env={SystemRoot:process.env.SystemRoot}
  const launched:string[][]=[]
  // 两个进程都是内存对象，只有声明的本轮编号可进入回收参数。不得真的启动或终止系统程序。
  t.mock.method(cp,'spawn',(_path:string,args:string[])=>{launched.push(args);return launched.length===1?child:reaper})
  t.mock.method(cp,'spawnSync',()=>assert.fail('不得同步阻塞其他原生回执'))
  const owner=startCli({...client(),env},stdioArgs,tmpdir())
  owner.stop()
  owner.stop()
  assert.deepEqual(launched,[stdioArgs,['/PID','321','/T','/F']])
  let done=false
  void owner.exited.then(()=>{done=true})
  child.emit('close')
  await new Promise<void>(resolve=>setImmediate(resolve))
  assert.ok(!done&&!child.stdin.destroyed&&!child.stdout.destroyed)
  reaper.emit('close',0)
  await owner.exited
  assert.ok(child.stdin.destroyed&&child.stdout.destroyed)
  assert.equal(launched.length,2)
})
