import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,linkSync,mkdirSync,mkdtempDisposableSync,readFileSync,realpathSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import {dirname,join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'

const intel={skip:process.platform!=='darwin'||process.arch!=='x64'}
const electronVersion=JSON.parse(readFileSync('package.json','utf8')).devDependencies.electron

// 在临时 HOME 运行 live:workbench 的正式启动脚本和打包逻辑。Electron 替身记录参数并保留
// 本次服务包，供受限 Node 进程核对引擎设置。
function fixture(t,version='darwin x64 '+electronVersion) {
  const area=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),'oncue-intel-'))
  t.after(()=>area.remove())
  const root=area.path
  const support=join(root,'Library','Application Support')
  mkdirSync(support,{recursive:true})
  mkdirSync(join(root,'scripts'))
  mkdirSync(join(root,'dist/ui'),{recursive:true})
  for(const file of ['package.json','scripts/live-codex.mjs','scripts/live-runtime.mjs','scripts/live-build.mjs'])
    copyFileSync(file,join(root,file))
  for(const file of ['desktop','shared','src','scripts/workbench-setup.ts'])
    symlinkSync(resolve(file),join(root,file))
  const installed=join(root,'node_modules/electron')
  const binary='Electron.app/Contents/MacOS/Electron'
  const file=join(installed,'dist',binary)
  mkdirSync(dirname(file),{recursive:true})
  symlinkSync(resolve('node_modules/esbuild'),join(root,'node_modules/esbuild'))
  symlinkSync(resolve('node_modules/typescript'),join(root,'node_modules/typescript'))
  writeFileSync(join(installed,'index.js'),"module.exports=require('node:path').join(__dirname,'dist',"+JSON.stringify(binary)+")")
  writeFileSync(join(installed,'path.txt'),binary)
  writeFileSync(file+'.version',version)
  writeFileSync(file,`#!/bin/sh
if [ "$ELECTRON_RUN_AS_NODE" = 1 ]; then
  exec /bin/cat "$0.version"
fi
/bin/cp "$2/service.cjs" "$0.service.cjs" || exit 1
/bin/cp "$2/main.cjs" "$0.main.cjs" || exit 1
/bin/cp "$2/typescript.cjs" "$0.typescript.cjs" || exit 1
echo "$1" > "$0.launched"
`,{mode:0o700})
  const env={HOME:root,CFFIXED_USER_HOME:root,TMPDIR:root,PATH:root}
  const launch=(...args)=>spawnSync(process.execPath,['scripts/live-codex.mjs',...args],
    {cwd:root,env,encoding:'utf8',timeout:30000})
  return {root,support,profile:join(support,'OnCue-Workbench-v1'),launch,receipt:file+'.launched',installed,file}
}

test('Intel Mac 仅允许显式开发工作台，拒绝问答、验收与额外参数',intel,t=>{
  const {launch,receipt}=fixture(t)
  for(const args of [[],['--verify'],['--long'],['--stop'],['--verify-workbench'],['--workbench','--verify'],['--other']]) {
    const refused=launch(...args)
    assert.equal(refused.status,1)
    assert.match(refused.stderr,/仅支持 npm run live:workbench/)
    assert.ok(!existsSync(receipt))
  }
  const result=launch('--workbench')
  assert.equal(result.status,0,result.stderr)
  assert.ok(existsSync(receipt))
})

for(const version of ['darwin arm64 '+electronVersion,'darwin x64 '+electronVersion+'-mismatch']) {
  test('Intel Mac 在建库前拒绝不匹配的 Electron '+version,intel,t=>{
    const {launch,receipt,profile}=fixture(t,version)
    const result=launch('--workbench')
    assert.equal(result.status,1)
    assert.match(result.stderr,/Electron/)
    assert.ok(!existsSync(receipt))
    assert.ok(!existsSync(profile))
  })
}

test('缺少本地 Electron 安装件时提示补齐依赖，创建工作台目录之前退出',intel,t=>{
  const {launch,receipt,profile,installed,file}=fixture(t)
  for(const missing of [file,join(installed,'path.txt')]) {
    unlinkSync(missing)
    const result=launch('--workbench')
    assert.equal(result.status,1)
    assert.match(result.stderr,/本地 Electron/)
    assert.ok(!existsSync(receipt))
    assert.ok(!existsSync(profile))
  }
})

test('工作台首次使用独立空库，重开保留同一用户目录、主库、项目旁库与偏好',intel,t=>{
  const {support,profile,launch,receipt}=fixture(t)
  // 旧目录没有标记，若启动器尝试将它作为工作台打开，会在建库前失败。
  const legacy=join(support,'Bandi-Workbench-Fiction-v1')
  mkdirSync(legacy)
  const first=launch('--workbench')
  assert.equal(first.status,0,first.stderr)
  assert.equal(readFileSync(receipt,'utf8').trim(),'--user-data-dir='+profile)
  assert.equal(readFileSync(join(profile,'fiction.scope'),'utf8'),'oncue-workbench-1')
  assert.ok(!existsSync(join(legacy,'fiction.scope')))
  const names=['bandi-p2.sqlite','local-projects-v1.sqlite']
  for(const name of names) {
    const file=join(profile,name)
    assert.ok(!existsSync(file))
    const db=new DatabaseSync(file)
    try {db.exec("CREATE TABLE sample(draft TEXT); INSERT INTO sample VALUES('虚构草稿')")}finally {db.close()}
  }
  const preferences=join(profile,'personal-engine.json')
  writeFileSync(preferences,'"Codex"',{flag:'wx'})
  writeFileSync(receipt,'')
  const second=launch('--workbench')
  assert.equal(second.status,0,second.stderr)
  assert.equal(readFileSync(receipt,'utf8').trim(),'--user-data-dir='+profile)
  assert.equal(readFileSync(preferences,'utf8'),'"Codex"')
  for(const name of names) {
    const db=new DatabaseSync(join(profile,name),{readOnly:true})
    try {assert.equal(db.prepare('SELECT draft FROM sample').get().draft,'虚构草稿')}finally {db.close()}
  }
})

// 在 Node 权限边界内接入本轮构建的服务。仅允许读写测试目录，子进程及网络均关闭。
function settings({file,profile,root},operations) {
  const port=`
    const {EventEmitter,once}=require('node:events')
    const port=process.parentPort=new EventEmitter()
    port.postMessage=message=>port.emit('reply',message)
    // 仅对本轮临时目录里的占位客户端模拟版本查询。进程权限仍禁止启动任何外部程序。
    const codex=require('node:path').join(process.env.HOME,'.local/bin/codex')
    require('node:child_process').spawnSync=(file,args)=>{
      if(file===codex&&args.length===1&&args[0]==='--version')return {status:0,stdout:'codex-cli 1.2.3'}
      throw Error('UNEXPECTED_CLIENT')
    }
    require(process.argv[1])
    async function run() {
      const replies=[]
      for(const choice of JSON.parse(process.argv[3])) {
        const reply=once(port,'reply')
        port.emit('message',{data:{seq:replies.length+1,cmd:{op:'tools',choice}}})
        const [message]=await reply
        replies.push(message.value)
      }
      console.log(JSON.stringify(replies))
      port.emit('message',{data:{seq:0,cmd:{op:'shutdown'}}})
    }
    run()
  `
  const result=spawnSync(process.execPath,['--permission','--allow-fs-read='+root,'--allow-fs-write='+root,
    '-e',port,file+'.service.cjs',profile,JSON.stringify(operations)],
    {cwd:root,env:{HOME:root,PATH:root,TMPDIR:root},encoding:'utf8',timeout:10000})
  assert.equal(result.status,0,result.stderr)
  return JSON.parse(result.stdout)
}

test('Intel 工作台启动包不内嵌命令解析器，按需提供与构建依赖一致的本地副本',intel,t=>{
  const app=fixture(t)
  const result=app.launch('--workbench')
  assert.equal(result.status,0,result.stderr)
  const parser=readFileSync(createRequire(import.meta.url).resolve('typescript'))
  const service=readFileSync(app.file+'.service.cjs')
  assert.ok(service.length+readFileSync(app.file+'.main.cjs').length<parser.length)
  assert.ok(parser.equals(readFileSync(app.file+'.typescript.cjs')))
  // 替身另存了解析器，服务旁没有原名副本。普通设置操作仍应正常启动。
  assert.equal(settings(app,['list'])[0].tools.relayAvailable,false)
})

test('Intel 工作台引擎设置拒绝切换到中转，重新检测仍返回本机选项',intel,t=>{
  const app=fixture(t)
  const result=app.launch('--workbench')
  assert.equal(result.status,0,result.stderr)
  const [initial,change,scan]=settings(app,['list','relay','scan'])
  assert.equal(initial.tools.choice,'Codex')
  assert.equal(change.error,'OFFLINE')
  assert.equal(initial.tools.relayAvailable,false)
  assert.equal(scan.tools.relayAvailable,false)
  assert.equal(scan.tools.choice,'Codex')
  assert.ok(!existsSync(join(app.profile,'personal-engine.json')))
})

test('Intel 重开不可用中转时等待明确选择，重扫和保存分工不能启用已检测的客户端',intel,t=>{
  const app=fixture(t)
  assert.equal(app.launch('--workbench').status,0)
  const bin=join(app.root,'.local/bin')
  mkdirSync(bin,{recursive:true})
  writeFileSync(join(bin,'codex'),'',{mode:0o700})
  const preferences=join(app.profile,'personal-engine.json')
  const [fresh]=settings(app,['list'])
  assert.equal(fresh.tools.choice,'Codex')
  assert.equal(fresh.tools.versions.Codex,'1.2.3')
  assert.ok(!existsSync(preferences))
  const roles={development:{engine:'Codex',model:'demo'},review:{engine:'',model:''}}
  const prompt={kind:'rolePrompt',role:'review',prompt:'核对结果'}
  for(const saved of ['relay',{choice:'relay',roles}]) {
    writeFileSync(preferences,JSON.stringify(saved))
    const [initial,scan,missing,route,edit,after]=settings(app,['list','scan','Gemini',roles,prompt,'list'])
    assert.equal(initial.tools.versions.Codex,'1.2.3')
    assert.equal(initial.tools.choice,'')
    assert.equal(scan.tools.choice,'')
    for(const rejected of [missing,route,edit])assert.equal(rejected.error,'OFFLINE')
    assert.equal(after.tools.choice,'')
    if(typeof saved==='object')assert.deepEqual(initial.tools.roles,roles)
    assert.deepEqual(JSON.parse(readFileSync(preferences,'utf8')),saved)
  }
  const [selected,updated]=settings(app,['Codex',prompt])
  assert.equal(selected.tools.choice,'Codex')
  assert.equal(updated.tools.choice,'Codex')
  assert.deepEqual(JSON.parse(readFileSync(preferences,'utf8')),
    {choice:'Codex',roles:{...roles,prompts:{review:'核对结果'}}})
  assert.equal(settings(app,['list'])[0].tools.choice,'Codex')
})

test('重开拒绝目录替换、错误标记和主库、旁库、辅助文件及偏好的软硬链接',intel,t=>{
  const {support,profile,launch,receipt}=fixture(t)
  const other=join(support,'合成样本')
  mkdirSync(other)
  const sample=join(other,'fiction.scope')
  writeFileSync(sample,'oncue-workbench-1')
  function reject(label) {
    assert.equal(launch('--workbench').status,1,label)
    assert.ok(!existsSync(receipt),label)
  }
  symlinkSync(other,profile)
  reject('目录链接')
  unlinkSync(profile)
  mkdirSync(profile)
  const marker=join(profile,'fiction.scope')
  reject('缺少标记')
  assert.ok(!existsSync(marker))
  writeFileSync(marker,'bandi-workbench-fiction-1')
  reject('旧标记')
  unlinkSync(marker)
  const files=['fiction.scope','personal-engine.json']
  for(const db of ['bandi-p2.sqlite','local-projects-v1.sqlite']) {
    for(const suffix of ['','-wal','-shm','-journal'])files.push(db+suffix)
  }
  for(const name of files) {
    const target=join(profile,name)
    for(const link of [symlinkSync,linkSync]) {
      link(sample,target)
      reject(name+' '+link.name)
      unlinkSync(target)
    }
    if(target===marker)writeFileSync(marker,'oncue-workbench-1')
  }
})
