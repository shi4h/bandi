import assert from 'node:assert/strict'
import {linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {inspectNativeChanges} from '../desktop/providers/nativeFileApproval'
import {directory} from '../desktop/projectIndex'

const denied=/^Error: FILE_CHANGE_UNVERIFIED$/
const original='export const light=n=>n+1'
const edit='@@ -1 +1 @@\n-'+original+'\n+export const light=n=>n+24\n'

/** 每例只建立本次虚构根、相邻空目录和一份普通文本。回收前核对父物理身份，不遍历或改动既有业务目录。 */
function fixture(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),base=mkdtempSync(join(parent,'bandi-native-change-'))
  const id=directory(base).identity,root=join(base,'项目'),other=join(base,'项目乙')
  mkdirSync(root)
  mkdirSync(other)
  mkdirSync(join(root,'src'))
  const file=join(root,'light.mjs')
  writeFileSync(file,original+'\n')
  t.after(()=>{
    assert.equal(dirname(base),parent)
    assert.equal(directory(base).identity,id)
    rmSync(base,{recursive:true,force:true})
  })
  return {root,other,file}
}

/** 使用 app-server 的确切 update 结构，target 表示搬移的新位置，普通修改也必须显式给空值。 */
function update(path='light.mjs',diff=edit,target:string|null=null) {
  return {path,kind:{type:'update',move_path:target},diff}
}

/** 构造完整新增目标，正文只供本次预览核对，不在测试中执行该变更。 */
function addition(path='src/说明.md',diff='新说明\n') {
  return {path,kind:{type:'add'},diff}
}

test('单行修改支持同根绝对名和相对名，完整原文与相对名呈现，重验本身不写入',t=>{
  const {root,file}=fixture(t)
  for(const path of ['light.mjs','./light.mjs',file,file.replaceAll('\\','/'),file.replace(/^[A-Z]:/,drive=>drive.toLowerCase())]) {
    const proof=inspectNativeChanges(root,[update(path)])
    assert.equal(proof.detail,'修改 light.mjs\n'+edit)
    assert.equal(proof.current(),true)
    assert.equal(proof.current(),true)
  }
  assert.equal(readFileSync(file,'utf8'),original+'\n')
})

test('多段差异逐行核实旧内容和偏移，保留 CRLF、多字节以及末行无换行信息',t=>{
  const {root}=fixture(t)
  writeFileSync(join(root,'src','说明.md'),'甲\r\n乙\r\n丙\r\n丁')
  const diff='--- a/src/说明.md\n+++ b/src/说明.md\n@@ -1,2 +1,3 @@\n 甲\n-乙\n+一\n+二\n@@ -4 +5 @@\n-丁\n\\ No newline at end of file\n+四\n'
  const proof=inspectNativeChanges(root,[update('src\\说明.md',diff)])
  assert.equal(proof.detail,'修改 src/说明.md\n'+diff)
  assert.equal(proof.current(),true)
  // 即使本次差异未涉及丙行也须绑定完整原件，不能只比对旧行和文件长度。
  writeFileSync(join(root,'src','说明.md'),'甲\r\n乙\r\n戊\r\n丁')
  assert.equal(proof.current(),false)
})

test('新增、整份删除与搬移只核对存在性和真实原件，不能隐含覆盖或创建目录',t=>{
  const {root,file}=fixture(t)
  const remove={path:file,kind:{type:'delete'},diff:original+'\n'}
  const both=inspectNativeChanges(root,[remove,addition()])
  assert.equal(both.detail,'删除 light.mjs\n'+original+'\n\n\n新增 src/说明.md\n新说明\n')
  assert.equal(both.current(),true)
  const move=inspectNativeChanges(root,[update(file,edit,join(root,'src','light.mjs'))])
  assert.equal(move.detail,'搬移并修改 light.mjs → src/light.mjs\n'+edit)
  assert.equal(move.current(),true)
  // 目的位置被其他操作占用时原许可失效；删除必须包含原始末行换行，缺字或缺原件都不能批准。
  writeFileSync(join(root,'src','light.mjs'),'已有内容')
  assert.equal(move.current(),false)
  for(const invalid of [update(file,edit,'src/light.mjs'),addition(file),addition('缺目录/新.md'),update('缺原件.md'),
    {...remove,diff:original},{...remove,path:'缺原件.md'}])
    assert.throws(()=>inspectNativeChanges(root,[invalid]),denied)
})

test('按整批准入，拒绝重名、跨操作重复、大小写别名及搬移两端占用',t=>{
  const {root}=fixture(t)
  for(const rows of [[update(),update()],[addition('a.md'),addition('A.md')],[addition('src/a.md'),addition('src\\a.md')],
    [update('light.mjs',edit,'src/new.mjs'),addition('src/new.mjs')],[update('light.mjs',edit,'light.mjs')]])
    assert.throws(()=>inspectNativeChanges(root,rows),denied)
  // 绝不从超过本轮上限的列表中只批准前几项。
  assert.throws(()=>inspectNativeChanges(root,Array.from({length:9},(_,i)=>addition(i+'.md'))),denied)
  assert.throws(()=>inspectNativeChanges(root,[addition('a.md','甲'.repeat(24000)),addition('b.md','乙'.repeat(24000))]),denied)
})

test('协议缺项、未知类型、默认推断、敏感字样和不可展示的原件一律不给许可',t=>{
  const {root,file}=fixture(t)
  const bad:unknown[]=[undefined,{},[],new Array(1),[{}],[null],[{path:file,diff:edit}],[{...update(),kind:{type:'update'}}],
    [{...update(),grantRoot:root}],[{...update(),kind:{type:'rename'}}],[{...update(),kind:{type:'add',move_path:null}}],
    [addition('a.md','  \n')],[addition('a.md','\u0000')],[addition('a.md','密钥=虚构内容')],[addition('a.md',file)],
    [update(file,edit+'+额外一行')],[update(file,edit.replace('+24','+24; token=虚构'))]]
  for(const rows of bad)assert.throws(()=>inspectNativeChanges(root,rows),denied)
  // 非法 UTF-8、二进制、超限和未显示的原件敏感行也不能凭第一行吻合而通过。
  for(const content of [Buffer.from([0xff]),Buffer.from([0]),'字'.repeat(350000),original+'\npassword=示例\n']) {
    writeFileSync(file,content)
    assert.throws(()=>inspectNativeChanges(root,[update()]),denied)
  }
})

test('拒绝空改动、截断、错原文、错误行数、错行偏移、错文件头和无依据搬移',t=>{
  const {root,file}=fixture(t)
  for(const diff of ['',original,'@@ -1 +1 @@\n '+original,edit.replace(original,'不是原文'),
    edit.replace(' -1 ',' -2 '),edit.replace('+1 @@','+2 @@'),edit.replace('-1 +1','-1,2 +1'),
    edit.replace('\n+export','\n\\ No newline at end of file\n+export'),
    edit.replace('+1 @@','+1,2 @@')+'\\ No newline at end of file\n+伪造后续\n',
    edit.replace('+24','+1'),edit+edit,'--- a/其他.mjs\n+++ b/其他.mjs\n'+edit,edit+'截断\n'])
    assert.throws(()=>inspectNativeChanges(root,[update(file,diff)]),denied)
  assert.throws(()=>inspectNativeChanges(root,[update(file,'','new.mjs')]),denied)
})

test('不访问越界、隐藏、敏感、特殊设备、嵌套检出和未经授权的相邻目录',t=>{
  const {root,other}=fixture(t)
  mkdirSync(join(root,'src','.git'))
  for(const path of [join(other,'新.mjs'),'../新.mjs','src/../新.mjs','/新.mjs','\\\\示例共享\\新.mjs',
    'C:新.mjs','新.mjs:流','.隐藏/新.mjs','credentials.md','项目.config.js','node_modules/新.mjs',
    'src/新.mjs','NUL.txt','NUL .txt','短名~1.md','可疑\u202e.md','说明.exe','新.mjs ']) {
    assert.throws(()=>inspectNativeChanges(root,[addition(path)]),denied)
    assert.throws(()=>inspectNativeChanges(root,[update('light.mjs',edit,path)]),denied)
  }
})

test('硬链接和重定向拒绝，审批中替换父目录、文件或整个根即使同字节也失效',t=>{
  const {root,other,file}=fixture(t)
  const alias=join(root,'副本.mjs')
  linkSync(file,alias)
  assert.throws(()=>inspectNativeChanges(root,[update()]),denied)
  unlinkSync(alias)
  const next=inspectNativeChanges(root,[addition()])
  // 将已批准父目录替换成指向本例相邻目录的联接。旧预览和新请求都必须在进入替身前终止。
  renameSync(join(root,'src'),join(root,'旧目录'))
  symlinkSync(other,join(root,'src'),process.platform==='win32'?'junction':'dir')
  assert.equal(next.current(),false)
  assert.throws(()=>inspectNativeChanges(root,[addition()]),denied)
  const existing=inspectNativeChanges(root,[update()])
  renameSync(file,file+'旧')
  writeFileSync(file,original+'\n')
  assert.equal(existing.current(),false)
  // 同名项目重新建立后不能继续使用前一个项目的原件许可。
  const bound=inspectNativeChanges(root,[update()])
  renameSync(root,root+'旧')
  mkdirSync(root)
  writeFileSync(file,original+'\n')
  assert.equal(bound.current(),false)
})

test('投递帧变动和新增位置被占用均永久失效，不能改回后复活',t=>{
  const {root}=fixture(t)
  const rows=[update()]
  const preview=inspectNativeChanges(root,rows)
  rows[0].diff=edit.replace('+24','+25')
  assert.equal(preview.current(),false)
  rows[0].diff=edit
  assert.equal(preview.current(),false)
  const vacant=inspectNativeChanges(root,[addition()])
  const occupied=join(root,'src','说明.md')
  writeFileSync(occupied,'其他人写入')
  assert.equal(vacant.current(),false)
  unlinkSync(occupied)
  assert.equal(vacant.current(),false)
})
