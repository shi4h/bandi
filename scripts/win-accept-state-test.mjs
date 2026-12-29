import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {dirname,isAbsolute,join,relative} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {terminalFiles} from './terminal-runtime.mjs'
import {inspectionFor,inspectAcceptance,inspectFirstCandidate,inspectCandidate,inspectThirdCandidate,inspectFourthCandidate,
  inspectFifthCandidate,inspectSixthCandidate,inspectSeventhCandidate,inspectEighthCandidate,inspectNativeWorkbench,inspectWorkspace,validateAcceptanceRegistration} from './win-accept-state.mjs'
import {verifyInstalledFiles} from './win-installed-files.mjs'
import {complete,fileDigest,msiFolder,msiSwitch,verifySummary} from './win-msi-files.mjs'
import {msiOptions,productOf} from './win-msi.mjs'
import {acceptanceApp,acceptanceRoles,acceptanceSpec,previewModules,runtimeFiles} from './win-portable.mjs'
import {testArea} from './win-test-area.mjs'

const here=dirname(fileURLToPath(import.meta.url))
const target='LocalAppDataFolder/BandiW19Acceptance'
const info={name:'bandi-w19-acceptance',productName:'Bandi W19 Acceptance',version:'0.1.0',main:'entry.mjs'}
// 固定预期独立于生产角色表，防止新增包遗漏后对应测试也静默消失。
const roles=['accept','w20','w20-r2','w20-r3','w20-r4','w20-r5','w20-r6','w20-r7','w20-r8','native','workspace']

/** 为指定用途 trial 创建独占文本树。入口 entry 可故意错配，返回虚构清单，不查询登记或生成 MSI。 */
function sample(t,entry=info,trial='accept') {
  const root=join(testArea(t,'msi').root,msiFolder(trial))
  const names=['Bandi.exe',...runtimeFiles,'locales/zh-CN.pak','licenses/node-pty.txt',
    ...previewModules.map(name=>'licenses/'+name.replace('/','-')+'.txt')]
  if(trial==='native'||trial==='workspace')names.push('licenses/react-markdown.txt','licenses/remark-gfm.txt','licenses/highlight.js.txt')
  // 只放一种语言，特意让文件数与旧试用包不相等。完整终端与页面依然必须存在。
  for(const name of ['package.json','entry.mjs','main.cjs','preload.cjs','service.cjs','ui/index.html','ui/assets/app.js'])
    names.push('resources/app/'+name)
  for(const name of terminalFiles('x64'))names.push('resources/app/node_modules/node-pty/'+name)
  const files=names.sort().map(path=>{
    // 仅主入口清单使用合成元信息，其他文件内容均是非执行的普通文字。
    const file=join(root,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,path==='resources/app/package.json'?JSON.stringify(entry):'虚构-'+path,{flag:'wx'})
    return {path,...fileDigest(file)}
  })
  return {root,manifest:{version:entry.version,files}}
}

test('旧布尔产品保持原目标，验收只允许显式单一模式和一次操作',()=>{
  assert.deepEqual(msiOptions(['--w20','--check']),{trial:'w20',archive:false,verify:true})
  assert.deepEqual(msiOptions(['--w20','--report']),{trial:'w20',archive:true,verify:false})
  assert.equal(msiFolder('w20'),'BandiW20Candidate')
  for(const flag of ['--accept','--trial','--w20'])assert.throws(()=>msiOptions(['--w20',flag]),/不支持/)
  assert.deepEqual(msiOptions(['--w20-r2','--check']),{trial:'w20-r2',archive:false,verify:true})
  assert.deepEqual(msiOptions(['--w20-r2','--report']),{trial:'w20-r2',archive:true,verify:false})
  assert.equal(msiFolder('w20-r2'),'BandiW20Candidate2')
  for(const flag of ['--accept','--trial','--w20','--w20-r2'])assert.throws(()=>msiOptions(['--w20-r2',flag]),/不支持/)
  assert.deepEqual(msiOptions([]),{trial:false,archive:false,verify:false})
  assert.deepEqual(msiOptions(['--trial','--verify']),{trial:true,archive:false,verify:true})
  assert.deepEqual(msiOptions(['--accept']),{trial:'accept',archive:false,verify:false})
  assert.deepEqual(msiOptions(['--accept','--report']),{trial:'accept',archive:true,verify:false})
  // 与预览的旧复验入口兼容，新增短命令不能带入旧模式，也不能触发组包。
  for(const flag of ['--verify','--check'])
    assert.deepEqual(msiOptions(['--accept',flag]),{trial:'accept',archive:false,verify:true})
  for(const flags of [['--accept','--trial'],['--accept','--accept'],['--check'],['--trial','--check'],
    ['--accept','--check','--report'],['--accept','--check','--verify'],['--acceptance']])
    assert.throws(()=>msiOptions(flags),/不支持/)
  assert.deepEqual([false,true,'accept'].map(msiFolder),['BandiW19Preview','BandiW19Trial','BandiW19Acceptance'])
  for(const value of [1,'trial',null,{},'acceptance'])assert.throws(()=>msiFolder(value),/类型不明/)
})

test('第三候选的创建、复验和登记只接受固定用途，旧接口仍指向原产品',()=>{
  const role='w20-r3',flag='--w20-r3'
  assert.deepEqual(msiOptions([flag,'--report']),{trial:role,archive:true,verify:false})
  assert.deepEqual(msiOptions(['--check',flag]),{trial:role,archive:false,verify:true})
  assert.deepEqual(productOf(role),{product:'Bandi-W20-r3.msi',prefix:'Bandi-W20-R3-',
    archived:join(dirname(here),'docs','evidence','p4-w20-r3-msi-checked')})
  // 只比较函数对象，不进入宿主查询。重复和不明参数在查用户登记之前遭拒。
  assert.equal(inspectionFor([]),inspectAcceptance)
  assert.equal(inspectionFor(['--w20']),inspectFirstCandidate)
  assert.equal(inspectionFor(['--w20-r2']),inspectCandidate)
  assert.equal(inspectionFor([flag]),inspectThirdCandidate)
  assert.throws(()=>inspectThirdCandidate('w20-r2'),/不接受/)
  for(const other of ['--accept','--trial','--w20','--w20-r2',flag,'--w20-r4']){
    assert.throws(()=>msiOptions([flag,other]),/不支持/)
    assert.throws(()=>inspectionFor([flag,other]),/不接受/)
  }
  // 未知用途不得被视作有默认路径的旧试用包。
  assert.throws(()=>inspectionFor(['--w20-r9']),/不接受/)
  assert.throws(()=>msiOptions([flag,'--check','--report']),/不支持/)
  assert.deepEqual([false,true,'accept','w20','w20-r2',role].map(msiSwitch),
    [null,'-Trial','-Accept','-Candidate','-Candidate2','-Candidate3'])
  for(const parse of [msiSwitch,msiFolder,productOf,acceptanceApp])assert.throws(()=>parse('w20-r9'))
})

test('本机工作台独立组包和查验，不能借用旧候选或缺少预览许可',t=>{
  assert.deepEqual(msiOptions(['--native','--report']),{trial:'native',archive:true,verify:false})
  assert.equal(inspectionFor(['--native']),inspectNativeWorkbench)
  assert.throws(()=>inspectNativeWorkbench('w20-r8'),/不接受/)
  assert.equal(msiFolder('native'),'BandiNativeWorkbench')
  assert.equal(msiSwitch('native'),'-Native')
  // 旧包原件即使更换产品名，也不能在缺少本机窗口预览许可时冒充合规的新安装。
  const entry={name:'bandi-native-workbench',productName:'Bandi Native Workbench'}
  assert.deepEqual(acceptanceApp('native'),entry)
  const {manifest}=sample(t,{...info,...entry},'native')
  for(const name of ['react-markdown','remark-gfm','highlight.js']){
    const files=manifest.files.filter(file=>file.path!=='licenses/'+name+'.txt')
    assert.throws(()=>complete(files,'native'))
  }
  assert.throws(()=>complete(manifest.files,'w20-r8'))
})

test('第三阶段与原本机工作台独立登记，不能以旧版本替换或混合角色',t=>{
  assert.equal(inspectionFor(['--workspace']),inspectWorkspace)
  assert.deepEqual(msiOptions(['--workspace','--check']),{trial:'workspace',archive:false,verify:true})
  assert.equal(msiFolder('workspace'),'BandiWorkspace')
  assert.equal(msiSwitch('workspace'),'-Workspace')
  assert.deepEqual(acceptanceApp('workspace'),{name:'bandi-workspace',productName:'Bandi Workspace'})
  // 即使根和产品名正确，也不得让旧版程序凭自己生成的清单冒充新版本。
  const {root,manifest}=sample(t,{...info,...acceptanceApp('workspace')},'workspace')
  assert.throws(()=>verifyInstalledFiles(root,manifest,'workspace'))
  assert.throws(()=>msiOptions(['--native','--workspace']))
  assert.throws(()=>inspectionFor(['--workspace','--native']))
})

test('第四候选独立入口不借其他代次，未知、重复和交叉模式不得执行',()=>{
  const role='w20-r4',flag='--w20-r4'
  assert.deepEqual(msiOptions([flag,'--report']),{trial:role,archive:true,verify:false})
  assert.deepEqual(msiOptions([flag,'--check']),{trial:role,archive:false,verify:true})
  assert.deepEqual(productOf(role),{product:'Bandi-W20-r4.msi',prefix:'Bandi-W20-R4-',
    archived:join(dirname(here),'docs','evidence','p4-w20-r4-msi-checked')})
  // 不查询用户安装状态，仅对照选择器和独立身份。外部代码即便改写取得的副本，也不能更换今后的角色。
  assert.equal(inspectionFor([flag]),inspectFourthCandidate)
  assert.throws(()=>inspectFourthCandidate('w20-r3'),/不接受/)
  assert.deepEqual(acceptanceRoles,roles)
  const copy=acceptanceSpec(role)
  copy.folder='BandiW20Candidate3'
  assert.equal(msiFolder(role),'BandiW20Candidate4')
  assert.equal(msiSwitch(role),'-Candidate4')
  assert.deepEqual(acceptanceApp(role),{name:'bandi-w20-candidate-4',productName:'Bandi W20 Candidate 4'})
  // 新开关独占一次命令。多角色及未指定的后续版本都应在验证安装目录之前被拒绝。
  for(const other of ['--trial',...acceptanceRoles.map(key=>'--'+key),'--w20-r9','--w20-r04']){
    assert.throws(()=>msiOptions([flag,other]),/不支持/)
    assert.throws(()=>inspectionFor([flag,other]),/不接受/)
  }
  for(const bad of ['w20-r9','w20-r04','__proto__',['w20-r4']]){
    for(const resolve of [msiFolder,msiSwitch,acceptanceSpec,productOf])assert.throws(()=>resolve(bad))
  }
})

for(const [number,inspect,previous] of [[5,inspectFifthCandidate,inspectFourthCandidate],[6,inspectSixthCandidate,inspectFifthCandidate],
  [7,inspectSeventhCandidate,inspectSixthCandidate],[8,inspectEighthCandidate,inspectSeventhCandidate]]){
  test('候选 '+number+' 只认本批入口、安装目录与归档，前一批仍指向原件',()=>checkCandidate(number,inspect,previous))
}

/** 用固定代次 number 核对登记选择器和安装身份。inspect 与 previous 只比较入口，绝不调用真实查询。 */
function checkCandidate(number,inspect,previous){
  const trial='w20-r'+number,flag='--'+trial,old='w20-r'+(number-1)
  assert.deepEqual(msiOptions([flag,'--report']),{trial,archive:true,verify:false})
  assert.deepEqual(msiOptions(['--check',flag]),{trial,archive:false,verify:true})
  assert.deepEqual(productOf(trial),{product:'Bandi-W20-r'+number+'.msi',prefix:'Bandi-W20-R'+number+'-',
    archived:join(dirname(here),'docs','evidence','p4-w20-r'+number+'-msi-checked')})
  // 不调用任何登记查询，仅核对函数本身及拒绝外部参数时的行为。
  assert.equal(inspectionFor([flag]),inspect)
  assert.equal(inspectionFor(['--'+old]),previous)
  assert.throws(()=>inspect(old),/不接受/)
  assert.throws(()=>previous(trial),/不接受/)
  // 版本号相同，必须交叉确认末级目录、软件标识及所选脚本开关。
  assert.equal(msiFolder(trial),'BandiW20Candidate'+number)
  assert.equal(msiSwitch(trial),'-Candidate'+number)
  assert.deepEqual(acceptanceApp(trial),{name:'bandi-w20-candidate-'+number,productName:'Bandi W20 Candidate '+number})
  // 既不能混用已知标记，也不能因版本拼写错误被当作默认产品。
  for(const other of ['--trial',...roles.map(role=>'--'+role),'--w20-r0'+number,'--w20-r9']){
    assert.throws(()=>msiOptions([flag,other]),/不支持/)
    assert.throws(()=>inspectionFor([flag,other]),/不接受/)
  }
  assert.throws(()=>msiOptions([flag,'--report','--check']),/不支持/)
}

test('各批验收树可独立逐件复核，拒绝同版跨根、旧登记和伪造本批入口',t=>{
  assert.deepEqual(acceptanceApp('w20-r3'),{name:'bandi-w20-candidate-3',productName:'Bandi W20 Candidate 3'})
  assert.equal(msiFolder('w20-r3'),'BandiW20Candidate3')
  for(const role of roles){
    const entry={...info,...acceptanceApp(role),version:role==='workspace'?'0.2.1':'0.1.0'}
    const {root,manifest}=sample(t,entry,role),files=manifest.files.length
    assert.equal(verifyInstalledFiles(root,manifest,role).files,files)
    // 相同清单件数和版本不能替代用户安装范围、功能名或安装根。
    const proof={root:'LocalAppDataFolder/'+msiFolder(role),version:entry.version,msiSha256:'e'.repeat(64),files,verified:files}
    const registration={product:entry.productName,version:entry.version,msiSha256:proof.msiSha256,
      productState:5,featureState:3,perUser:true,components:files}
    const evidence={manifest,report:{校验:proof}}
    assert.equal(validateAcceptanceRegistration(registration,evidence,role),true)
    for(const other of roles.filter(item=>item!==role)){
      assert.throws(()=>verifyInstalledFiles(root,manifest,other),/安装文件核验失败/)
      const old={...registration,product:acceptanceApp(other).productName}
      assert.throws(()=>validateAcceptanceRegistration(old,evidence,role),/登记与原包不符/)
    }
    // 另造自洽清单，排除只因安装根或散列不同而拒绝的情况。
    for(const other of ['w20-r3','w20-r4','w20-r5','w20-r6','w20-r7','w20-r8'].filter(item=>item!==role)){
      const wrong=sample(t,entry,other)
      assert.throws(()=>verifyInstalledFiles(wrong.root,wrong.manifest,other),/安装文件核验失败/)
    }
  }
})

test('验收原件逐件比对，同名试用根、缺少终端或核对中换件均失败',t=>{
  const {root,manifest}=sample(t)
  const {files}=manifest,bytes=files.reduce((total,file)=>total+file.size,0)
  assert.deepEqual(verifyInstalledFiles(root,manifest,'accept'),{files:files.length,bytes})
  assert.notEqual(files.length,104)
  // Bandi.exe 名字相同，不得跨产品传递位置或默许预览产品。
  for(const type of [true,false,'trial',undefined])assert.throws(()=>verifyInstalledFiles(root,manifest,type),/安装文件核验失败/)
  assert.throws(()=>complete(files.filter(file=>!file.path.includes('node-pty')),'accept'),/缺少/)
  writeFileSync(join(root,'Bandi.exe'),'虚构-另一个程序')
  assert.throws(()=>verifyInstalledFiles(root,manifest,'accept'),/安装文件核验失败/)
})

test('目录与摘要自洽也须核对验收程序自身的产品名和启动入口',t=>{
  for(const change of [{name:'bandi-w19-trial'},{productName:'Bandi W19 Trial'},{main:'main.cjs'},{extra:true}]) {
    const {root,manifest}=sample(t,{...info,...change})
    assert.throws(()=>verifyInstalledFiles(root,manifest,'accept'),/安装文件核验失败/)
  }
})

test('静态记录、当前用户本地功能及组件数按同一验收产品交叉核实，拒绝旧回执或额外私密字段',t=>{
  const {manifest}=sample(t),{files}=manifest
  const digest={msiBytes:5000,msiSha256:'a'.repeat(64)}
  const ok={ok:true,root:target,version:'0.1.0',arch:'x64',scope:'per-user',files:files.length,verified:files.length,
    bytes:files.reduce((sum,file)=>sum+file.size,0),cabinetBytes:1024,cabinetSha256:'b'.repeat(64),
    ...digest,tables:11,actions:16,customActions:0}
  const report={校验:verifySummary({ok,files,digest,trial:'accept'})}
  const registration={product:'Bandi W19 Acceptance',version:'0.1.0',msiSha256:digest.msiSha256,
    productState:5,featureState:3,perUser:true,components:files.length}
  assert.equal(validateAcceptanceRegistration(registration,{manifest,report}),true)
  // 即便两个包具有相同版本号，旧目的地、旧件数或静默换包仍须拒绝。
  for(const trial of [true,false])assert.throws(()=>verifySummary({ok,files,digest,trial}))
  for(const change of [{root:'LocalAppDataFolder/BandiW19Trial'},{verified:104},{files:104},{msiSha256:'b'.repeat(64)}])
    assert.throws(()=>validateAcceptanceRegistration(registration,{manifest,report:{校验:{...ok,...change}}}),/登记与原包不符/)
  for(const change of [{product:'Bandi W19 Trial'},{featureState:1},{productState:1},{components:104},
    {perUser:false},{version:'0.2.0'},{path:'虚构目录'}])
    assert.throws(()=>validateAcceptanceRegistration({...registration,...change},{manifest,report}),/登记与原包不符/)
})

test('Windows PowerShell 5.1 可读登记脚本，离线核实建包、静态复核与登记三处产品映射', {skip:process.platform!=='win32'},()=>{
  const head=readFileSync(join(here,'win-installed-state.ps1')).subarray(0,3)
  assert.deepEqual(head,Buffer.from([239,187,191]))
  const executable=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  // 只运行独立反例脚本，不能执行建库、展开原包或实际读取系统登记。
  const result=spawnSync(executable,['-NoProfile','-NonInteractive','-File',join(here,'win-accept-state-test.ps1')],
    {cwd:here,windowsHide:true,encoding:'utf8',timeout:15000})
  assert.equal(result.status,0)
  assert.equal(result.stdout.trim(),'ok')
})

/** 只提取正式脚本的参数声明和绑定守卫，拒绝任何文件、登记或安装查询。模拟文件入口不能用内联调用替代。 */
function bindingProbe(root){
  const source=readFileSync(join(here,'win-installed-state.ps1'),'utf8')
  const end=source.indexOf('function Open-TrialOriginal'),start=source.lastIndexOf('\ntry {')
  const limit=source.indexOf('$local = [Environment]::GetFolderPath',start)
  assert.ok(end>0&&start>end&&limit>start)
  const body=source.slice(0,end)+source.slice(start,limit)
  // 旧测试只按语法树验证映射，遗漏系统脚本宿主的严格模式差异。保留原 CmdletBinding、严格模式和首个 try 块。
  assert.match(body,/CmdletBinding\(PositionalBinding=\$false\)/)
  assert.match(body,/Set-StrictMode -Version Latest/)
  assert.doesNotMatch(body,/\$args\b|Installer|Registry|Test-InstalledTrial|GetFolderPath|Open-TrialOriginal|\[IO\./i)
  const probe=join(root,'binding.ps1')
  // 先核实系统脚本宿主版本，只输出实际分派给登记查验的用途。选到别的产品后同样可能正常退出。
  writeFileSync(probe,body+`
    if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) { exit 2 }
    [Console]::WriteLine($script:registrationMode)
} catch { exit 1 }
`,{flag:'wx'})
  return probe
}

test('系统 PowerShell -File 严格模式可区分八个原件，拒绝未声明参数、混用和降级', {skip:process.platform!=='win32'},t=>{
  const {root}=testArea(t,'msi'),script=bindingProbe(root)
  const executable=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const invoke=flags=>spawnSync(executable,['-NoProfile','-NonInteractive','-File',script,...flags],
    {cwd:root,windowsHide:true,encoding:'utf8',timeout:15000})
  // 同版号下新旧开关必须逐一命中，不能通过删掉高级绑定、放宽严格模式或默认落到旧版解决。
  for(const expected of ['Trial','Accept','Candidate','Candidate2','Candidate3','Candidate4','Candidate5','Candidate6','Candidate7','Candidate8']){
    const result=invoke(expected==='Trial'?[]:['-'+expected])
    assert.equal(result.status,0,expected)
    assert.ok(result.stderr===''&&result.stdout.trim()===expected)
  }
  // 位置参数和陌生用途必须拒绝，通用开关、退回旧版、真假混传也不能视为默认实窗产品。
  for(const flags of [['-Candidate2','-Candidate3'],['-Candidate3','extra'],['-Other'],['-Verbose'],['-Candidate3:$false'],
    ['-Candidate3','-Candidate4'],['-Candidate4:$false'],['-Candidate5','-Candidate4'],['-Candidate5','-Candidate5'],
    ['-Candidate5:$false'],['Candidate5'],['-Candidate6','-Candidate5'],['-Candidate6','-Candidate6'],
    ['-Candidate6:$false'],['Candidate6'],['-Candidate7','-Candidate6'],['-Candidate7','-Candidate7'],
      ['-Candidate7:$false'],['Candidate7'],['-Candidate8','-Candidate7'],['-Candidate8','-Candidate8'],
      ['-Candidate8:$false'],['Candidate8'],['-Candidate9']]){
    const result=invoke(flags)
    assert.ok(result.status===1&&!result.stdout.trim(),flags.join(' '))
  }
})

/** 只复制组包或验包的参数绑定和常量表。脚本副本不含主程序、真实路径、文件操作与系统安装器调用。 */
function packageProbe(root,kind){
  const source=readFileSync(join(here,'win-msi-'+kind+'.ps1'),'utf8')
  const end=source.indexOf('}[$ProductMode]')
  assert.ok(end>0)
  const head=source.slice(0,end+'}[$ProductMode]'.length)
  assert.doesNotMatch(head,/\bfunction\b|New-Object|\[IO\.|WindowsInstaller|\$args\b/i)
  const target=kind==='build'?'packageSpec':'expectedPackage'
  const probe=join(root,kind+'.ps1')
  // 临时文件仅输出预置产品名。身份和阶段皆须符合，不将临时目录或厂商系统信息交给测试报告。
  writeFileSync(probe,head+'\nif ($Stage -cne "sample") { exit 2 }\n[Console]::WriteLine($script:'+target+'.File)\n',{flag:'wx'})
  return probe
}

test('PowerShell 7 文件入口按独立开关核对建包与复验规格，不执行实际打包', {skip:process.platform!=='win32'},t=>{
  const base=realpathSync.native(process.env.ProgramFiles)
  const shell=process.env.PATH.split(';').filter(isAbsolute).map(dir=>join(dir,'pwsh.exe')).find(path=>{
    const part=relative(base,path)
    return !isAbsolute(part)&&!part.startsWith('..')&&lstatSync(path,{throwIfNoEntry:false})?.isFile()&&
      !relative(path,realpathSync.native(path))
  })
  // 沿用正式命令支持的本机 PowerShell 7 位置，不能执行工作区提供的同名程序。
  if(!shell)return t.skip('本机程序目录没有可用的 PowerShell 7')
  const {root}=testArea(t,'msi')
  for(const kind of ['build','verify']){
    const probe=packageProbe(root,kind)
    const invoke=flags=>spawnSync(shell,['-NoProfile','-NonInteractive','-File',probe,'-Stage','sample',...flags],
      {cwd:root,windowsHide:true,encoding:'utf8',timeout:15000,env:{...process.env,POWERSHELL_TELEMETRY_OPTOUT:'1'}})
    // 旧入口用布尔参数显式选择实窗或预览，每一代候选都只允许一个用途。
    for(const role of [false,true,...acceptanceRoles]){
      const arg=msiSwitch(role),result=invoke(arg?[arg]:[])
      assert.equal(result.status,0,kind+' '+role)
      assert.ok(result.stderr===''&&result.stdout.trim()===productOf(role).product)
    }
    for(const flags of [['-Candidate4','-Candidate3'],['-Candidate4','-Trial'],['-Candidate4','-Candidate4'],
      ['-Candidate4:$false'],['-Candidate5','-Candidate4'],['-Candidate5','-Trial'],['-Candidate5','-Candidate5'],
      ['-Candidate5:$false'],['-Candidate6','-Candidate5'],['-Candidate6','-Trial'],['-Candidate6','-Candidate6'],
      ['-Candidate6:$false'],['-Candidate7','-Candidate6'],['-Candidate7','-Candidate7'],
      ['-Candidate7:$false'],['Candidate7'],['-Candidate8','-Candidate7'],['-Candidate8','-Candidate8'],
      ['-Candidate8:$false'],['Candidate8'],['-Native','-Candidate8'],['-Native','-Native'],['-Native:$false'],['-Workspace','-Native'],['-Workspace:$false'],['-Workspace','-Workspace'],['-Candidate9'],['-Verbose']]){
      const result=invoke(flags)
      assert.ok(result.status===1&&!result.stdout.trim(),kind+' '+flags.join(' '))
    }
  }
})
