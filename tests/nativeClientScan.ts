import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {EventEmitter} from 'node:events'
import {existsSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {PassThrough} from 'node:stream'
import {test,type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {initializeOrg} from '../desktop/orgRecords'
import {directory} from '../desktop/projectIndex'
import {MacCli} from '../desktop/providers/macCli'
import {ProviderInstances} from '../desktop/providers/registry'
import {discoverWindowsClientsAsync} from '../desktop/providers/windowsClients'
import {Records} from '../desktop/records'
import {draftLineBreak} from '../src/useDraftLineBreak'

const windows={skip:process.platform!=='win32'}

test('切换客户端前的换行只改选区，光标按输入框的字符位置恢复，满额时只可替换已选内容',()=>{
  const field={value:'甲🌼乙',selectionStart:1,selectionEnd:3,maxLength:64000}
  assert.deepEqual(draftLineBreak(field),{body:'甲\n乙',caret:2})
  assert.deepEqual(draftLineBreak({...field,selectionStart:3}),{body:'甲🌼\n乙',caret:4})
  // 先判断替换后的总长，不能用一个有效的快捷键生成服务拒收的超长正文。
  const full={...field,value:'甲'.repeat(64000),selectionStart:64000,selectionEnd:64000}
  assert.equal(draftLineBreak(full),undefined)
  assert.deepEqual(draftLineBreak({...full,selectionStart:63999}),{body:'甲'.repeat(63999)+'\n',caret:64000})
})

/** 只有内存事件，没有操作系统进程。按用例控制回执顺序、超时和退出后的迟到输出。 */
class VersionProcess extends EventEmitter {
  stdout=new PassThrough()
  stderr=new PassThrough()
  exitCode:number|null=null
  signalCode:string|null=null
  killed=false

  /** 记录是否在期限或输出不合格时主动终止。迟到的 close 由用例另发。 */
  kill() {
    this.killed=true
    this.emit('close',null,'SIGTERM')
    return true
  }

  /** 回执与进程退出分开，便于模拟在查询中途替换程序、过期后仍回报旧版本。 */
  answer(raw:string) {
    this.stdout.emit('data',Buffer.from(raw+'\r\n'))
    this.exitCode=0
    this.emit('close',0,null)
  }
}

type Call={file:string;args:string[];options:childProcess.SpawnOptions;child:VersionProcess}

/** 在新建临时根伪造安装入口及用户配置，用进程替身记录所有参数。禁止访问本机客户端、原工作区及真实账号。 */
function setup(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-probe-')),origin=directory(root)
  const previous=process.env,profile=join(root,'profile'),system=join(root,'windows'),user=join(root,'user')
  const bin=join(user,'.local','bin'),local=join(user,'local'),npm=join(user,'npm'),programs=join(root,'Program Files')
  const node=join(programs,'nodejs'),unknown=join(root,'unknown')
  for(const folder of [profile,bin,local,npm,node,unknown,join(system,'System32')])mkdirSync(folder,{recursive:true})
  // 不继承当前客户端配置。故意放入不可信搜索项、包装器、令牌和加载参数，验证它们不会进入子进程。
  process.env={USERPROFILE:user,APPDATA:user,LOCALAPPDATA:local,SystemRoot:system,ProgramFiles:programs,
    PATH:[unknown,bin,npm,node].join(';'),TMP:root,TEMP:root,OPENAI_API_KEY:'虚构',NODE_OPTIONS:'虚构',HTTP_PROXY:'虚构'}
  let opened:Records|undefined
  t.after(async()=>{
    process.env=previous
    // Windows 仍持有附加库的文件句柄时不能清理目录。先结束本批空调度，再关闭这一个新库。
    await opened?.agents?.close()
    opened?.db.close()
    assert.equal(dirname(root),parent)
    assert.equal(directory(root).identity,origin.identity)
    rmSync(root,{recursive:true,force:true})
  })
  const calls:Call[]=[]
  const sync=t.mock.method(childProcess,'spawnSync',()=>{throw Error('SYNC')})
  t.mock.method(childProcess,'spawn',(file:string,args:string[],options:childProcess.SpawnOptions)=>{
    const child=new VersionProcess()
    calls.push({file,args,options,child})
    return child
  })
  /** 安装项只是不可执行的普通文本。测试只在指定的全新父目录里独占创建文件。 */
  function stub(base:string,name:string) {
    const path=join(base,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,'虚构版本',{flag:'wx'})
    return path
  }
  stub(unknown,'codex.exe')
  stub(bin,'agy.cmd')
  const codex=stub(bin,'codex.exe')
  /** 一并初始化正式的空工作库和设置入口。首启本身不得检测版本、发题或写默认选择。 */
  function open() {
    const records=new Records(profile,{nativeWork:true,chatIsolation:true,initialize:initializeOrg})
    opened=records
    const providers=new ProviderInstances(),tools=new MacCli(records,providers,profile)
    assert.equal(sync.mock.callCount(),0)
    assert.equal(calls.length,0)
    return {records,providers,tools}
  }
  return {root,profile,system,bin,npm,node,codex,calls,stub,open,sync}
}

test('Windows 启动后本地库不等待版本。首批查询合并，三个引擎并行，固定脚本仍须先核实宿主',windows,async t=>{
  const f=setup(t)
  const agy=f.stub(f.bin,'agy.exe'),host=f.stub(f.node,'node.exe')
  const entry=f.stub(f.npm,'node_modules/@google/gemini-cli/bundle/gemini.js')
  const {tools,records,providers}=f.open()
  const first=tools.windowSettings('list'),again=tools.windowSettings('list')
  // 三项尚未回复，业务库和同步读取仍能工作。未核准时禁止借现存的同名配置发出任务。
  assert.deepEqual(f.calls.map(call=>call.file),[f.codex,agy,host])
  assert.deepEqual(tools.settings('list').versions,{})
  assert.equal(tools.workspace('Codex'),undefined)
  assert.equal((await tools.windowSettings('Codex')).busy,true)
  assert.equal(existsSync(join(f.profile,'personal-engine.json')),false)
  // Node 版本通过后才允许固定脚本。按相反顺序回执也应保留设置里的稳定顺序。
  f.calls[2].child.answer('v20.19.5')
  await setImmediate()
  assert.deepEqual(f.calls[3].args,[entry,'--version'])
  f.calls[3].child.answer('0.66.0')
  f.calls[1].child.answer('1.6.4')
  f.calls[0].child.answer('codex-cli 0.180.0-alpha.5.1')
  const answer=await first
  assert.deepEqual(await again,answer)
  assert.deepEqual(Object.keys(answer.versions),['Codex','Antigravity','Gemini'])
  assert.equal(answer.choice,'')
  assert.equal(providers.list(records.identity().scopeId).length,0)
  // 版本检测隔离于真实登录目录，没有交互输入、代理、加载参数，也绝不能从普通搜索项取得包装脚本。
  assert.equal(f.calls.length,4)
  for(const {file,args,options} of f.calls) {
    assert.deepEqual(args,file===host&&args.length===2?[entry,'--version']:['--version'])
    assert.equal(options.shell,false)
    assert.equal(options.windowsHide,true)
    assert.deepEqual(options.stdio,['ignore','pipe','pipe'])
    const cwd=String(options.cwd)
    assert.equal(dirname(cwd),f.root)
    assert.equal(existsSync(cwd),false)
    assert.equal(options.env?.PATH,join(f.system,'System32'))
    assert.ok(!Object.values(options.env!).includes('虚构'))
    for(const key of ['USERPROFILE','HOME','APPDATA','LOCALAPPDATA','TMP','TEMP','TMPDIR'])assert.equal(options.env?.[key],cwd)
  }
  assert.equal(f.sync.mock.callCount(),0)
})

test('Windows 已在执行时不扫描，检测期间开始的任务保留原代次。空闲时明确重扫才撤销旧代次',windows,async t=>{
  const f=setup(t),{tools}=f.open()
  let working=false
  tools.watchWorkspace(()=>working)
  const initial=tools.windowSettings('list')
  f.calls[0].child.answer('codex-cli 1.0.0')
  await initial
  await tools.windowSettings('Codex')
  const original=tools.workspace('Codex')!
  assert.equal(original.current(),true)
  // 运行期间主动重扫不会开始新进程。原先的确认仍指向同一个客户端代次。
  working=true
  assert.equal((await tools.windowSettings('scan')).busy,true)
  assert.equal(f.calls.length,1)
  working=false
  const inFlight=tools.windowSettings('scan')
  working=true
  f.calls[1].child.answer('codex-cli 2.0.0')
  const refused=await inFlight
  assert.equal(refused.busy,true)
  assert.equal(refused.versions.Codex,'1.0.0')
  assert.equal(original.current(),true)
  // 没有占用时才替换。扫描与同时读取清单共享一批，旧确认即使同名也不能沿用。
  working=false
  const scan=tools.windowSettings('scan'),same=tools.windowSettings('list')
  f.calls[2].child.answer('codex-cli 3.0.0')
  assert.equal((await scan).versions.Codex,'3.0.0')
  assert.deepEqual(await same,await scan)
  assert.equal(original.current(),false)
  assert.equal(f.calls.length,3)
})

test('Windows 并行等待期间更新了较早返回的程序或 Node 入口，均不得注册，其他引擎仍可用',windows,async t=>{
  const f=setup(t)
  f.stub(f.bin,'agy.exe')
  f.stub(f.node,'node.exe')
  const entry=f.stub(f.npm,'node_modules/@google/gemini-cli/bundle/gemini.js')
  const pending=discoverWindowsClientsAsync()
  f.calls[0].child.answer('codex-cli 1.0.0')
  // 先允许一个引擎完成，再替换它。另一引擎的脚本在 Node 回复前已经改变，不能尝试启动它。
  await setImmediate()
  writeFileSync(f.codex,'被替换的虚构引擎')
  writeFileSync(entry,'被替换的虚构脚本')
  f.calls[2].child.answer('v20.19.5')
  f.calls[1].child.answer('1.6.4')
  assert.deepEqual(Array.from((await pending).keys()),['Antigravity'])
  assert.equal(f.calls.length,3)
})

test('检查期间以同名目录替换临时登录区，旧版本失效且收尾不删除替换后的内容',windows,async t=>{
  const f=setup(t),pending=discoverWindowsClientsAsync()
  const cwd=String(f.calls[0].options.cwd)
  assert.equal(dirname(realpathSync.native(cwd)),f.root)
  renameSync(cwd,join(f.root,'已移动的检查目录'))
  const file=f.stub(cwd,'替换后的虚构文件')
  // 进程回报格式正确也不能替代对隔离区的最终核对。
  f.calls[0].child.answer('codex-cli 1.0.0')
  assert.equal((await pending).size,0)
  assert.equal(existsSync(file),true)
})

test('Windows 版本查询有整批期限。超时、警告及过长输出终止当前候选，迟到结果不能补为可用',windows,async t=>{
  const f=setup(t)
  f.stub(f.bin,'agy.exe')
  f.stub(f.node,'node.exe')
  f.stub(f.npm,'node_modules/@google/gemini-cli/bundle/gemini.js')
  t.mock.timers.enable({apis:['setTimeout']})
  const pending=discoverWindowsClientsAsync()
  f.calls[1].child.stderr.emit('data',Buffer.from('虚构警告'))
  f.calls[2].child.stdout.emit('data',Buffer.alloc(129,'a'))
  // 第一项无响应。另两项一旦出现异常立即终止，不进入脚本和任何问答通道。
  assert.deepEqual(f.calls.map(call=>call.child.killed),[false,true,true])
  t.mock.timers.tick(6100)
  assert.equal(f.calls[0].child.killed,true)
  f.calls[0].child.answer('codex-cli 1.0.0')
  assert.equal((await pending).size,0)
  assert.equal(f.calls.length,3)
})

test('Windows 退出只停止在途版本检查，限时等待原句柄，晚回执不能重建实例或开启下一候选',windows,async t=>{
  const f=setup(t),{tools,providers,records}=f.open()
  f.stub(f.bin,'agy.exe')
  t.mock.timers.enable({apis:['setTimeout']})
  const pending=assert.rejects(tools.windowSettings('list'),/CLIENT/)
  f.calls[0].child.answer('codex-cli 1.0.0')
  await setImmediate()
  // 模拟第二项已收到停止但始终未交回 close。本次服务不得停止已正常结束的第一个进程。
  const late=f.calls[1].child
  const stop=t.mock.method(late,'kill',()=>true)
  const closed=tools.closeDetection()
  assert.equal(f.calls[0].child.killed,false)
  assert.equal(stop.mock.callCount(),1)
  // 收尾超过限时也不能无限拖住离开。服务停止后清单不再受理，旧结果和原程序均不复用。
  t.mock.timers.tick(310)
  await closed
  await pending
  late.answer('1.6.4')
  assert.equal(providers.list(records.identity().scopeId).length,0)
  await assert.rejects(tools.windowSettings('scan'),/CLIENT/)
  assert.equal(f.calls.length,2)
  assert.equal(stop.mock.callCount(),1)
})
