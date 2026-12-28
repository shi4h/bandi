import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {terminalFiles} from './terminal-runtime.mjs'
import {validateAcceptanceRegistration} from './win-accept-state.mjs'
import {verifyInstalledFiles} from './win-installed-files.mjs'
import {complete,fileDigest,msiFolder,verifySummary} from './win-msi-files.mjs'
import {msiOptions} from './win-msi.mjs'
import {previewModules,runtimeFiles} from './win-portable.mjs'
import {testArea} from './win-test-area.mjs'

const here=dirname(fileURLToPath(import.meta.url))
const target='LocalAppDataFolder/BandiW19Acceptance'
const info={name:'bandi-w19-acceptance',productName:'Bandi W19 Acceptance',version:'0.1.0',main:'entry.mjs'}

/** 为每个用例独占创建小型文本安装树。只借用公开文件名，不查询真实登记、启动程序或生成 MSI。 */
function sample(t,entry=info) {
  const root=join(testArea(t,'msi').root,'BandiW19Acceptance')
  const names=['Bandi.exe',...runtimeFiles,'locales/zh-CN.pak','licenses/node-pty.txt',
    ...previewModules.map(name=>'licenses/'+name.replace('/','-')+'.txt')]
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
  return {root,manifest:{version:'0.1.0',files}}
}

test('旧布尔产品保持原目标，验收只允许显式单一模式和一次操作',()=>{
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
