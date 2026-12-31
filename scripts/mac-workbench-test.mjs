import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,linkSync,mkdirSync,mkdtempDisposableSync,readFileSync,realpathSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'

const intel={skip:process.platform!=='darwin'||process.arch!=='x64'}

// 在临时 HOME 运行 live:workbench 的正式启动脚本和打包逻辑。只替换 Electron 安装件，
// 用参数回执代替开窗，不执行打出的应用或任何客户端。
function fixture(t,version='darwin x64 45.8.2') {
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
  writeFileSync(join(installed,'index.js'),"module.exports=require('node:path').join(__dirname,'dist',"+JSON.stringify(binary)+")")
  writeFileSync(join(installed,'path.txt'),binary)
  writeFileSync(file,`#!/bin/sh
if [ "$ELECTRON_RUN_AS_NODE" = 1 ]; then
  echo '${version}'
  exit 0
fi
echo "$1" > "$0.launched"
`,{mode:0o700})
  const env={HOME:root,CFFIXED_USER_HOME:root,TMPDIR:root,PATH:root}
  const launch=(...args)=>spawnSync(process.execPath,['scripts/live-codex.mjs',...args],
    {cwd:root,env,encoding:'utf8',timeout:30000})
  return {support,profile:join(support,'OnCue-Workbench-v1'),launch,receipt:file+'.launched',installed,file}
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

for(const version of ['darwin arm64 45.8.2','darwin x64 45.8.1']) {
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
