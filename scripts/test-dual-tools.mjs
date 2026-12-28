import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {isMainThread,parentPort,Worker,workerData} from 'node:worker_threads'

const windows={skip:process.platform!=='win32'&&'本机盘符规则只在 Windows 演练'}
const packaged='C:\\Program Files\\WindowsApps\\OpenAI.Codex_0.0.0.0_x64__TEST_ONLY\\app\\resources'
const packageFolder=dirname(dirname(packaged))

/** 将安装位置映射到本例临时根，可指定模拟包拒绝访问。记录越界尝试，在调用系统前拦截网络或设备路径。 */
function protect(root,denyPackage) {
  const stat=fs.lstatSync,canonical=fs.realpathSync.native
  const outside=[],packages=[]
  /** 仅允许核对虚构根、它的已知父级及虚构文件。虚构的桌面版地址在调用系统前全部映射到本例。 */
  function guard(path) {
    // 系统父目录不在映射中。若先检查它，哪怕吞掉异常后仍能找到文件也会因越界查询而失败。
    if ([packageFolder,dirname(packaged),packaged].includes(path)) {
      packages.push(path)
      if (path===packageFolder&&denyPackage) throw Object.assign(Error('模拟应用包拒绝访问'),{code:'EACCES'})
      return root
    }
    if (path===packaged+'\\codex.exe') return join(root,'虚构甲','codex.exe')
    if (path===root||path.startsWith(root+'\\')||root.startsWith(path+'\\')) return path
    // 其他地址即使只是元数据查询也记作失败，不能被检查器的保守返回掩盖。
    outside.push(true)
    throw Error('超出测试范围')
  }
  // 两类查询都经过映射。虚构安装包仍回报原逻辑名称，不能让临时路径本身造成误判。
  fs.lstatSync=(path,options)=>stat(guard(path),options)
  fs.realpathSync.native=path=>guard(path)===path?canonical(path):path
  return {outside,guard,packages}
}

/** 独立线程只导入新建副本。按指定样本模拟读取中变化，向主线程回报结果和访问范围，不继承真实环境。 */
async function isolated() {
  const {script,archive,change,replace}=workerData
  const opened=[],open=fs.openSync,read=fs.readSync
  const {inspectClients}=await import(pathToFileURL(script).href)
  const root=dirname(dirname(script)),{outside,guard,packages}=protect(root,workerData.denyPackage)
  // 仅观察本次模块的文件描述符。归档与固定的两个程序之外不允许读取任何文件。
  let changed=false,selected
  fs.openSync=(path,flags)=>{
    assert.equal(flags,'r')
    if (path!==archive) {
      opened.push(path)
      assert.ok(/\\(?:codex|agy)\.exe$/.test(path))
    }
    // 只对本例明确指定的程序句柄注入变化，不能影响读取归档或另一款客户端。
    const fd=open(guard(path),flags)
    if (path===change) selected=fd
    return fd
  }
  // 已检查句柄并读到文件头后，再改变本例路径的内容。只核对开头一次会错误地报告旧摘要。
  fs.readSync=(fd,...args)=>{
    const count=read(fd,...args)
    if (!changed&&fd===selected) {
      if (replace) {
        // 新文件与打开的原件字节相同，必须由路径身份重验拦截，单看摘要无法分辨。
        fs.renameSync(change,change+'.old')
        fs.copyFileSync(change+'.old',change,fs.constants.COPYFILE_EXCL)
      } else {
        const writer=open(change,'a')
        try {fs.writeSync(writer,'虚构变化')}
        finally {fs.closeSync(writer)}
      }
      changed=true
    }
    return count
  }
  // 在导入的副本执行前同步文件访问拦截，任何越界都使测试失败。
  syncBuiltinESMExports()
  const report=inspectClients()
  assert.equal(outside.length,0)
  parentPort.postMessage({report,opened,changed,packages})
}

/** 构造带最小 PE 头的虚构字节，只有头部和区分标记，无程序代码，永远不执行。 */
function image(marker){
  const data=Buffer.alloc(2048)
  data.write('MZ')
  data.writeUInt32LE(128,60)
  data.write('PE',128)
  data.writeUInt16LE(0x8664,132)
  data.writeUInt16LE(1,134)
  data.writeUInt16LE(240,148)
  data.writeUInt16LE(0x22,150)
  data.writeUInt16LE(0x20b,152)
  data.write(marker,1024)
  return data
}

/** 每例单独造两份程序基线和同结构的虚构归档，不使用仓库实测摘要、真实客户端或实际搜索路径。 */
function sample(t){
  const root=fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()),'bandi-dual-'))
  const identity=fs.lstatSync(root,{bigint:true})
  t.after(()=>{
    // 仅回收本例仍归自己的临时目录，联接点只移除本例创建的入口。
    const now=fs.lstatSync(root,{bigint:true})
    assert.ok(now.isDirectory()&&!now.isSymbolicLink()&&identity.dev===now.dev&&identity.ino===now.ino)
    fs.rmSync(root,{recursive:true,maxRetries:3})
  })
  for (const name of ['scripts','docs','虚构甲','虚构乙']) fs.mkdirSync(join(root,name))
  const script=join(root,'scripts','dual-tools.mjs'),archive=join(root,'docs','P0-20261226-双引擎终审.json')
  fs.copyFileSync(new URL('./dual-tools.mjs',import.meta.url),script,fs.constants.COPYFILE_EXCL)
  // 采用与实际版本不同的虚构编号，防止返回固定版本或误读本仓文件也能通过。
  const a=join(root,'虚构甲'),b=join(root,'虚构乙')
  const codex=image('甲'),agy=image('乙')
  const hash=data=>createHash('sha256').update(data).digest('hex')
  const proof={policyRevision:'P0-WIN-08',binaries:{'codex.exe':hash(codex),'agy.exe':hash(agy)},
    profiles:[{agentId:'CDX',clientVersion:'0.1.2'},{agentId:'AGY',clientVersion:'0.3.4'}]}
  fs.writeFileSync(archive,JSON.stringify(proof),{flag:'wx'})

  /** 将虚构目录和故障选项交给独立线程，等待它退出后返回记录。主线程不导入检查器或访问本机 PATH。 */
  function inspect(paths,{change,replace=false,denyPackage=false}={}){
    return new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{env:{PATH:paths.join(';')},workerData:{script,archive,change,replace,denyPackage}})
      let result
      worker.once('message',message=>{result=message})
      worker.once('error',reject)
      // 等待子线程退出再允许本例收尾，避免回收临时目录时仍有读取未结束。
      worker.once('exit',code=>code||!result?reject(Error('虚构检查线程没有完成')):resolve(result))
    })
  }
  return {a,b,codex,agy,inspect,archive,proof}
}

if (!isMainThread) await isolated()
else {
  test('DUAL-01 唯一程序命中本例归档，重复目录和同名包装脚本不改变摘要或授予执行',windows,async t=>{
    const {a,b,codex,agy,inspect,proof}=sample(t)
    fs.writeFileSync(join(a,'codex.cmd'),'虚构包装器')
    fs.writeFileSync(join(a,'agy.ps1'),'虚构脚本')
    fs.writeFileSync(join(b,'codex.exe'),codex)
    fs.writeFileSync(join(b,'agy.exe'),agy)
    // 验证独立的版本与证据摘要，不把同名脚本解释为实际入口，也不泄漏任何目录或环境字段。
    const {report,opened}=await inspect([a,b,b+'\\',b.replaceAll('\\','/')])
    assert.deepEqual(opened,[join(b,'codex.exe'),join(b,'agy.exe')])
    const match={status:'matched',defaultEntry:'unknown',admitted:false}
    assert.deepEqual(report,{Codex:{...match,sha256:proof.binaries['codex.exe'],referenceVersion:'0.1.2',version:'0.1.2'},
      Antigravity:{...match,sha256:proof.binaries['agy.exe'],referenceVersion:'0.3.4',version:'0.3.4'}})
  })

  test('DUAL-01 同名两个副本即使字节相同也不选择，另一款摘要不符时不推测当前版本',windows,async t=>{
    const {a,b,codex,inspect}=sample(t)
    for (const dir of [a,b]) fs.writeFileSync(join(dir,'codex.exe'),codex)
    fs.writeFileSync(join(a,'agy.exe'),codex)
    const {report,opened}=await inspect([a,b])
    // 不能因顺序靠前就采信第一份，也不能将同一个摘要跨引擎挪用。
    assert.deepEqual(opened,[join(a,'agy.exe')])
    assert.equal(report.Codex.status,'ambiguous')
    assert.equal(report.Codex.sha256,null)
    assert.equal(report.Antigravity.status,'different')
    for (const client of Object.values(report)) assert.deepEqual([client.version,client.admitted],[null,false])
  })

  test('DUAL-01 相对段、应用别名、目录联接和包装脚本都不能引出对目录外的读取',windows,async t=>{
    const {a,b,codex,inspect}=sample(t)
    fs.writeFileSync(join(a,'codex.bat'),'虚构包装器')
    fs.writeFileSync(join(b,'codex.exe'),codex)
    const link=join(a,'联接'),alias=join(a,'WindowsApps')
    fs.symlinkSync(b,link,'junction')
    fs.mkdirSync(alias)
    fs.writeFileSync(join(alias,'agy.exe'),codex)
    // 不向操作系统提交任何真实网络地址。越界路径及短名即使命中本包里的样本也必须跳过。
    const {opened,report}=await inspect([a,link,alias,a+'\\..\\虚构乙','虚构乙','.',b+'\\.','"'+b+'"'])
    assert.deepEqual(opened,[])
    assert.deepEqual(Object.values(report).map(row=>row.status),['missing','missing'])
  })

  test('DUAL-01 只核对指定桌面安装资源中的 Codex，不查询其他程序、其他包或用户别名',windows,async t=>{
    const {a,b,codex,inspect}=sample(t)
    fs.writeFileSync(join(a,'codex.exe'),codex)
    // 所有安装位置仅为测试字符串。只映射一项合法文件，查询其余地址会触发线程越界检查。
    const paths=[b,packaged,packaged.replace('Codex_','Other_'),packaged+'\\other',
      packaged.replace('app\\resources','app'),packaged.replace('Program Files','Users\\TEST_ONLY\\AppData\\Local\\Microsoft')]
    const {report,opened,packages}=await inspect(paths)
    // 临时包在其他盘符时，仍按本地盘限制拒绝 C 盘。本机别名始终不可作为真实程序证据。
    const local=a.slice(0,2).toUpperCase()==='C:'
    assert.deepEqual(opened,local?[packaged+'\\codex.exe']:[])
    assert.deepEqual([...new Set(packages)],local?[packageFolder,dirname(packaged),packaged]:[])
    assert.equal(report.Codex.status,local?'matched':'missing')
    assert.equal(report.Antigravity.status,'missing')
    assert.equal(report.Codex.defaultEntry,'unknown')
  })

  test('DUAL-01 仅有桌面版 Codex 专属目录时另一客户端未核实，不能断言未找到',windows,async t=>{
    const {a,codex,inspect}=sample(t)
    if (a.slice(0,2).toUpperCase()!=='C:') return t.skip('临时包与指定安装位置不在同一盘符')
    fs.writeFileSync(join(a,'codex.exe'),codex)
    // 独立线程只允许查询这个虚构安装包中的 codex.exe。另一款没有可查路径，保留归档版本供对照。
    const {report,opened}=await inspect([packaged])
    assert.deepEqual(opened,[packaged+'\\codex.exe'])
    assert.equal(report.Codex.status,'matched')
    assert.deepEqual(report.Antigravity,{status:'unverified',referenceVersion:'0.3.4',version:null,
      sha256:null,defaultEntry:'unknown',admitted:false})
  })

  test('DUAL-01 特定桌面应用包拒绝访问时不检查后代，不打开文件，不改用父目录',windows,async t=>{
    const {a,b,codex,inspect}=sample(t)
    if (a.slice(0,2).toUpperCase()!=='C:') return t.skip('临时包与指定安装位置不在同一盘符')
    fs.writeFileSync(join(a,'codex.exe'),codex)
    // 即使模拟程序本身与归档匹配，应用包未通过也必须停止，不能从更深的路径重新尝试。
    const {report,opened,packages}=await inspect([b,packaged],{denyPackage:true})
    assert.deepEqual(packages,[packageFolder])
    assert.deepEqual(opened,[])
    assert.deepEqual([report.Codex.status,report.Codex.version],['unverified',null])
  })

  test('DUAL-01 硬链接与改名脚本没有可信程序摘要，空环境也不能继承本机命令',windows,async t=>{
    const {a,b,codex,inspect}=sample(t)
    fs.writeFileSync(join(b,'样本'),codex)
    fs.linkSync(join(b,'样本'),join(a,'codex.exe'))
    fs.writeFileSync(join(a,'agy.exe'),'虚构脚本文本'.repeat(200))
    const {report,opened}=await inspect([a])
    // 硬链接不能打开；另一份仅允许检查头部，两个候选均不得对应任何已知版本。
    assert.deepEqual(opened,[join(a,'agy.exe')])
    for (const row of Object.values(report)) assert.deepEqual([row.status,row.sha256],['unverified',null])
    assert.deepEqual((await inspect([])).opened,[])
  })

  test('DUAL-01 网络路径、设备和短名在查询文件系统前排除，不认伪装的程序头',windows,async t=>{
    const {a,codex,agy,inspect}=sample(t)
    codex.writeUInt16LE(0x2022,150)
    agy.writeUInt16LE(0,132)
    fs.writeFileSync(join(a,'codex.exe'),codex)
    fs.writeFileSync(join(a,'agy.exe'),agy)
    // UNC 和设备仅作为被拒绝的字符串，线程另有拦截，不能发生网络查询。
    const drive=a.slice(0,3)
    const {report}=await inspect(['\\\\虚构主机\\共享','\\\\?\\'+a,drive+'NUL',drive+'SHORT~1',drive+'DATA:stream',a])
    for (const row of Object.values(report)) assert.deepEqual([row.status,row.sha256],['unverified',null])
  })

  test('DUAL-01 读中同名同字节替换也须放弃版本结论',windows,async t=>{
    const {a,codex,inspect}=sample(t)
    const path=join(a,'codex.exe')
    fs.writeFileSync(path,codex)
    const {changed,report}=await inspect([a],{change:path,replace:true})
    assert.equal(changed,true)
    assert.deepEqual([report.Codex.status,report.Codex.version],['unverified',null])
  })

  test('DUAL-01 读中发生修改时放弃摘要，归档版本冲突时不访问程序',windows,async t=>{
    const {a,codex,inspect,proof,archive}=sample(t)
    const path=join(a,'codex.exe')
    fs.writeFileSync(path,codex)
    const {changed,report}=await inspect([a],{change:path})
    assert.equal(changed,true)
    assert.deepEqual([report.Codex.status,report.Codex.sha256],['unverified',null])
    // 归档只用于对照，不在冲突版本间选择更有利的一项，也不凭文件名直接填版本。
    proof.profiles.push({agentId:'CDX',clientVersion:'0.1.3'})
    fs.writeFileSync(archive,JSON.stringify(proof))
    assert.deepEqual((await inspect([a])).opened,[])
  })
}
