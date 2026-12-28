import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {complete,manifestOf,verifySummary} from './win-msi-files.mjs'
import {previewModules,runtimeFiles} from './win-portable.mjs'
import * as terminal from './terminal-runtime.mjs'

/** 只构造清单中的文件名，核实两种用途的必需集，避免用一个完整程序副本冒充另一种模式。 */
function common() {
  const paths=['Bandi.exe',...runtimeFiles,'locales/zh-CN.pak',
    ...previewModules.map(name=>'licenses/'+name.replace('/','-')+'.txt')]
  for(const file of ['entry.mjs','package.json','main.cjs','preload.cjs','service.cjs','ui/index.html','ui/assets/app.js'])
    paths.push('resources/app/'+file)
  return paths.map(path=>({path}))
}

test('实窗安装树要求终端全套运行文件，普通预览不能混入其中任何一件',()=>{
  const base=common()
  complete(base)
  assert.throws(()=>complete(base,true),/缺少/)
  const files=terminal.terminalFiles('x64')
  for(const item of ['lib/windowsPtyAgent.js','prebuilds/win32-x64/conpty.node','prebuilds/win32-x64/conpty/OpenConsole.exe'])
    assert.ok(files.includes(item))
  // 每个文件只能位于固定模块内，不能靠同名文件、其他平台或额外的依赖冒充完整载荷。
  const more=files.map(file=>({path:'resources/app/node_modules/node-pty/'+file}))
  more.push({path:'licenses/node-pty.txt'})
  complete([...base,...more],true)
  for(const file of more) {
    assert.throws(()=>complete([...base,file]),/超出/)
    assert.throws(()=>complete([...base,...more.filter(row=>row!==file)],true),/缺少/)
  }
  assert.throws(()=>complete([...base,...more,{path:'resources/app/node_modules/extra.js'}],true),/超出/)
})

test('清单枚举只在实窗模式接受指定的本地终端目录，拒绝额外脚本',()=>{
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-msi-'))
  const parts=['Bandi','resources','app','node_modules','node-pty','lib']
  const dirs=parts.map((_,i)=>join(root,...parts.slice(0,i+1))),dir=dirs.at(-1)
  mkdirSync(dir,{recursive:true})
  // 没有真实可执行文件或用户资料，创建和释放仅针对本次显式的两个占位文件。
  const marked=join(dir,'index.js'),extra=join(dir,'other.js')
  writeFileSync(marked,'虚构标记',{flag:'wx'})
  writeFileSync(extra,'额外脚本',{flag:'wx'})
  try {
    assert.throws(()=>manifestOf(dirs[0],true))
    unlinkSync(extra)
    assert.throws(()=>manifestOf(dirs[0]))
    assert.equal(manifestOf(dirs[0],true)[0].path,'resources/app/node_modules/node-pty/lib/index.js')
  } finally {
    unlinkSync(marked)
    for(const path of dirs.reverse())rmdirSync(path)
    rmdirSync(root)
  }
})

test('预览与实窗的静态证明不能跨目标目录互认，两款都禁止增加动作',()=>{
  const digest={msiBytes:1000,msiSha256:'1'.repeat(64)},files=[{size:6}]
  const base={ok:true,version:'0.1.0',arch:'x64',scope:'per-user',files:1,bytes:6,verified:1,
    cabinetBytes:600,cabinetSha256:'2'.repeat(64),...digest,tables:11,actions:16,customActions:0}
  for(const trial of [true,false]) {
    const ok={...base,root:'LocalAppDataFolder/BandiW19'+(trial?'Trial':'Preview')}
    assert.deepEqual(verifySummary({ok,files,digest,trial}),ok)
    assert.throws(()=>verifySummary({ok,files,digest,trial:!trial}))
    assert.throws(()=>verifySummary({ok:{...ok,customActions:1},files,digest,trial}))
  }
})
