import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {existsSync,linkSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {discoverWindowsClients} from '../desktop/providers/windowsClients'

const windows={skip:process.platform!=='win32'}
type Call={file:string;args:string[];options:{env:NodeJS.ProcessEnv;cwd:string;shell:boolean;windowsHide:boolean}}
const codex='node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
const gemini='node_modules/@google/gemini-cli/bundle/gemini.js'

/** 只在新建的测试根下生成无执行能力的普通文件，便于在版本查询前后独立替换。 */
function stub(root:string,name:string) {
  const path=join(root,name)
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,'虚构版本')
  return path
}

/** 建立当例 Windows 登录根、系统目录与虚构安装，替换进程启动器。仅操作本例生成的目录，结束即还原环境。 */
function fixture(t:TestContext) {
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-clients-'))
  const old=process.env
  t.after(()=>{process.env=old;rmSync(root,{recursive:true,force:true})})
  const user=join(root,'user'),app=join(user,'roaming'),local=join(user,'local'),system=join(root,'windows')
  const npm=join(app,'npm'),agy=join(local,'agy','bin'),programs=join(root,'Program Files'),node=join(programs,'nodejs')
  for(const dir of [npm,agy,node,join(system,'System32')])mkdirSync(dir,{recursive:true})
  // 不展开宿主环境。假代理、密钥、凭据路径和 Node 加载器均应在两个子进程环境中缺席。
  process.env={SystemRoot:system,ProgramFiles:programs,USERPROFILE:user,APPDATA:app,LOCALAPPDATA:local,
    PATH:[npm,agy,node].join(';'),TMP:root,TEMP:root,NODE_OPTIONS:'虚构',HTTP_PROXY:'虚构',HTTPS_PROXY:'虚构',
    OPENAI_BASE_URL:'虚构',OPENAI_API_KEY:'虚构',GEMINI_API_KEY:'虚构',GOOGLE_APPLICATION_CREDENTIALS:'虚构',CODEX_HOME:'虚构'}
  const calls:Call[]=[]
  const probe=t.mock.method(childProcess,'spawnSync',(file:string,args:string[],options:Call['options'])=>{
    calls.push({file,args,options})
    const stdout=file.endsWith('node.exe')?(args.length===2?'0.66.0':'v20.19.5'):
      file.endsWith('codex.exe')?'codex-cli 0.180.0-alpha.5.1':'1.6.4'
    return {status:0,stdout:stdout+'\r\n',stderr:''}
  })
  return {root,user,local,system,app,npm,agy,node,programs,calls,probe}
}

test('Windows 客户端只从对应安装根直接取版本，版本查询和业务环境分别收窄',windows,t=>{
  const f=fixture(t)
  const engine=stub(f.npm,codex),review=stub(f.agy,'agy.exe'),host=stub(f.node,'node.exe'),script=stub(f.npm,gemini)
  const clients=discoverWindowsClients()
  assert.deepEqual(Array.from(clients.keys()),['Codex','Antigravity','Gemini'])
  assert.deepEqual(f.calls.map(c=>[c.file,...c.args]),[
    [engine,'--version'],[review,'--version'],[host,'--version'],[host,script,'--version']])
  // 真实程序不可在原用户目录运行版本检测，且不得读取当前项目的脚本、设置与历史。
  for(const {options:{env,cwd,shell,windowsHide}} of f.calls) {
    assert.equal(shell,false)
    assert.equal(windowsHide,true)
    assert.equal(dirname(cwd),f.root)
    assert.equal(existsSync(cwd),false)
    for(const key of ['USERPROFILE','HOME','LOCALAPPDATA','APPDATA','TEMP','TMP','TMPDIR'])assert.equal(env[key],cwd)
    assert.equal(env.PATH,join(f.system,'System32'))
    assert.ok(!Object.values(env).includes('虚构'))
  }
  // 业务会话由原客户端自管登录，仅可取得必要目录，不能继承调用方提供的终点或凭据。
  for(const [name,client] of clients) {
    assert.ok(client.current())
    assert.equal(client.engine,name)
    assert.deepEqual(client.prefix??[],name==='Gemini'?[script]:[])
    assert.deepEqual(client.env,{SystemRoot:f.system,USERPROFILE:f.user,HOME:f.user,LOCALAPPDATA:f.local,APPDATA:f.app,
      PATH:join(f.system,'System32'),NO_COLOR:'1',...(name==='Gemini'?{GEMINI_CLI_NO_RELAUNCH:'1'}:{})})
  }
  assert.deepEqual([...clients.values()].map(c=>c.version),['0.180.0-alpha.5.1','1.6.4','0.66.0'])
})

test('Windows 未登记根、网络目录、包装器或当前目录不得触发探测',windows,t=>{
  const f=fixture(t),other=join(f.root,'other')
  for(const name of [codex,gemini,'node.exe','codex.exe','agy.exe'])stub(other,name)
  for(const name of ['agy.cmd','agy.ps1','agy.bat'])stub(f.agy,name)
  for(const name of ['codex.cmd','gemini.cmd','gemini.exe'])stub(f.npm,name)
  // 即使安装根含有包装器，也不能借用 PATH 后续同名程序或解析命令内容。
  process.env.PATH=[other,'','.','..','C:bin','\\\\test.invalid\\bin',f.agy,f.npm,f.npm+'\\..\\npm'].join(';')
  assert.equal(discoverWindowsClients().size,0)
  assert.equal(f.calls.length,0)
})

test('Windows NVM 仅认原管理目录的版本目标，静默换版立即失效',windows,t=>{
  const f=fixture(t),home=join(f.root,'nvm'),link=join(f.root,'active'),version=join(home,'v20.19.5')
  const file=stub(version,codex),entry=stub(version,gemini)
  stub(version,'node.exe')
  symlinkSync(version,link,'junction')
  Object.assign(process.env,{NVM_HOME:home,NVM_SYMLINK:link,PATH:[home,link].join(';')})
  const clients=discoverWindowsClients()
  assert.equal(clients.get('Codex')?.file,file)
  assert.deepEqual(clients.get('Gemini')?.prefix,[entry])
  // 链接若被切到非本管理目录，即使有同名程序也不能重用旧资格或重新探测。
  unlinkSync(link)
  const other=join(f.root,'other','v20.19.5')
  stub(other,codex)
  symlinkSync(other,link,'junction')
  assert.equal(clients.get('Codex')!.current(),false)
  assert.equal(clients.get('Gemini')!.current(),false)
  assert.equal(discoverWindowsClients().size,0)
  assert.equal(f.calls.length,3)
})

test('Windows 同路径同大小替换、文件夹重定向和硬链接均不能沿用核对',windows,t=>{
  const f=fixture(t),file=stub(f.npm,codex),entry=stub(f.npm,gemini),host=stub(f.node,'node.exe')
  const clients=discoverWindowsClients()
  renameSync(file,file+'.old')
  stub(f.npm,codex)
  assert.equal(clients.get('Codex')!.current(),false)
  // Node 或脚本任一替换都必须失效，不能凭另一项保持原版本继续。
  writeFileSync(entry,'虚构更新的脚本')
  assert.equal(clients.get('Gemini')!.current(),false)
  const refreshed=discoverWindowsClients().get('Gemini')!
  linkSync(host,host+'.copy')
  assert.equal(refreshed.current(),false)
  renameSync(f.npm,f.npm+'-old')
  symlinkSync(f.npm+'-old',f.npm,'junction')
  assert.equal(discoverWindowsClients().size,0)
})

test('Windows 异常输出、进程超时和查询期间换程序均不能被视为安装成功',windows,t=>{
  const f=fixture(t),file=stub(f.agy,'agy.exe')
  const ok={status:0,stdout:'1.6.4',stderr:''}
  for(const bad of [{status:1},{error:Error('虚构')},{signal:'SIGTERM'},{stderr:'虚构'},
    {stdout:'codex-cli 1.6.4'},{stdout:'1.6.4\n1.6.5'},{stdout:'1.6'},{stdout:'1.6.4 附加内容'}]) {
    f.probe.mock.mockImplementationOnce(()=>({...ok,...bad}))
    assert.equal(discoverWindowsClients().size,0)
  }
  f.probe.mock.mockImplementationOnce(()=>{writeFileSync(file,'更换后的虚构程序');return ok})
  assert.equal(discoverWindowsClients().size,0)
  delete process.env.USERPROFILE
  assert.equal(discoverWindowsClients().size,0)
  assert.equal(f.calls.length,0)
})

test('Windows Store 只检查固定发行者的应用资源目录，不探测相似包',windows,t=>{
  const f=fixture(t),store=join(f.programs,'WindowsApps')
  const known=join(store,'OpenAI.Codex_1.2.3.4_x64__2p2nqsd0c76g0','app','resources')
  const other=join(store,'OpenAI.Codex_1.2.3.4_x64__other','app','resources')
  stub(other,'codex.exe')
  const file=stub(known,'codex.exe')
  process.env.PATH=[other,known].join(';')
  assert.equal(discoverWindowsClients().get('Codex')?.file,file)
  assert.deepEqual(f.calls.map(call=>call.file),[file])
})

test('Windows Gemini 包与运行时分别核验，npm 同名 Node 和错误版本不能启动脚本',windows,t=>{
  const f=fixture(t)
  stub(f.npm,gemini)
  stub(f.npm,'node.exe')
  assert.equal(discoverWindowsClients().size,0)
  assert.equal(f.calls.length,0)
  // 真实宿主须先返回 Node 格式的版本，不能以 Gemini 版本或包装器输出替代。
  stub(f.node,'node.exe')
  f.probe.mock.mockImplementationOnce(()=>({status:0,stdout:'0.66.0',stderr:''}))
  assert.equal(discoverWindowsClients().size,0)
  assert.equal(f.probe.mock.callCount(),1)
})
