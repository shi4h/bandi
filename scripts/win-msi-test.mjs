import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,linkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {testArea} from './win-test-area.mjs'
import {manifestOf,verifySummary,fileDigest,checkDelivery} from './win-msi-files.mjs'
import * as installer from './win-msi.mjs'
import * as portable from './win-portable.mjs'

/** 在用例 t 独占的目录中用三个全新占位文件测试清单，不启动打包器、不加载程序或调用系统安装接口。 */
function sample(t) {
  const {root}=testArea(t,'msi')
  const bin=join(root,'Bandi')
  mkdirSync(join(bin,'resources','app'),{recursive:true})
  // 大小不同可发现按错误路径或序号匹配文件的缺陷。
  for(const [name,text] of [['Bandi.exe','a'],['resources/app/entry.mjs','bcd'],['LICENSE','xy']])
    writeFileSync(join(bin,name),text,{flag:'wx'})
  return {root,bin}
}

test('文件清单按序固定路径、摘要和大小，拒绝外链、越界及夹带资料',t=>{
  const {root,bin}=sample(t)
  const files=manifestOf(bin)
  assert.deepEqual(files.map(f=>f.path),['Bandi.exe','LICENSE','resources/app/entry.mjs'])
  assert.deepEqual(files.map(f=>f.size),[1,2,3])
  assert.ok(files.every(f=>/^[a-f0-9]{64}$/.test(f.sha256)))
  // 不能从用户文件、资料库、旧凭据或同一文件的第二个名字补充运行包。
  assert.throws(()=>manifestOf(root))
  linkSync(join(bin,'LICENSE'),join(bin,'version'))
  assert.throws(()=>manifestOf(bin))
  for(const name of ['.env','personal.sqlite','secrets.json','重复.txt','extra.js','empty']) {
    const next=sample(t)
    writeFileSync(join(next.bin,name),'样本',{flag:'wx'})
    assert.throws(()=>manifestOf(next.bin))
  }
})

test('验包后同位置等长替换不能沿用原回执，清单也必须与生成前字节一致',t=>{
  const {root,bin}=sample(t),manifest={version:'0.1.0',files:manifestOf(bin)}
  const msi=join(root,'Bandi-W19-preview.msi'),index=join(root,'manifest.json')
  const original=JSON.stringify(manifest,null,2)+'\n'
  writeFileSync(index,original,{flag:'wx'})
  writeFileSync(msi,'原始内容',{flag:'wx'})
  const {size:msiBytes,sha256:msiSha256}=fileDigest(msi),proof={msiBytes,msiSha256}
  // 未变化时返回可直接落档的清单摘要。单独修改排版或同长包体都应阻断交付。
  assert.equal(checkDelivery({msi,index,manifest,proof}),fileDigest(index).sha256)
  writeFileSync(index,original.replace('\n',' '))
  assert.throws(()=>checkDelivery({msi,index,manifest,proof}),/清单/)
  writeFileSync(index,original)
  writeFileSync(msi,'其他内容')
  assert.throws(()=>checkDelivery({msi,index,manifest,proof}),/安装包/)
})

/** 在用例 t 的新样本内分别构造交付与归档的文本副本，校验回执无需读取或创建真实安装包。 */
function receiptSample(t) {
  const {root,bin}=sample(t),archive=join(root,'归档'),delivery=join(root,'交付')
  const text=JSON.stringify({version:'0.1.0',files:manifestOf(bin)},null,2)+'\n'
  for(const dir of [archive,delivery]) {
    mkdirSync(dir)
    writeFileSync(join(dir,'manifest.json'),text,{flag:'wx'})
  }
  // 回执仅保留此处会核对的身份字段。安装表和柜内文件仍由独立验包器负责。
  const report={范围:'虚构样本甲',构建:{version:'0.1.0'},清单摘要:fileDigest(join(archive,'manifest.json')).sha256,
    校验:{version:'0.1.0',msiSha256:'1'.repeat(64)}}
  const receipt=JSON.stringify(report,null,2)+'\n'
  writeFileSync(join(archive,'静态核验.json'),receipt,{flag:'wx'})
  return {archive,delivery,report,receipt,text}
}

test('复验必须读取两处回执，拒绝缺件、等长替换和仅改变回执排版的交付',t=>{
  const {archive,delivery,report,receipt}=receiptSample(t),file=join(delivery,'静态核验.json')
  const original=installer.checkEvidence(archive)
  assert.deepEqual(original,report)
  assert.throws(()=>installer.checkEvidence(delivery,original),{code:'ENOENT'})
  // 清单和包体摘要都相同，交付描述仍必须与归档逐字节相同。
  writeFileSync(file,receipt,{flag:'wx'})
  assert.deepEqual(installer.checkEvidence(delivery,original),original)
  for(const changed of [receipt.replace('甲','乙'),receipt.replace('\n',' ')]) {
    writeFileSync(file,changed)
    assert.throws(()=>installer.checkEvidence(delivery,original),/回执/)
  }
})

test('归档对照内存回执及原清单，拒绝误归档、清单变化和多链接回执',t=>{
  const {archive,report,receipt,text}=receiptSample(t),file=join(archive,'静态核验.json')
  const index=join(archive,'manifest.json')
  writeFileSync(file,receipt.replace('甲','乙'))
  assert.throws(()=>installer.checkEvidence(archive,report),/回执/)
  // 清单字段未变，交付所承诺的原字节已变化。恢复后另验回执为独立副本。
  writeFileSync(file,receipt)
  writeFileSync(index,text.replace('\n',' '))
  assert.throws(()=>installer.checkEvidence(archive,report),/清单/)
  writeFileSync(index,text)
  linkSync(file,join(archive,'另一个名字'))
  assert.throws(()=>installer.checkEvidence(archive),/普通副本/)
})

test('首次读取归档只允许小型有效回执，版本或摘要异常不得选择交付目录',t=>{
  const {archive,report,receipt}=receiptSample(t),file=join(archive,'静态核验.json')
  // 尚无内存原件时，回执仍必须符合生成格式。无效 JSON 不得把原文传给调用方。
  writeFileSync(file,'{虚构无效回执')
  assert.throws(()=>installer.checkEvidence(archive),{message:'静态核验回执格式不符'})
  writeFileSync(file,receipt.padEnd(65537))
  assert.throws(()=>installer.checkEvidence(archive),/回执过大/)
  // 字段类型必须明确，不能将单项数组隐式转成摘要字符串后用于拼目录。
  for(const fields of [{构建:{version:'0.2.0'}},{清单摘要:'错误'},
    {校验:{...report.校验,msiSha256:[report.校验.msiSha256]}}]) {
    writeFileSync(file,JSON.stringify({...report,...fields},null,2)+'\n')
    assert.throws(()=>installer.checkEvidence(archive),/回执缺少有效版本或摘要/)
  }
})

test('按构建入口收集页面与延迟分块，未引用的脚本、缺失分块和链接一律中止',t=>{
  const {root:ui}=testArea(t,'screen'),assets=join(ui,'assets')
  mkdirSync(assets)
  const entry={isEntry:true,file:'assets/main.js',dynamicImports:['page']}
  const extra={file:'assets/page.js',css:['assets/page.css'],imports:['index.html']}
  const manifest={'index.html':entry,page:extra}
  writeFileSync(join(ui,'build-map.json'),JSON.stringify(manifest),{flag:'wx'})
  const names=['main.js','page.css','page.js']
  // 动态页可反向导入入口，遍历必须终止，且不能丢失该页专属样式。
  for(const name of names.slice(0,2))writeFileSync(join(assets,name),'虚构内容',{flag:'wx'})
  assert.throws(()=>portable.pageAssets(ui))
  writeFileSync(join(assets,names[2]),'虚构分块',{flag:'wx'})
  assert.deepEqual(portable.pageAssets(ui),names.map(name=>'ui/assets/'+name))
  // 硬链接在复制后会变成单链接副本。因此输入源已出现第二条路径时就必须拒绝。
  linkSync(join(assets,'main.js'),join(ui,'另一来源'))
  assert.throws(()=>portable.pageAssets(ui),/构建来源/)
  writeFileSync(join(assets,'extra.js'),'无关',{flag:'wx'})
  assert.throws(()=>portable.pageAssets(ui),/资源清单/)
})

test('只接受独立核验过的本轮 x64 当前用户包，拒绝换包、漏件、额外动作及秘密字段',t=>{
  const {bin}=sample(t),files=manifestOf(bin),hash='1'.repeat(64)
  const digest={msiBytes:1000,msiSha256:hash}
  const ok={ok:true,version:'0.1.0',arch:'x64',scope:'per-user',root:'LocalAppDataFolder/BandiW19Preview',
    files:3,bytes:6,verified:3,cabinetBytes:600,cabinetSha256:'2'.repeat(64),...digest,tables:11,actions:16,customActions:0}
  assert.deepEqual(verifySummary({ok,files,digest}),ok)
  // 独立进程的 stdout 也按外部数据处理，不能让多出的地址或身份文字写入归档。
  for(const change of [{ok:1},{files:4},{bytes:7},{verified:2},{arch:'x86'},{scope:'machine'},{msiBytes:999},
    {msiSha256:'3'.repeat(64)},{cabinetBytes:0},{cabinetSha256:'字串'},{tables:9,actions:14},{tables:10},{actions:15},{customActions:1},
    {path:'虚构目录'}])assert.throws(()=>verifySummary({ok:{...ok,...change},files,digest}))
})

test('第三阶段独立标识并严格核对开始菜单及两个标准动作，不得借用旧程序目录或免核验安装',t=>{
  const {bin}=sample(t),files=manifestOf(bin),trial='workspace'
  const digest={msiBytes:1000,msiSha256:'1'.repeat(64)}
  const ok={ok:true,version:'0.2.1',arch:'x64',scope:'per-user',root:'LocalAppDataFolder/BandiWorkspace',
    files:3,bytes:6,verified:3,cabinetBytes:600,cabinetSha256:'2'.repeat(64),...digest,tables:12,actions:18,customActions:0}
  assert.deepEqual(verifySummary({ok,files,digest,trial}),ok)
  assert.equal(installer.msiOptions(['--workspace','--check']).trial,trial)
  assert.throws(()=>installer.msiOptions(['--workspace','--native']))
  // 入口、版本和快捷方式不可各取不同产品的值。旧产品继续按其原始核验契约处理。
  for(const change of [{version:'0.1.0'},{version:'0.2.0'},{root:'LocalAppDataFolder/BandiNative'},{tables:11},{actions:16},{customActions:1}])
    assert.throws(()=>verifySummary({ok:{...ok,...change},files,digest,trial}))
  assert.throws(()=>verifySummary({ok,files,digest,trial:'native'}))
})
