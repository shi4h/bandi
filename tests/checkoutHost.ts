import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {test,type TestContext} from 'node:test'
import {CheckoutHost,type CheckoutWire} from '../desktop/checkoutHost'
import {ExitWindow} from '../desktop/exitWindow'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {ManualTerminals,type TerminalBinding} from '../desktop/manualTerminal'
import type {CheckoutAnswer,CheckoutCommand} from '../shared/checkout'
import type {TerminalAnswer,TerminalCommand,TerminalEvent,TerminalView} from '../shared/manualTerminal'
import type {OrgView} from '../shared/org'

type Host=ConstructorParameters<typeof CheckoutHost>[0]
type Handler=Parameters<Host['ipc']['handle']>[1]
type Reply=Awaited<ReturnType<Host['ask']>>
type Request={wire:CheckoutWire,finish:(reply:Reply)=>void}

/** 只登记内存中的虚构会话。不创建目录、伪终端或真实窗口，同名位置故意用不同资源号区分。 */
function sample(scopeId:string=randomUUID()):TerminalView{
  return {scopeId,sessionId:randomUUID(),resourceId:randomUUID(),status:'running',initialPath:'虚构位置',cols:80,rows:16}
}

/** 模拟用户对既有会话的输入。标记仅供断言未被传入服务，测试不调用任何真实命令。 */
function key({scopeId,resourceId,sessionId}:TerminalView){
  return {kind:'input',scopeId,resourceId,sessionId,data:'仅供手动输入核对'} as const
}

/** 模拟主窗请求，显式取出本次回执控制器。测试决定返回顺序，不用定时等待碰撞竞态。 */
function service(){
  const waiting:Request[]=[]
  const ask:Host['ask']=wire=>new Promise(finish=>waiting.push({wire,finish}))
  /** 对照服务真正收到的意图构造回执，授权响应不包含任何键盘输入。 */
  function take(){
    const pending=waiting.shift()
    assert.ok(pending,'应有一个等待核对的请求')
    const {wire,finish}=pending
    const origin=wire.op==='checkout'?wire.checkout:wire.grant
    const checkout={viewId:origin.viewId}
    return {wire,reply:(extra:Partial<Reply>={})=>finish({requestId:wire.requestId,checkout,...extra})}
  }
  return {ask,take,waiting}
}

/** 假窗口只拥有宿主实际使用的事件、输出和关闭能力。除 Electron 复杂对象的边界转换外，沿用生产请求类型。 */
function ports(){
  const handlers=new Map<string,Handler>()
  const ipc:Host['ipc']={handle:(name,action)=>handlers.set(name,action)}
  const frame={} as Parameters<Host['check']>[0]
  const check:Host['check']=event=>assert.equal(event,frame)
  const sent:TerminalEvent[]=[]
  const webContents=Object.assign(new EventEmitter(),{
    send:(name:string,event:TerminalEvent|string)=>{
      if(name==='inspect-drafts')return webContents.emit('survey',event)
      assert.equal(name,'manual-output')
      assert.notEqual(typeof event,'string')
      sent.push(event as TerminalEvent)
    }
  })
  // 不启动 Electron。将窗口自身的 close 事件和宿主主动再次关闭的调用分开观察。
  const state={choice:0,prompts:0,closed:0}
  const dialog={showMessageBoxSync:()=>{state.prompts++;return state.choice}}
  const owner=Object.assign(new EventEmitter(),{webContents,isDestroyed:()=>false,setEnabled:()=>{},close:()=>{state.closed++}})
  /** 只经安装在假 IPC 的真实入口调用宿主，禁止绕过命令解析与窗口复核。 */
  function invoke(name:string,command:TerminalCommand|CheckoutCommand){
    const handler=handlers.get(name)
    assert.ok(handler)
    return handler(frame,command)
  }
  const terminal=(cmd:TerminalCommand):Promise<TerminalAnswer>=>invoke('manual-terminal',cmd)
  const checkout=(cmd:CheckoutCommand):Promise<CheckoutAnswer>=>invoke('checkout',cmd)
  return {window:owner as unknown as Host['window'],owner,check,ipc,dialog,state,sent,terminal,checkout}
}

/** 拦截原生管理器方法。仍走构造时提供给会话的输出回调，保证切页、撤权和失联判断均在真实宿主执行。 */
function terminals(t:TestContext,existing:TerminalView[]){
  const revoked:string[]=[],delivered:TerminalCommand[]=[]
  const active=new Set(existing)
  let sequence=0
  let push:((event:TerminalEvent)=>void)|undefined
  /** 一次模拟输出对应唯一序号，未捕获宿主专属通道说明测试还未真正完成项目查看。 */
  function output(session:TerminalView){
    assert.ok(push)
    push({session,sequence:++sequence,data:'虚构输出'})
  }
  t.mock.method(ManualTerminals.prototype,'handle',function(this:ManualTerminals,cmd:TerminalCommand,binding?:TerminalBinding){
    // 只借用构造注入的回调。获取本范围标签不代表创建了真实进程，也不会检查磁盘路径。
    push=this['owner'].emit
    if(cmd.kind==='list')return {sessions:[...active].filter(item=>item.scopeId===cmd.scopeId)}
    delivered.push(cmd)
    assert.equal(binding?.resourceId,cmd.resourceId)
    return {session:existing.find(row=>row.resourceId===cmd.resourceId)}
  })
  t.mock.method(ManualTerminals.prototype,'revoke',(scopeId:string,resourceId:string)=>{
    const prior=[...active].find(item=>item.scopeId===scopeId&&item.resourceId===resourceId)
    assert.ok(prior)
    // 模拟在恢复订阅前的最后一段输出，验明宿主不会先开通道再清旧根。
    output(prior)
    active.delete(prior)
    revoked.push(resourceId)
  })
  t.mock.method(ManualTerminals.prototype,'count',()=>active.size)
  return {revoked,delivered,output}
}

/** 装配独立主窗，模拟当前服务明确返回的有效资源集合。未提供在绑清单不能当作空清单。 */
function fixture(t:TestContext,existing:TerminalView[]){
  const io=ports(),requests=service(),observed=terminals(t,existing)
  const host=new CheckoutHost({profile:'虚构位置',window:io.window,ipc:io.ipc,check:io.check,ask:requests.ask})
  // 走同一合并退出流程。此处固定窗口与服务都没有额外工作，只改变终端是否存在及其退出回执。
  const closing=new ExitWindow({primary:()=>io.window,terminals:()=>host,dialog:io.dialog,
    read:async()=>({unsettled:false,impact:{reserved:0,running:0,stopping:0,queued:0,paused:0,unknown:0,
      decisions:0,approvals:0,operations:0,unknownOperations:0,exports:0}})})
  io.owner.webContents.on('survey',id=>closing.receive(io.window,id,{
    personal:0,organization:0,plan:0,document:0,queue:0,decision:0,reply:0,submitting:0}))
  closing.bind(io.window)
  /** 同项目每次进入均使用新查看号，调用方可指定前次解绑之后的新修订。 */
  async function enter(scopeId:string,resources:string[],revision=1){
    const viewId=randomUUID()
    const opening=io.checkout({kind:'begin',scopeId,viewId,revision})
    requests.take().reply({resources})
    assert.deepEqual(await opening,{viewId})
    return {scopeId,viewId,revision}
  }
  return {...io,...requests,...observed,host,enter}
}

test('延迟拒绝期间既不推送也不接受按键，成功授权只向服务发送资源标识',async t=>{
  const a=sample(),b=sample()
  const f=fixture(t,[a,b])
  await f.enter(a.scopeId,[a.resourceId])
  f.output(a)
  assert.equal(f.sent.length,1)
  // 进入另一项目的请求可能遭拒。在结果返回前，新旧范围的后台终端都不得向当前窗口推送。
  const viewId=randomUUID(),pending=f.checkout({kind:'begin',scopeId:b.scopeId,viewId,revision:1})
  const delayed=f.take()
  f.output(a)
  f.output(b)
  assert.equal((await f.terminal(key(b))).error,'SCOPE_DENIED')
  assert.equal(f.waiting.length,0)
  delayed.reply({checkout:{viewId,error:'SCOPE_DENIED'}})
  assert.equal((await pending).error,'SCOPE_DENIED')
  f.output(b)
  assert.equal(f.sent.length,1)
  assert.equal(f.delivered.length,0)
  // 重新明确授权后才允许本人输入。逐字段核对服务收到的请求，不能夹带按键或整个会话对象。
  const origin=await f.enter(b.scopeId,[b.resourceId])
  const input=f.terminal(key(b))
  const grant=f.take()
  assert.deepEqual(grant.wire,{op:'checkout.grant',requestId:grant.wire.requestId,grant:{...origin,resourceId:b.resourceId}})
  grant.reply({binding:{scopeId:b.scopeId,resourceId:b.resourceId,path:'虚构位置',identity:'虚构身份'}})
  assert.equal((await input).session?.sessionId,b.sessionId)
  assert.deepEqual(f.delivered,[key(b)])
})

test('重开工作空间清除订阅，同一项目重进也不能兑现上一页的迟到授权',async t=>{
  const a=sample()
  const f=fixture(t,[a])
  await f.enter(a.scopeId,[a.resourceId])
  const input=f.terminal(key(a)),late=f.take()
  // 直接模拟主进程接到 workspace.open 时执行的宿主重置。这里不加载应用入口或启动业务进程。
  f.host.reset()
  f.output(a)
  assert.equal(f.sent.length,0)
  await f.enter(a.scopeId,[a.resourceId])
  late.reply({binding:{scopeId:a.scopeId,resourceId:a.resourceId,path:'虚构位置',identity:'虚构身份'}})
  assert.equal((await input).error,'SCOPE_DENIED')
  assert.deepEqual(f.delivered,[])
  // 原项目新的本人查看能正常接收输出，主窗真正重载时监听器也须同步断开。
  f.output(a)
  f.owner.webContents.emit('did-start-loading')
  f.output(a)
  assert.equal(f.sent.length,1)
})

test('其他项目不打断查看，同项目草稿推进修订时通知刷新且不结束终端',async t=>{
  const a=sample(),b=sample()
  const f=fixture(t,[a])
  await f.enter(a.scopeId,[a.resourceId])
  /** 用成功保存后返回的实际修订测试通知范围，只有新修订能撤销原页，不能传递另一份草稿。 */
  function save(scopeId:string,revision:number) {
    const requestId=randomUUID()
    const scope={id:scopeId,name:'演练项目',kind:'project',revision,leadId:null,leadRevision:1} as const
    const view:OrgView={scope,scopes:[],bots:[],posts:[],resources:[],work:[],terms:[],cards:[]}
    return f.host.changed({op:'draft',requestId,scopeId,revision:1,postId:randomUUID(),body:'虚构内容',override:''},
      {requestId,view})
  }
  assert.equal(save(b.scopeId,2),undefined)
  assert.equal(save(a.scopeId,1),undefined)
  f.output(a)
  assert.equal(f.sent.length,1)
  // 通知发出前就必须撤掉旧输出，重新核对相同绑定才允许拿原会话。
  assert.equal(save(a.scopeId,2),a.scopeId)
  f.output(a)
  assert.equal(f.sent.length,1)
  assert.equal((await f.terminal(key(a))).error,'SCOPE_DENIED')
  await f.enter(a.scopeId,[a.resourceId],2)
  f.output(a)
  assert.equal(f.sent.length,2)
  assert.deepEqual(f.revoked,[])
})

test('解绑回执不明只撤下同项目查看，核实前不代替用户结束或恢复进程',async t=>{
  const a=sample(),b=sample()
  const f=fixture(t,[a,b])
  await f.enter(a.scopeId,[a.resourceId])
  assert.equal(f.host.reset(b.scopeId),undefined)
  f.output(a)
  assert.equal(f.sent.length,1)
  // 同范围失联时不把上一份绑定继续当作授权，核销要等下一次明确读取。
  assert.equal(f.host.reset(a.scopeId),a.scopeId)
  f.output(a)
  assert.equal(f.sent.length,1)
  assert.equal((await f.terminal(key(a))).error,'SCOPE_DENIED')
  assert.deepEqual(f.revoked,[])
})

test('取消关窗仅中断在途输入和缩放，保留会话且只交付重新核权的新按键',async t=>{
  const a=sample(),f=fixture(t,[a])
  const {scopeId,resourceId,sessionId}=a
  const binding={scopeId,resourceId,path:'虚构位置',identity:'虚构身份'}
  await f.enter(scopeId,[resourceId])
  // 模拟同一会话的两个独立请求跨过关闭核对。取消后旧核权仍不能恢复发送资格。
  const input=f.terminal(key(a)),first=f.take()
  const size=f.terminal({kind:'resize',scopeId,resourceId,sessionId,cols:90,rows:18}),second=f.take()
  f.owner.emit('close',{preventDefault:()=>{}})
  // 关闭期间拒绝新输入，不发送核权请求。其他项目始终是越权，不得被临时中断掩盖。
  const blocked=f.terminal(key(a)),foreign=f.terminal(key(sample()))
  assert.equal(f.waiting.length,0)
  await nextTurn()
  assert.equal(f.state.prompts,1)
  assert.equal(f.state.closed,0)
  // 先回缩放，再回按键。两份成功核权都只说明原会话仍有效，不能替代用户的新输入。
  second.reply({binding})
  first.reply({binding})
  assert.equal((await input).error,'CLOSE_INTERRUPTED')
  assert.equal((await size).error,'CLOSE_INTERRUPTED')
  assert.equal((await blocked).error,'CLOSE_INTERRUPTED')
  assert.equal((await foreign).error,'SCOPE_DENIED')
  assert.deepEqual(f.delivered,[])
  assert.deepEqual(f.revoked,[])
  // 主动刷新应能取得原标签，只有明确新键才可再次送达；不允许补发或重建进程。
  const list=f.terminal({kind:'list',scopeId})
  f.take().reply()
  assert.deepEqual((await list).sessions,[a])
  const fresh={...key(a),data:'取消后新键'}
  const next=f.terminal(fresh)
  f.take().reply({binding})
  assert.equal((await next).session?.sessionId,sessionId)
  assert.deepEqual(f.delivered,[fresh])
  assert.equal(f.waiting.length,0)
})

test('关窗核对与真实撤权重叠时仍报告原拒绝，目录替换仍撤销旧会话',async t=>{
  const a=sample(),f=fixture(t,[a])
  const {viewId}=await f.enter(a.scopeId,[a.resourceId])
  const denied=f.terminal(key(a)),first=f.take()
  const changed=f.terminal(key(a)),second=f.take()
  // 关闭期间服务已经明确拒绝本次授权，取消关窗不能把失效目录恢复成可用状态。
  f.host.beginClose()
  first.reply({checkout:{viewId,error:'SCOPE_DENIED'}})
  assert.equal((await denied).error,'SCOPE_DENIED')
  f.host.cancelClose()
  second.reply({checkout:{viewId,error:'SOURCE_CHANGED'}})
  assert.equal((await changed).error,'SOURCE_CHANGED')
  assert.deepEqual(f.revoked,[a.resourceId])
  assert.deepEqual(f.delivered,[])
})

test('首次打开仍待授权时关闭主窗，即便窗口尚未销毁也不允许迟到回执启动进程',async t=>{
  const {scopeId,resourceId}=sample()
  const f=fixture(t,[])
  await f.enter(scopeId,[resourceId])
  const opening=f.terminal({kind:'open',scopeId,resourceId,cols:80,rows:16})
  const late=f.take()
  // 活动数量为零时不会弹终止确认，回执仍可能在 close 与 closed 之间到达。
  f.owner.emit('close',{preventDefault:()=>{}})
  await nextTurn()
  assert.equal(f.state.prompts,0)
  assert.equal(f.state.closed,1)
  late.reply({binding:{scopeId,resourceId,path:'虚构位置',identity:'虚构身份'}})
  assert.equal((await opening).error,'CLOSE_INTERRUPTED')
  assert.equal(f.delivered.length,0)
})

test('运行中关窗取消不结束进程，确认后须等实际退出，未核实时仍保留主窗',async t=>{
  const a=sample()
  const f=fixture(t,[a])
  await f.enter(a.scopeId,[a.resourceId])
  // 两次明确确认对应两次独立的退出核实。没有回执时不放行关闭，也不重发终止。
  let complete!:(success:boolean)=>void
  const shutdown=t.mock.method(ManualTerminals.prototype,'shutdown',()=>new Promise<boolean>(resolve=>{complete=resolve}))
  const preventDefault=t.mock.fn()
  const close=()=>f.owner.emit('close',{preventDefault})
  close()
  await nextTurn()
  assert.equal(preventDefault.mock.callCount(),1)
  assert.equal(shutdown.mock.callCount(),0)
  // 重复关闭不能叠加询问。等待退出时连新授权请求都不应发出。
  f.state.choice=1
  close()
  close()
  await nextTurn()
  assert.equal(f.state.prompts,2)
  assert.equal(shutdown.mock.callCount(),1)
  assert.equal((await f.terminal(key(a))).error,'CLOSE_INTERRUPTED')
  assert.equal(f.waiting.length,0)
  // 确认未成功时提示并保留窗口，不允许用用户上一次的同意自动再次尝试。
  complete(false)
  await nextTurn()
  assert.equal(f.state.closed,0)
  assert.equal(f.state.prompts,3)
  close()
  await nextTurn()
  assert.equal(shutdown.mock.callCount(),2)
  // 只有这一轮已核实退出才可以主动关闭窗口。
  assert.equal(f.state.closed,0)
  complete(true)
  await nextTurn()
  assert.equal(f.state.closed,1)
})

test('解绑回执丢失后只在重新核实资源时撤销原会话，不误停同项目或其他项目的有效会话',async t=>{
  const a=sample(),b=sample(a.scopeId),c=sample()
  const f=fixture(t,[a,b,c])
  await f.enter(a.scopeId,[a.resourceId,b.resourceId])
  // 模拟服务已提交解绑、响应丢失。失联只封闭通道，缺失清单不能用于推断全部资源都已解绑。
  f.host.reset()
  const retry=f.checkout({kind:'begin',scopeId:a.scopeId,viewId:randomUUID(),revision:2})
  f.take().reply()
  assert.equal((await retry).error,'OFFLINE')
  f.output(a)
  assert.deepEqual(f.revoked,[])
  // 有完整清单后仅核销原资源。撤销过程中最后一段积压输出不得送出。
  await f.enter(a.scopeId,[b.resourceId],2)
  assert.deepEqual(f.revoked,[a.resourceId])
  assert.equal(f.sent.length,0)
  f.output(b)
  f.output(c)
  assert.deepEqual(f.sent.map(event=>event.session.sessionId),[b.sessionId])
  const list=f.terminal({kind:'list',scopeId:a.scopeId})
  f.take().reply()
  assert.deepEqual((await list).sessions,[b])
})
